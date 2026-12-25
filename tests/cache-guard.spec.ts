import { describe, expect, it, vi } from 'vitest'
import type { Agent, ModelSelection, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import { ReasoningEffortId, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import {
  CACHE_GUARD_LABEL_COMPACT,
  CACHE_GUARD_LABEL_STOP,
  CACHE_GUARD_QUESTION_ID,
  parseCacheGuardDetail,
} from '../src/cache-guard-contract.ts'
import { CacheGuard } from '../src/host/cache-guard.ts'

const selection: ModelSelection = {
  provider: 'gpt',
  model: 'gpt-test',
  reasoningEffort: ReasoningEffortId('high'),
}

function tool(name: string) {
  return {
    name,
    description: name,
    parameters: { type: 'object' as const, properties: {} },
  }
}

function fixture(input: {
  readonly choose: '先压缩' | '停止任务' | undefined
  readonly baselineTools?: ReturnType<typeof tool>[]
  readonly currentTools?: ReturnType<typeof tool>[]
  readonly pressureTokens?: number
  readonly replayTokens?: number
  readonly compactableTokens?: number | null
  readonly silentMode?: boolean | (() => boolean)
}) {
  const message = createUserMessage({
    content: [{ type: 'text', text: '继续' }],
    source: { kind: 'user' },
  })
  const baselineTools = input.baselineTools ?? [tool('reply_user')]
  const currentTools = input.currentTools ?? baselineTools
  const ask = vi.fn(async (_request: {
    readonly questions: readonly {
      readonly id: string
      readonly question: string
      readonly detail?: string
      readonly options?: readonly { readonly label: string }[]
    }[]
  }) => ({
    answers: [{
      id: CACHE_GUARD_QUESTION_ID,
      selected: input.choose === undefined ? [] : [input.choose],
    }],
  }))
  const execute = vi.fn(async (
    _agent: unknown,
    _line: string,
    _attachments: readonly unknown[],
    _signal: AbortSignal,
  ): Promise<{
    commandId: string
    result: { kind: 'success' | 'error'; text: string; cancelled?: boolean }
  }> => ({
    commandId: 'pollux-cache-compact',
    result: { kind: 'success', text: 'Compacted' },
  }))
  const send = vi.fn()
  const contextPressure = vi.fn(() => ({
    pressureTokens: input.pressureTokens ?? 100_000,
    contextWindow: 786_000,
  }))
  const previewCompactNow = vi.fn(() => input.compactableTokens === null
    ? null
    : { shadowedTokenCount: input.compactableTokens ?? 96_000 })
  const systemEvent = {
    type: 'system/message' as const,
    seq: SessionSeq(1),
    time: 1,
    surfaceOp: 'append' as const,
    data: {
      turn: 1,
      step: 1,
      message: {
        role: 'system' as const,
        source: { kind: 'system-prompt' as const },
        id: 'system',
        content: [{ type: 'text' as const, text: 'pollux prompt' }],
      },
    },
  }
  const toolHistory = { tools: baselineTools, updates: [] }
  const session = {
    requestHeader: () => ({
      config: {
        provider: selection.provider,
        model: selection.model,
        reasoningEffort: selection.reasoningEffort,
        maxTokens: 128_000,
      },
      tools: baselineTools,
    }),
    surface: { nodes: [SessionSeq(1)] },
    eventAt: () => systemEvent,
    toolHistory: () => toolHistory,
  }
  const agent = {
    id: 'pollux',
    session,
    ctx: {
      tools: {
        getAll: () => currentTools,
      },
      systemPrompt: {
        assemble: async () => ({
          sections: [{ name: 'pollux', text: 'pollux prompt' }],
          contexts: [],
          variables: {},
          tools: currentTools,
        }),
      },
    },
    whenIdle: async () => undefined,
    send,
  } as unknown as Agent
  const userQuestions = { ask }
  const ctx = {
    userQuestions,
    agents: { turnBoundaryOf: () => ({ lastTurn: 1 }) },
    tokenMeter: { contextPressure },
    agentPresets: {
      serviceFor: () => ({ previewCompactNow }),
    },
    get: (name: string) => name === 'commands' ? { execute } : undefined,
  } as unknown as Context
  const isSilent = typeof input.silentMode === 'function' ? input.silentMode : () => input.silentMode === true
  const guard = new CacheGuard(ctx, () => input.replayTokens ?? 38_500, () => isSilent())
  const decision: PreStepDecision = { kind: 'enter', messages: [message] }

  return {
    agent,
    ask,
    contextPressure,
    execute,
    guard,
    decision,
    message,
    previewCompactNow,
    send,
    session,
    systemEvent,
    toolHistory,
  }
}

describe('pollux cache guard', () => {
  it('does nothing for non-pollux roles', async () => {
    const f = fixture({
      choose: undefined,
      currentTools: [tool('start_work')],
    })

    await expect(f.guard.guard({
      agent: f.agent,
      role: 'castor',
      step: 1,
      messages: [f.message],
      selection,
      decision: f.decision,
      signal: new AbortController().signal,
    })).resolves.toBe(f.decision)
    expect(f.ask).not.toHaveBeenCalled()
  })

  it('asks when the stable prompt prefix changes and treats skip as direct continue', async () => {
    const f = fixture({
      choose: undefined,
      baselineTools: [tool('reply_user')],
      currentTools: [tool('start_work')],
    })

    await expect(f.guard.guard({
      agent: f.agent,
      role: 'pollux',
      step: 1,
      messages: [f.message],
      selection,
      decision: f.decision,
      signal: new AbortController().signal,
    })).resolves.toBe(f.decision)
    expect(f.ask).toHaveBeenCalledWith(expect.objectContaining({
      agent: f.agent,
      questions: [expect.objectContaining({
        question: expect.stringMatching(
          /工具定义[\s\S]*当前上下文 138\.5K，本次需压缩 96K。是否先压缩当前上下文？/,
        ),
        options: [
          expect.objectContaining({ label: CACHE_GUARD_LABEL_COMPACT }),
          expect.objectContaining({ label: CACHE_GUARD_LABEL_STOP }),
        ],
      })],
    }))
    const request = f.ask.mock.calls[0]?.[0]
    const question = request?.questions[0]
    expect(question?.question).toContain('当前上下文 138.5K')
    expect(question?.question).toContain('本次需压缩 96K')
    expect(question?.options?.map(option => option.label))
      .toEqual([CACHE_GUARD_LABEL_COMPACT, CACHE_GUARD_LABEL_STOP])
    expect(parseCacheGuardDetail(question?.detail)).toBe('继续')
    expect(f.contextPressure).toHaveBeenCalledWith(f.session)
    expect(f.previewCompactNow).toHaveBeenCalledWith(f.agent)
    expect(f.execute).not.toHaveBeenCalled()
    expect(f.send).not.toHaveBeenCalled()
  })

  it('continues directly when there is no complete compaction segment', async () => {
    const f = fixture({
      choose: CACHE_GUARD_LABEL_COMPACT,
      baselineTools: [tool('reply_user')],
      currentTools: [tool('start_work')],
      compactableTokens: null,
    })

    await expect(f.guard.guard({
      agent: f.agent,
      role: 'pollux',
      step: 1,
      messages: [f.message],
      selection,
      decision: f.decision,
      signal: new AbortController().signal,
    })).resolves.toBe(f.decision)
    expect(f.previewCompactNow).toHaveBeenCalledWith(f.agent)
    expect(f.ask).not.toHaveBeenCalled()
    expect(f.execute).not.toHaveBeenCalled()
  })

  it('does not ask when tool schemas differ only by order', async () => {
    const f = fixture({
      choose: undefined,
      baselineTools: [tool('reply_user'), tool('start_work')],
      currentTools: [tool('start_work'), tool('reply_user')],
    })

    await expect(f.guard.guard({
      agent: f.agent,
      role: 'pollux',
      step: 1,
      messages: [f.message],
      selection,
      decision: f.decision,
      signal: new AbortController().signal,
    })).resolves.toBe(f.decision)
    expect(f.ask).not.toHaveBeenCalled()
  })

  it('stops the current turn without compacting or requeueing', async () => {
    const f = fixture({
      choose: CACHE_GUARD_LABEL_STOP,
      baselineTools: [tool('reply_user')],
      currentTools: [tool('start_work')],
    })

    await expect(f.guard.guard({
      agent: f.agent,
      role: 'pollux',
      step: 1,
      messages: [f.message],
      selection,
      decision: f.decision,
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'reject' })
    expect(f.execute).not.toHaveBeenCalled()
    expect(f.send).not.toHaveBeenCalled()
  })

  it('silently compacts a cache-prefix change without asking when enabled', async () => {
    const f = fixture({ choose: undefined, silentMode: true, baselineTools: [tool('reply_user')], currentTools: [tool('start_work')] })
    await expect(f.guard.guard({ agent: f.agent, role: 'pollux', step: 1, messages: [f.message], selection, decision: f.decision, signal: new AbortController().signal })).resolves.toEqual({ kind: 'reject' })
    expect(f.ask).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledWith(f.message, 'next-turn', true))
    expect(f.execute).toHaveBeenCalledTimes(1)
  })

  it.each([['silent', undefined, true], ['manual', CACHE_GUARD_LABEL_COMPACT, false]] as const)('%s uses the same shared retry path for timeout errors and succeeds on attempt 3', async (_mode, choose, silentMode) => {
    const f = fixture({ choose, silentMode, baselineTools: [tool('reply_user')], currentTools: [tool('start_work')] })
    f.execute.mockReset()
    f.execute.mockResolvedValueOnce({ commandId: '1', result: { kind: 'error', text: 'timeout 1' } })
    f.execute.mockRejectedValueOnce(new Error('timeout 2'))
    f.execute.mockResolvedValueOnce({ commandId: '3', result: { kind: 'success', text: 'Compacted' } })
    await expect(f.guard.guard({ agent: f.agent, role: 'pollux', step: 1, messages: [f.message], selection, decision: f.decision, signal: new AbortController().signal })).resolves.toEqual({ kind: 'reject' })
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledWith(f.message, 'next-turn', true))
    expect(f.execute).toHaveBeenCalledTimes(3)
    if (silentMode) expect(f.ask).not.toHaveBeenCalled()
  })

  it.each([['silent', true], ['manual', false]] as const)('%s stops immediately on official cancellation without requeue', async (_mode, silentMode) => {
    displaySpy.mockClear()
    const f = fixture({ choose: silentMode ? undefined : CACHE_GUARD_LABEL_COMPACT, silentMode, baselineTools: [tool('reply_user')], currentTools: [tool('start_work')] })
    f.execute.mockReset()
    f.execute.mockResolvedValueOnce({ commandId: 'cancel', result: { kind: 'error', text: 'Compaction cancelled.' } })
    await expect(f.guard.guard({ agent: f.agent, role: 'pollux', step: 1, messages: [f.message], selection, decision: f.decision, signal: new AbortController().signal })).resolves.toEqual({ kind: 'reject' })
    await vi.waitFor(() => expect(displaySpy).toHaveBeenCalledTimes(1))
    expect(f.execute).toHaveBeenCalledTimes(1)
    expect(f.send).not.toHaveBeenCalled()
  })

  it('skips silent mode when the usable preview is absent or there is no complete compaction segment', async () => {
    const f = fixture({ choose: undefined, silentMode: true, compactableTokens: null, baselineTools: [tool('reply_user')], currentTools: [tool('start_work')] })
    await expect(f.guard.guard({ agent: f.agent, role: 'pollux', step: 1, messages: [f.message], selection, decision: f.decision, signal: new AbortController().signal })).resolves.toEqual(f.decision)
    expect(f.execute).not.toHaveBeenCalled()
    expect(f.ask).not.toHaveBeenCalled()
  })

  it('rejects the current admission and requeues input after compaction', async () => {
    const f = fixture({
      choose: CACHE_GUARD_LABEL_COMPACT,
      baselineTools: [tool('reply_user')],
      currentTools: [tool('start_work')],
    })

    await expect(f.guard.guard({
      agent: f.agent,
      role: 'pollux',
      step: 1,
      messages: [f.message],
      selection,
      decision: f.decision,
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'reject' })
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledWith(
      f.agent,
      '/compact',
      [],
      expect.any(AbortSignal),
    ))
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledWith(f.message, 'next-turn', true))
  })
})

const displaySpy = vi.hoisted(() => vi.fn())
vi.mock('../src/pollux-terminal.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/pollux-terminal.ts')>()
  return { ...actual, appendUserDisplay: (...args: unknown[]) => displaySpy(...args) }
})

  it('checks silent mode on each guard call: turning it on does not undo the current manual prompt; turning it off restores prompting', async () => {
    let silent = false
    const f = fixture({ choose: CACHE_GUARD_LABEL_COMPACT, silentMode: () => silent, baselineTools: [tool('reply_user')], currentTools: [tool('start_work')] })
    await f.guard.guard({ agent: f.agent, role: 'pollux', step: 1, messages: [f.message], selection, decision: f.decision, signal: new AbortController().signal })
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledWith(f.message, 'next-turn', true))
    expect(f.ask).toHaveBeenCalledTimes(1)
    silent = true
    await expect(f.guard.guard({ agent: f.agent, role: 'pollux', step: 1, messages: [f.message], selection, decision: f.decision, signal: new AbortController().signal })).resolves.toEqual(f.decision)
    expect(f.ask).toHaveBeenCalledTimes(1)
  })

describe('pollux manual cache compaction retry', () => {
  it('retries returned errors and thrown timeout-like errors up to five attempts per call, and succeeds with one requeue', async () => {
    displaySpy.mockClear()
    const f = fixture({ choose: CACHE_GUARD_LABEL_COMPACT, baselineTools: [tool('reply_user')], currentTools: [tool('start_work')] })
    f.execute.mockReset()
    f.execute.mockResolvedValueOnce({ commandId: '1', result: { kind: 'error', text: 'first error' } })
    f.execute.mockRejectedValueOnce(new Error('timeout 2'))
    f.execute.mockResolvedValueOnce({ commandId: '3', result: { kind: 'error', text: 'Compaction timeout' } })
    f.execute.mockRejectedValueOnce(new Error('aborted timeout'))
    f.execute.mockResolvedValueOnce({ commandId: '5', result: { kind: 'success', text: 'Compacted' } })
    await expect(f.guard.guard({ agent: f.agent, role: 'pollux', step: 1, messages: [f.message], selection, decision: f.decision, signal: new AbortController().signal })).resolves.toEqual({ kind: 'reject' })
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledWith(f.message, 'next-turn', true))
    expect(f.execute).toHaveBeenCalledTimes(5)
    expect(f.execute.mock.calls.every(call => call[1] === '/compact' && call[2]?.length === 0)).toBe(true)
    expect(new Set(f.execute.mock.calls.map(call => call[3])).size).toBe(5)
    expect(f.ask).toHaveBeenCalledTimes(1)
    expect(displaySpy).not.toHaveBeenCalled()
  })

  it('stops after five returned failures and reports count and only the last error once, without requeue', async () => {
    displaySpy.mockClear()
    const f = fixture({ choose: CACHE_GUARD_LABEL_COMPACT, baselineTools: [tool('reply_user')], currentTools: [tool('start_work')] })
    f.execute.mockReset()
    for (let i = 1; i <= 5; i += 1) f.execute.mockResolvedValueOnce({ commandId: String(i), result: { kind: 'error', text: `failure-${i}` } })
    await f.guard.guard({ agent: f.agent, role: 'pollux', step: 1, messages: [f.message], selection, decision: f.decision, signal: new AbortController().signal })
    await vi.waitFor(() => expect(displaySpy).toHaveBeenCalledTimes(1))
    expect(f.execute).toHaveBeenCalledTimes(5)
    expect(f.send).not.toHaveBeenCalled()
    const message = String(displaySpy.mock.calls[0]?.[2])
    expect(message).toContain('已尝试 5 次')
    expect(message).toContain('failure-5')
    expect(message).not.toContain('failure-1')
  })

  it('stops after five thrown failures with one final message and no requeue', async () => {
    displaySpy.mockClear()
    const f = fixture({ choose: CACHE_GUARD_LABEL_COMPACT, baselineTools: [tool('reply_user')], currentTools: [tool('start_work')] })
    f.execute.mockReset()
    for (let i = 1; i <= 5; i += 1) f.execute.mockRejectedValueOnce(new Error(`timeout-${i}`))
    await f.guard.guard({ agent: f.agent, role: 'pollux', step: 1, messages: [f.message], selection, decision: f.decision, signal: new AbortController().signal })
    await vi.waitFor(() => expect(displaySpy).toHaveBeenCalledTimes(1))
    expect(f.execute).toHaveBeenCalledTimes(5)
    expect(f.send).not.toHaveBeenCalled()
    expect(String(displaySpy.mock.calls[0]?.[2])).toContain('已尝试 5 次')
    expect(String(displaySpy.mock.calls[0]?.[2])).toContain('timeout-5')
  })

  it('honors structured cancelled and exact official cancellation text without retrying, but retries timeout/abort wording', async () => {
    for (const result of [
      { kind: 'error' as const, text: 'another reason', cancelled: true },
      { kind: 'error' as const, text: 'Compaction cancelled.' },
    ]) {
      displaySpy.mockClear()
      const f = fixture({ choose: CACHE_GUARD_LABEL_COMPACT, baselineTools: [tool('reply_user')], currentTools: [tool('start_work')] })
      f.execute.mockReset()
      f.execute.mockResolvedValueOnce({ commandId: 'cancel', result })
      await f.guard.guard({ agent: f.agent, role: 'pollux', step: 1, messages: [f.message], selection, decision: f.decision, signal: new AbortController().signal })
      await vi.waitFor(() => expect(displaySpy).toHaveBeenCalledTimes(1))
      expect(f.execute).toHaveBeenCalledTimes(1)
      expect(f.send).not.toHaveBeenCalled()
      const message = String(displaySpy.mock.calls[0]?.[2])
      expect(message).toContain('缓存前缀压缩已取消')
      expect(message).not.toContain('已尝试 5 次')
    }
  })

  it('does not retry wait-idle, unavailable commands, undefined execution, or requeue errors; requeue errors never recompact', async () => {
    displaySpy.mockClear()
    const idle = fixture({ choose: CACHE_GUARD_LABEL_COMPACT, baselineTools: [tool('reply_user')], currentTools: [tool('start_work')] })
    ;(idle.agent as unknown as { whenIdle: () => Promise<void> }).whenIdle = async () => { throw new Error('idle failed') }
    await idle.guard.guard({ agent: idle.agent, role: 'pollux', step: 1, messages: [idle.message], selection, decision: idle.decision, signal: new AbortController().signal })
    await vi.waitFor(() => expect(displaySpy).toHaveBeenCalledTimes(1))
    expect(idle.execute).not.toHaveBeenCalled()
    expect(idle.send).not.toHaveBeenCalled()
    expect(String(displaySpy.mock.calls[0]?.[2])).toContain('idle failed')

    displaySpy.mockClear()
    const undefinedExec = fixture({ choose: CACHE_GUARD_LABEL_COMPACT, baselineTools: [tool('reply_user')], currentTools: [tool('start_work')] })
    undefinedExec.execute.mockReset()
    undefinedExec.execute.mockResolvedValueOnce(undefined as never)
    await undefinedExec.guard.guard({ agent: undefinedExec.agent, role: 'pollux', step: 1, messages: [undefinedExec.message], selection, decision: undefinedExec.decision, signal: new AbortController().signal })
    await vi.waitFor(() => expect(displaySpy).toHaveBeenCalledTimes(1))
    expect(undefinedExec.execute).toHaveBeenCalledTimes(1)
    expect(undefinedExec.send).not.toHaveBeenCalled()

    displaySpy.mockClear()
    const requeueFail = fixture({ choose: CACHE_GUARD_LABEL_COMPACT, baselineTools: [tool('reply_user')], currentTools: [tool('start_work')] })
    requeueFail.send.mockImplementation(() => { throw new Error('send failed') })
    await requeueFail.guard.guard({ agent: requeueFail.agent, role: 'pollux', step: 1, messages: [requeueFail.message], selection, decision: requeueFail.decision, signal: new AbortController().signal })
    await vi.waitFor(() => expect(displaySpy).toHaveBeenCalledTimes(1))
    expect(requeueFail.execute).toHaveBeenCalledTimes(1)
    expect(requeueFail.send).toHaveBeenCalledTimes(1)
    expect(String(displaySpy.mock.calls[0]?.[2])).toContain('压缩成功，但原输入重排失败')
  })

  it('requeues all original messages in order once after success with only the first waking', async () => {
    const f = fixture({ choose: CACHE_GUARD_LABEL_COMPACT, baselineTools: [tool('reply_user')], currentTools: [tool('start_work')] })
    const second = createUserMessage({ content: [{ type: 'text', text: 'second' }], source: { kind: 'user' } })
    await f.guard.guard({ agent: f.agent, role: 'pollux', step: 1, messages: [f.message, second], selection, decision: { kind: 'enter', messages: [f.message, second] }, signal: new AbortController().signal })
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledTimes(2))
    expect(f.execute).toHaveBeenCalledTimes(1)
    expect(f.send.mock.calls).toEqual([[f.message, 'next-turn', true], [second, 'next-turn', false]])
  })
})
