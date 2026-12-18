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
  const execute = vi.fn(async () => ({
    commandId: 'pollux-cache-compact',
    result: { kind: 'success' as const, text: 'Compacted' },
  }))
  const send = vi.fn()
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
    get: (name: string) => name === 'commands' ? { execute } : undefined,
  } as unknown as Context
  const guard = new CacheGuard(ctx)
  const decision: PreStepDecision = { kind: 'enter', messages: [message] }

  return { agent, ask, execute, send, guard, decision, message, session, systemEvent, toolHistory }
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
        question: expect.stringContaining('工具定义'),
        options: [
          expect.objectContaining({ label: CACHE_GUARD_LABEL_COMPACT }),
          expect.objectContaining({ label: CACHE_GUARD_LABEL_STOP }),
        ],
      })],
    }))
    const request = f.ask.mock.calls[0]?.[0]
    const question = request?.questions[0]
    expect(question?.options?.map(option => option.label))
      .toEqual([CACHE_GUARD_LABEL_COMPACT, CACHE_GUARD_LABEL_STOP])
    expect(parseCacheGuardDetail(question?.detail)).toBe('继续')
    expect(f.execute).not.toHaveBeenCalled()
    expect(f.send).not.toHaveBeenCalled()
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
