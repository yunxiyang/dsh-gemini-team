import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  CONTEXT_GROWTH_LIMIT,
  ContextCheckpoint,
} from '../src/host/context-checkpoint.ts'

function fixture(preset = 'castor') {
  let totalTokens = 0
  const guards: Array<(execution: never) => string | undefined> = []
  const agent = {
    id: 'castor-1',
    ctx: {},
  } as unknown as Agent
  const tokenMeter = {
    measure: vi.fn(() => ({ totalTokens })),
  }
  const tools = {
    guard: vi.fn((guard: (execution: never) => string | undefined) => {
      guards.push(guard)
      return () => undefined
    }),
  }
  const agentPresets = {
    composedPreset: vi.fn(() => preset),
  }
  const checkpoint = new ContextCheckpoint({
    tokenMeter,
    tools,
    agentPresets,
  } as never)
  return {
    agent,
    agentPresets,
    checkpoint,
    guards,
    setTokens: (value: number) => { totalTokens = value },
    tokenMeter,
    tools,
  }
}

describe('Castor context checkpoint', () => {
  it('triggers once when context growth first reaches 24K', () => {
    const f = fixture()
    f.setTokens(10_000)
    f.checkpoint.observe(f.agent, 1, 1)

    f.setTokens(10_000 + CONTEXT_GROWTH_LIMIT - 1)
    f.checkpoint.observe(f.agent, 1, 2)
    expect(f.checkpoint.pendingOf(f.agent)).toBe(false)

    f.setTokens(10_000 + CONTEXT_GROWTH_LIMIT)
    f.checkpoint.observe(f.agent, 1, 3)
    expect(f.checkpoint.pendingOf(f.agent)).toBe(true)
  })

  it('reanchors after notify_pollux and can trigger again after another 24K', () => {
    const f = fixture()
    f.setTokens(5_000)
    f.checkpoint.observe(f.agent, 1, 1)
    f.setTokens(5_000 + CONTEXT_GROWTH_LIMIT)
    f.checkpoint.observe(f.agent, 1, 2)

    expect(f.checkpoint.pendingOf(f.agent)).toBe(true)
    f.checkpoint.consume(f.agent)
    expect(f.checkpoint.pendingOf(f.agent)).toBe(false)

    f.setTokens(60_000)
    f.checkpoint.observe(f.agent, 1, 3)
    expect(f.checkpoint.pendingOf(f.agent)).toBe(false)

    f.setTokens(60_000 + CONTEXT_GROWTH_LIMIT)
    f.checkpoint.observe(f.agent, 1, 4)
    expect(f.checkpoint.pendingOf(f.agent)).toBe(true)
  })

  it('keeps the checkpoint anchor across Castor turns', () => {
    const f = fixture()
    f.setTokens(5_000)
    f.checkpoint.observe(f.agent, 1, 1)
    f.setTokens(5_000 + CONTEXT_GROWTH_LIMIT)
    f.checkpoint.observe(f.agent, 1, 2)
    expect(f.checkpoint.pendingOf(f.agent)).toBe(true)
    f.checkpoint.consume(f.agent)
    f.setTokens(5_000 + CONTEXT_GROWTH_LIMIT)
    f.checkpoint.observe(f.agent, 1, 3)

    f.setTokens(5_000 + CONTEXT_GROWTH_LIMIT * 2 - 1)
    f.checkpoint.observe(f.agent, 2, 1)
    expect(f.checkpoint.pendingOf(f.agent)).toBe(false)

    f.setTokens(5_000 + CONTEXT_GROWTH_LIMIT * 2 + 1)
    f.checkpoint.observe(f.agent, 2, 2)
    expect(f.checkpoint.pendingOf(f.agent)).toBe(true)
  })

  it('uses a global guard that denies only Castor while a checkpoint is pending', () => {
    const f = fixture()
    f.setTokens(5_000)
    f.checkpoint.observe(f.agent, 1, 1)
    f.setTokens(5_000 + CONTEXT_GROWTH_LIMIT)
    f.checkpoint.observe(f.agent, 1, 2)
    const dispose = f.checkpoint.installGuard()
    const guard = f.guards[0]!

    expect(f.tools.guard).toHaveBeenCalledOnce()
    const denied = { name: 'bash', arguments: { command: 'pwd' }, agent: f.agent }
    expect(guard(denied as never)).toContain('notify_pollux')
    expect(f.checkpoint.interruptedOf(f.agent)).toEqual([{
      name: 'bash',
      arguments: { command: 'pwd' },
    }])
    expect(guard({ name: 'notify_pollux', agent: f.agent } as never)).toBeUndefined()

    f.agentPresets.composedPreset.mockReturnValue('other')
    expect(guard({ name: 'bash', agent: f.agent } as never)).toBeUndefined()

    f.agentPresets.composedPreset.mockReturnValue('castor')
    f.checkpoint.consume(f.agent)
    expect(f.checkpoint.interruptedOf(f.agent)).toEqual([])
    expect(guard({ name: 'bash', agent: f.agent } as never)).toBeUndefined()
    dispose()
  })
})
