import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { Interactions } from '../src/interactions.ts'

function fixture(input: {
  readonly role: 'pollux' | 'castor'
  readonly waitingUser?: boolean
}) {
  const signal = new AbortController().signal
  const caller = {
    id: input.role === 'pollux' ? 'pollux-1' : 'castor-1',
    session: {},
  } as unknown as Agent
  const target = {
    id: input.role === 'pollux' ? 'castor-1' : 'pollux-1',
    followup: vi.fn(),
    send: vi.fn(),
  }
  const sendMessage = vi.fn(async () => 'message-1')
  const teams = {
    contextOf: vi.fn(async () => ({
      role: input.role,
      rootId: SessionId('pollux-1'),
      root: {
        role: 'pollux',
        rootSessionId: 'pollux-1',
        sessionId: 'pollux-1',
        schemaVersion: 1,
        revision: 1,
        waitingUser: input.waitingUser === true,
        castor: { childId: 'castor-1', messageId: 'ready' },
      },
    })),
  }
  const store = {
    read: vi.fn(() => ({ role: input.role })),
  }
  const ctx = {
    on: vi.fn(() => () => undefined),
    agents: {
      get: vi.fn((id: SessionId) => id === target.id ? target : undefined),
    },
    subagents: { sendMessage },
  }
  const interactions = new Interactions(
    ctx as never,
    store as never,
    teams as never,
    {} as never,
    async () => undefined,
  )
  const exec = {
    agent: caller,
    signal,
  } as ToolRunContext
  return { caller, ctx, exec, interactions, sendMessage, signal, target, teams }
}

describe('notify_pollux routing', () => {
  it('queues a Castor notification for Pollux next-turn instead of steering its active turn', async () => {
    const f = fixture({ role: 'castor' })

    await f.interactions.notifyPollux(f.exec, {
      goal: '确认当前实现',
      status: '已读取入口文件，尚未运行测试',
    })

    expect(f.ctx.subagents.sendMessage).not.toHaveBeenCalled()
    expect(f.target.followup).toHaveBeenCalledOnce()
    expect(f.target.send).not.toHaveBeenCalled()
    const message = f.target.followup.mock.calls[0]?.[0] as {
      source: { kind: string; form: string; senderSessionId: string }
      content: Array<{ type: string; text?: string }>
    }
    expect(message.source).toEqual({
      kind: 'agent-message',
      form: 'relay',
      senderSessionId: 'castor-1',
    })
    expect(message.content.map(block => block.text ?? '').join('')).toContain('目标：确认当前实现')
  })

  it('holds the notification without waking Pollux while Pollux waits for the user', async () => {
    const f = fixture({ role: 'castor', waitingUser: true })

    await f.interactions.notifyPollux(f.exec, {
      goal: '目标',
      status: '状态',
    })

    expect(f.target.followup).not.toHaveBeenCalled()
    expect(f.target.send).toHaveBeenCalledWith(expect.any(Object), 'next-step', false)
  })
})

describe('correct_castor routing', () => {
  it('steers the bound Castor directly', async () => {
    const f = fixture({ role: 'pollux' })

    await f.interactions.correctCastor(f.exec, {
      content: '范围过广，停止继续探索，只回答当前现状。',
    })

    expect(f.sendMessage).toHaveBeenCalledWith(
      f.caller,
      SessionId('castor-1'),
      [{ type: 'text', text: 'Pollux correction\n\n范围过广，停止继续探索，只回答当前现状。' }],
      { signal: f.signal },
    )
    expect(f.target.followup).not.toHaveBeenCalled()
  })
})
