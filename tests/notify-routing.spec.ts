import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { Interactions } from '../src/interactions.ts'

type UserMessage = Parameters<Agent['followup']>[0]

function fixture(input: {
  readonly role: 'pollux' | 'castor'
  readonly waitingUser?: boolean
  readonly activeTask?: boolean
  readonly openWork?: boolean
}) {
  const signal = new AbortController().signal
  const caller = {
    id: input.role === 'pollux' ? 'pollux-1' : 'castor-1',
    session: {},
  } as unknown as Agent
  const target = {
    id: input.role === 'pollux' ? 'castor-1' : 'pollux-1',
    inbox: {
      nextTurn: [] as UserMessage[],
      nextStep: [] as UserMessage[],
      replace: vi.fn((messageId: UserMessage['id'], replacement: UserMessage) => {
        const turnIndex = nextTurn.findIndex(message => message.id === messageId)
        if (turnIndex >= 0) {
          nextTurn[turnIndex] = replacement
          return true
        }
        const stepIndex = nextStep.findIndex(message => message.id === messageId)
        if (stepIndex >= 0) {
          nextStep[stepIndex] = replacement
          return true
        }
        return false
      }),
    },
    followup: vi.fn((message: UserMessage) => {
      nextTurn.push(message)
    }),
    send: vi.fn((message: UserMessage, queue: 'next-turn' | 'next-step', _wakeup: boolean) => {
      if (queue === 'next-turn') nextTurn.push(message)
      else nextStep.push(message)
    }),
    steer: vi.fn((message: UserMessage) => {
      nextStep.push(message)
    }),
  }
  const nextTurn = target.inbox.nextTurn
  const nextStep = target.inbox.nextStep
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
        activeTask: input.activeTask ?? true,
        waitingUser: input.waitingUser === true,
        castor: { childId: 'castor-1', messageId: 'ready' },
      },
    })),
  }
  const ledger = {
    balance: vi.fn(() => input.openWork === false ? 0 : -1),
    correct: vi.fn(async () => undefined),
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
    ledger as never,
    async () => undefined,
  )
  const exec = {
    agent: caller,
    signal,
  } as ToolRunContext
  const polluxAgent = target as unknown as Agent
  return {
    caller,
    ctx,
    exec,
    interactions,
    ledger,
    polluxAgent,
    nextStep,
    nextTurn,
    replace: target.inbox.replace,
    sendMessage,
    signal,
    target,
    teams,
  }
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
    const message = f.target.followup.mock.calls[0]?.[0] as unknown as {
      source: {
        kind: string
        form: string
        senderSessionId: string
        notifications: Array<{ goal: string; status: string }>
      }
      content: Array<{ type: string; text?: string }>
    }
    expect(message.source).toEqual({
      kind: 'gemini-team-notify',
      form: 'relay',
      senderSessionId: 'castor-1',
      notifications: [{
        goal: '确认当前实现',
        status: '已读取入口文件，尚未运行测试',
      }],
    })
    const text = message.content.map(block => block.text ?? '').join('')
    expect(text).toContain('Castor Agent → Pollux · notify_pollux 阶段通知（1 条）')
    expect(text).toContain('来源：Castor Agent')
    expect(text).toContain('目标：确认当前实现')
  })

  it('holds the notification without waking Pollux while Pollux waits for the user', async () => {
    const f = fixture({ role: 'castor', waitingUser: true })

    await f.interactions.notifyPollux(f.exec, {
      goal: '目标',
      status: '状态',
    })

    expect(f.target.followup).not.toHaveBeenCalled()
    expect(f.target.steer).toHaveBeenCalledWith(expect.any(Object))
  })

  it('merges consecutive notifications into one next-turn batch', async () => {
    const f = fixture({ role: 'castor' })

    await f.interactions.notifyPollux(f.exec, { goal: '目标一', status: '状态一' })
    await f.interactions.notifyPollux(f.exec, { goal: '目标二', status: '状态二' })
    await f.interactions.notifyPollux(f.exec, { goal: '目标三', status: '状态三' })
    await f.interactions.notifyPollux(f.exec, { goal: '目标四', status: '状态四' })

    expect(f.target.followup).toHaveBeenCalledOnce()
    expect(f.replace).toHaveBeenCalledTimes(3)
    expect(f.nextTurn).toHaveLength(1)
    const message = f.nextTurn[0]!
    expect(message.source.kind).toBe('gemini-team-notify')
    if (message.source.kind === 'gemini-team-notify') {
      expect(message.source.notifications).toEqual([
        { goal: '目标一', status: '状态一' },
        { goal: '目标二', status: '状态二' },
        { goal: '目标三', status: '状态三' },
        { goal: '目标四', status: '状态四' },
      ])
    }
    const text = message.content.map(block => block.type === 'text' ? block.text : '').join('')
    expect(text).toContain('Castor Agent → Pollux · notify_pollux 阶段通知（4 条）')
    expect(text.match(/目标：/gu)).toHaveLength(4)
    expect(text).toContain('[4/4]')
  })

  it('merges notifications in next-step while Pollux waits for the user', async () => {
    const f = fixture({ role: 'castor', waitingUser: true })

    await f.interactions.notifyPollux(f.exec, { goal: '目标一', status: '状态一' })
    await f.interactions.notifyPollux(f.exec, { goal: '目标二', status: '状态二' })

    expect(f.target.steer).toHaveBeenCalledOnce()
    expect(f.replace).toHaveBeenCalledOnce()
    expect(f.nextStep).toHaveLength(1)
    expect(f.nextTurn).toHaveLength(0)
    expect(f.nextStep[0]?.content.map(block => block.type === 'text' ? block.text : '').join(''))
      .toContain('（2 条）')
  })

  it('keeps a user-triggered turn separate from notifications', async () => {
    const f = fixture({ role: 'castor' })
    f.interactions.classifyPolluxTurn(f.polluxAgent, 1, [{ source: { kind: 'user' } }] as never)

    await f.interactions.notifyPollux(f.exec, { goal: '目标一', status: '状态一' })
    await f.interactions.notifyPollux(f.exec, { goal: '目标二', status: '状态二' })

    expect(f.target.send).not.toHaveBeenCalled()
    expect(f.target.followup).toHaveBeenCalledOnce()
    expect(f.nextTurn).toHaveLength(1)
    expect(f.nextStep).toHaveLength(0)
  })

  it('steers new notifications to the next step of a notification-triggered turn', async () => {
    const f = fixture({ role: 'castor' })
    f.interactions.classifyPolluxTurn(f.polluxAgent, 1, [{ source: { kind: 'gemini-team-notify' } }] as never)

    await f.interactions.notifyPollux(f.exec, { goal: '目标一', status: '状态一' })
    await f.interactions.notifyPollux(f.exec, { goal: '目标二', status: '状态二' })

    expect(f.target.followup).not.toHaveBeenCalled()
    expect(f.target.steer).toHaveBeenCalledTimes(1)
    expect(f.target.steer).toHaveBeenCalledWith(expect.any(Object))
    expect(f.replace).toHaveBeenCalledOnce()
    expect(f.nextStep).toHaveLength(1)
    expect(f.nextStep[0]?.source.kind).toBe('gemini-team-notify')
    if (f.nextStep[0]?.source.kind === 'gemini-team-notify') {
      expect(f.nextStep[0].source.notifications).toEqual([
        { goal: '目标一', status: '状态一' },
        { goal: '目标二', status: '状态二' },
      ])
    }
  })

  it('returns to next-turn once user input belongs to a notification-triggered turn', async () => {
    const f = fixture({ role: 'castor' })
    f.interactions.classifyPolluxTurn(f.polluxAgent, 1, [{ source: { kind: 'gemini-team-notify' } }] as never)
    f.interactions.classifyPolluxTurn(f.polluxAgent, 1, [{ source: { kind: 'user' } }] as never)
    f.interactions.classifyPolluxTurn(f.polluxAgent, 1, [{ source: { kind: 'working-directory' } }] as never)

    await f.interactions.notifyPollux(f.exec, { goal: '目标', status: '状态' })

    expect(f.target.send).not.toHaveBeenCalled()
    expect(f.target.followup).toHaveBeenCalledOnce()
  })

  it('does not let a new turn inherit the previous notification origin', async () => {
    const f = fixture({ role: 'castor' })
    f.interactions.classifyPolluxTurn(f.polluxAgent, 1, [{ source: { kind: 'gemini-team-notify' } }] as never)
    f.interactions.classifyPolluxTurn(f.polluxAgent, 2, [{ source: { kind: 'working-directory' } }] as never)

    await f.interactions.notifyPollux(f.exec, { goal: '目标', status: '状态' })

    expect(f.target.send).not.toHaveBeenCalled()
    expect(f.target.followup).toHaveBeenCalledOnce()
  })
})

describe('correct_castor routing', () => {
  it('steers the bound Castor directly while work is open', async () => {
    const f = fixture({ role: 'pollux' })

    await f.interactions.correctCastor(f.exec, {
      content: '范围过广，停止继续探索，只回答当前现状。',
    })

    expect(f.sendMessage).toHaveBeenCalledWith(
      f.caller,
      SessionId('castor-1'),
      [{ type: 'text', text: 'Pollux instruction\n\n范围过广，停止继续探索，只回答当前现状。' }],
      { signal: f.signal },
    )
    expect(f.target.followup).not.toHaveBeenCalled()
  })

  it('requires an active work before steering Castor', async () => {
    const f = fixture({ role: 'pollux', activeTask: false })

    await expect(f.interactions.correctCastor(f.exec, { content: '调整方向' }))
      .rejects.toThrow('当前没有进行中的团队工作')
    expect(f.sendMessage).not.toHaveBeenCalled()
  })

  it('requires an open work ledger interaction before steering Castor', async () => {
    const f = fixture({ role: 'pollux', openWork: false })

    await expect(f.interactions.correctCastor(f.exec, { content: '追加要求' }))
      .rejects.toThrow('当前没有开放的 work')
    expect(f.sendMessage).not.toHaveBeenCalled()
  })
})
