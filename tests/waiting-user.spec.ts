import { describe, expect, it, vi } from 'vitest'
vi.mock('../src/pollux-terminal.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/pollux-terminal.ts')>()
  return { ...actual, appendUserDisplay: () => undefined }
})
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import {
  polluxWakeAllowed,
  filterIgnoredSettlements,
  hasBusinessInput,
  partitionWaitingInput,
  polluxTurnSource,
} from '../src/waiting-user.ts'

function message(kind: string, senderSessionId?: string) {
  return { source: { kind, ...senderSessionId === undefined ? {} : { senderSessionId } } }
}

describe('waiting-user input partition', () => {
  it('blocks pollux wakes while a user question is pending', () => {
    expect(polluxWakeAllowed({ activeTask: true, waitingUser: true })).toBe(false)
    expect(polluxWakeAllowed({ activeTask: true, waitingUser: false })).toBe(true)
    expect(polluxWakeAllowed({ activeTask: false, waitingUser: false })).toBe(false)
  })

  it('separates real user input from team traffic', () => {
    const user = message('user')
    const agent = message('agent-message')
    const notify = message('gemini-team-notify')
    const settlement = message('subagent-settled')
    const supervisor = message('gemini-team-supervisor')
    const runtime = message('working-directory')

    const result = partitionWaitingInput([supervisor, agent, notify, runtime, user, settlement])

    expect(result.user).toEqual([user])
    expect(result.deferred).toEqual([supervisor, agent, notify, settlement])
    expect(result.ignored).toEqual([])
    expect(result.immediate).toEqual([runtime])
  })

  it('keeps an internal-only wake as deferred input', () => {
    const agent = message('agent-message')
    const result = partitionWaitingInput([agent])

    expect(result.user).toEqual([])
    expect(result.deferred).toEqual([agent])
    expect(result.ignored).toEqual([])
    expect(result.immediate).toEqual([])
  })

  it('ignores only fixed-team settlement senders', () => {
    const fixed = message('subagent-settled', 'fixed-castor')
    const other = message('subagent-settled', 'other-child')
    const result = partitionWaitingInput([fixed, other], new Set(['fixed-castor']))

    expect(result.ignored).toEqual([fixed])
    expect(result.deferred).toEqual([other])
  })

  it('treats runtime snapshots without business input as an empty step', () => {
    const settlement = message('subagent-settled', 'fixed-castor')
    const runtime = message('runtime-context')
    const filtered = filterIgnoredSettlements([settlement, runtime], [settlement])

    expect(filtered).toEqual([runtime])
    expect(hasBusinessInput(filtered)).toBe(false)
    expect(hasBusinessInput([message('agent-message')])).toBe(true)
  })

  it('classifies Pollux turns from their admitted user input', () => {
    expect(polluxTurnSource([message('gemini-team-notify')])).toBe('notification')
    expect(polluxTurnSource([message('user')])).toBe('user')
    expect(polluxTurnSource([message('gemini-team-notify'), message('user')])).toBe('user')
    expect(polluxTurnSource([message('working-directory')])).toBe('other')
  })
})

import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { CACHE_GUARD_LABEL_COMPACT, CACHE_GUARD_LABEL_STOP, CACHE_GUARD_QUESTION_ID } from '../src/cache-guard-contract.ts'
import { CacheGuard } from '../src/host/cache-guard.ts'
import { admitPreStepUserInput } from '../src/waiting-user.ts'

describe('Pollux cache guard admission and user ledger accounting', () => {
  const selection = { provider: 'gpt', model: 'gpt-test', reasoningEffort: ReasoningEffortId('high') }
  function tool(name: string) {
    return { name, description: name, parameters: { type: 'object' as const, properties: {} } }
  }
  function setup(choose: typeof CACHE_GUARD_LABEL_COMPACT | typeof CACHE_GUARD_LABEL_STOP, compact = { kind: 'success' as const, text: 'Compacted' }) {
    const first = createUserMessage({ content: [{ type: 'text', text: '第一条' }], source: { kind: 'user' } })
    const second = createUserMessage({ content: [{ type: 'text', text: '第二条' }], source: { kind: 'user' } })
    const send = vi.fn()
    const ask = vi.fn(async () => ({ answers: [{ id: CACHE_GUARD_QUESTION_ID, selected: [choose] }] }))
    const execute = vi.fn(async () => ({ commandId: 'compact', result: compact }))
    const systemEvent = { type: 'system/message', seq: 1, time: 1, surfaceOp: 'append', data: { turn: 1, step: 1, message: { role: 'system', source: { kind: 'system-prompt' }, id: 'sys', content: [{ type: 'text', text: 'pollux prompt' }] } } }
    const baselineTools = [tool('reply_user')]
    const currentTools = [tool('start_work')]
    const session = { requestHeader: () => ({ config: { provider: selection.provider, model: selection.model, reasoningEffort: selection.reasoningEffort, maxTokens: 1024 }, tools: baselineTools }), surface: { nodes: [1] }, eventAt: () => systemEvent, toolHistory: () => ({ tools: baselineTools, updates: [] }), snapshotEvents: () => [] }
    const agent = { id: 'pollux', session, ctx: { tools: { getAll: () => currentTools }, systemPrompt: { assemble: async () => ({ sections: [{ name: 'pollux', text: 'pollux prompt' }], contexts: [], variables: {}, tools: currentTools }) } }, whenIdle: async () => undefined, send } as never
    const ctx = { userQuestions: { ask }, agents: { turnBoundaryOf: () => ({ lastTurn: 1 }) }, tokenMeter: { contextPressure: () => ({ pressureTokens: 100_000, contextWindow: 786_000 }) }, agentPresets: { serviceFor: () => ({ previewCompactNow: () => ({ shadowedTokenCount: 96_000 }) }) }, get: () => ({ execute }) } as never
    const guard = new CacheGuard(ctx, () => 38_500)
    const admission = async (messages: readonly ReturnType<typeof createUserMessage>[], recorded: { n: number }) => admitPreStepUserInput({
      role: 'pollux',
      userInputCount: messages.length,
      modelSelection: selection,
      requested: { kind: 'enter' as const, messages: [...messages] },
      guard: decision => guard.guard({ agent, role: 'pollux', step: 1, messages, selection, decision, signal: new AbortController().signal }),
      recordAccepted: async () => { recorded.n += messages.length },
    })
    return { agent, execute, send, ask, admission, first, second }
  }

  it('does not record user input on rejected manual compact admission; records once after successful requeue re-enters', async () => {
    const f = setup(CACHE_GUARD_LABEL_COMPACT)
    const recorded = { n: 0 }
    expect((await f.admission([f.first, f.second], recorded)).kind).toBe('reject')
    expect(recorded.n).toBe(0)
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledTimes(2))
    expect(f.send.mock.calls).toEqual([[f.first, 'next-turn', true], [f.second, 'next-turn', false]])
    expect((await f.admission([f.first, f.second], recorded)).kind).toBe('enter')
    expect(recorded.n).toBe(2)
    expect(f.execute).toHaveBeenCalledTimes(1)
    expect(f.ask).toHaveBeenCalledTimes(1)
  })

  it('does not record user input on stop or after all compaction attempts fail', async () => {
    const stop = setup(CACHE_GUARD_LABEL_STOP)
    const stopped = { n: 0 }
    expect((await stop.admission([stop.first], stopped)).kind).toBe('reject')
    expect(stopped.n).toBe(0)
    expect(stop.send).not.toHaveBeenCalled()
    const failed = setup(CACHE_GUARD_LABEL_COMPACT)
    failed.execute.mockReset()
    for (let i = 0; i < 5; i += 1) failed.execute.mockRejectedValueOnce(new Error(`timeout-${i + 1}`))
    const failedCount = { n: 0 }
    expect((await failed.admission([failed.first], failedCount)).kind).toBe('reject')
    expect(failedCount.n).toBe(0)
    await vi.waitFor(() => expect(failed.execute).toHaveBeenCalledTimes(5))
    expect(failed.send).not.toHaveBeenCalled()
  })

  it('records a multi-user batch once only on direct enter and skips non-user/empty/non-Pollux batches', async () => {
    const counts: number[] = []
    const requested: PreStepDecision = { kind: 'enter', messages: [] }
    await admitPreStepUserInput({ role: 'pollux', userInputCount: 2, modelSelection: selection, requested, guard: async d => d, recordAccepted: async () => { counts.push(2) } })
    await admitPreStepUserInput({ role: 'pollux', userInputCount: 0, modelSelection: selection, requested, guard: async d => d, recordAccepted: async () => { counts.push(0) } })
    await admitPreStepUserInput({ role: 'castor', userInputCount: 1, modelSelection: selection, requested, guard: async d => d, recordAccepted: async () => { counts.push(1) } })
    await admitPreStepUserInput({ role: 'pollux', userInputCount: 1, modelSelection: undefined, requested, guard: async () => { throw new Error('not called') }, recordAccepted: async () => { counts.push(1) } })
    const rejected: PreStepDecision = { kind: 'reject' }
    await admitPreStepUserInput({ role: 'pollux', userInputCount: 2, modelSelection: selection, requested, guard: async () => rejected, recordAccepted: async () => { counts.push(2) } })
    expect(counts).toEqual([2, 1])
  })
})
