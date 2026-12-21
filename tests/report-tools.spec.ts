import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ContextCheckpoint } from '../src/host/context-checkpoint.ts'
import type { Interactions } from '../src/interactions.ts'
import { roleInstructions, type Role } from '../src/roles.ts'
import { installTeamTools } from '../src/tools.ts'

function toolsFor(role: Role): ToolDefinition[] {
  const tools: ToolDefinition[] = []
  const checkpoint = {
    interruptedOf: () => [],
    consume: () => undefined,
  } as unknown as ContextCheckpoint
  const agent = {
    ctx: {
      tools: {
        register(tool: ToolDefinition) {
          tools.push(tool)
          return () => undefined
        },
      },
    },
  } as unknown as Agent
  installTeamTools(agent, role, {} as Interactions, checkpoint)
  return tools
}

describe('two-agent tool boundaries', () => {
  it('gives Castor the notify and closing tools for Pollux', () => {
    const castorTools = toolsFor('castor')
    const names = castorTools.map(tool => tool.name)
    expect(names).toContain('team_handoff')
    expect(names).toContain('notify_pollux')
    expect(names).not.toContain('report_pollux_msg')
    expect(names).toContain('report_pollux_result')
    expect(names).toContain('report_pollux_failure')
    expect(names).toContain('run_checks')
    const notify = castorTools.find(tool => tool.name === 'notify_pollux')
    expect(notify?.description).toContain('阶段汇报')
    expect(notify?.description).not.toContain('step')
  })

  it('keeps Pollux on terminal, task-list and correction tools', () => {
    const names = toolsFor('pollux').map(tool => tool.name)
    expect(names).toContain('reply_user')
    expect(names).toContain('waiting_user')
    expect(names).toContain('start_work')
    expect(names).not.toContain('supplement_work')
    expect(names).toContain('ask_castor')
    expect(names).toContain('correct_castor')
    expect(names).not.toContain('report_pollux_result')
  })

  it('keeps both role prompts on the same two-agent boundary', () => {
    expect(roleInstructions.pollux).toContain('Castor')
    expect(roleInstructions.pollux).toContain('安排 Castor 确认相关功能当前的实际实现状态')
    expect(roleInstructions.pollux).not.toContain('写清楚应该的实现')
    expect(roleInstructions.pollux).not.toContain('成员')
    expect(roleInstructions.pollux).toContain('notify_pollux')
    expect(roleInstructions.pollux).toContain('correct_castor')
    expect(roleInstructions.pollux).not.toContain('supplement_work')
    expect(roleInstructions.pollux).not.toContain('supplement 和')
    expect(roleInstructions.pollux).not.toContain('report_pollux_msg')
    expect(roleInstructions.pollux).not.toContain('一个 step')
    expect(roleInstructions.castor).toContain('report_pollux_result')
    expect(roleInstructions.castor).toContain('notify_pollux')
    expect(roleInstructions.castor).toContain('最近一次 notify_pollux 工具结果')
    expect(roleInstructions.castor).toContain('correct_castor')
    expect(roleInstructions.castor).not.toContain('supplement_work')
    expect(roleInstructions.castor).not.toContain('supplement 和')
    expect(roleInstructions.castor).not.toContain('report_pollux_msg')
    expect(roleInstructions.castor).not.toContain('一个 step')
    expect(roleInstructions.castor).not.toContain('那个 step')
    expect(roleInstructions.castor).not.toContain('成员')
  })

  it('returns the interrupted call from notify_pollux after the report succeeds', async () => {
    const tools: ToolDefinition[] = []
    const agent = {
      ctx: {
        tools: {
          register(tool: ToolDefinition) {
            tools.push(tool)
            return () => undefined
          },
        },
      },
    } as unknown as Agent
    const consume = vi.fn()
    const notifyPollux = vi.fn(async () => undefined)
    const checkpoint = {
      interruptedOf: () => [{ name: 'bash', arguments: { command: 'pwd' } }],
      consume,
    } as unknown as ContextCheckpoint
    installTeamTools(
      agent,
      'castor',
      { notifyPollux } as unknown as Interactions,
      checkpoint,
    )
    const tool = tools.find(candidate => candidate.name === 'notify_pollux')!
    const args = { goal: '确认目录', status: '已准备执行 pwd' }
    const value = await tool.execute(args, {
      agent,
      signal: new AbortController().signal,
    } as never)

    expect(notifyPollux).toHaveBeenCalledWith(expect.anything(), args)
    expect(consume).toHaveBeenCalledWith(agent)
    expect(value).toEqual({
      interrupted: [{ name: 'bash', arguments: '{"command":"pwd"}' }],
    })
    expect(tool.output.render(args, value as never)).toEqual([{
      type: 'text',
      text: '已通知 Pollux。\n继续执行被拦截的工具调用：\nbash({"command":"pwd"})',
    }])
  })

  it('returns only the notification status when no tool call was interrupted', async () => {
    const tools: ToolDefinition[] = []
    const agent = {
      ctx: {
        tools: {
          register(tool: ToolDefinition) {
            tools.push(tool)
            return () => undefined
          },
        },
      },
    } as unknown as Agent
    const notifyPollux = vi.fn(async () => undefined)
    const checkpoint = {
      interruptedOf: () => [],
      consume: vi.fn(),
    } as unknown as ContextCheckpoint
    installTeamTools(agent, 'castor', { notifyPollux } as unknown as Interactions, checkpoint)
    const tool = tools.find(candidate => candidate.name === 'notify_pollux')!
    const args = { goal: '检查结果', status: '已读取文件' }
    const value = await tool.execute(args, {
      agent,
      signal: new AbortController().signal,
    } as never)

    expect(value).toEqual({ interrupted: [] })
    expect(tool.output.render(args, value as never)).toEqual([{
      type: 'text',
      text: '已通知 Pollux。',
    }])
  })
})
