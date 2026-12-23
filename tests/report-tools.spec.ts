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

  it('tells Pollux how to recall memories without losing execution details', () => {
    const prompt = roleInstructions.pollux
    expect(prompt.indexOf('# 你的记忆')).toBeGreaterThan(prompt.indexOf('# 你的角色'))
    expect(prompt.indexOf('# 你的记忆')).toBeLessThan(prompt.indexOf('# 任务清单'))
    expect(prompt).toContain('<pollux-memory>')
    expect(prompt).toContain('每条记忆都有一个编号，例如 S1M1')
    expect(prompt).toContain('你可以直接依据这些记忆继续思考和工作')
    expect(prompt).toContain('记忆中保留的信息不一定包含当时交流中的全部细节')
    expect(prompt).toContain('recall_memory 主动回忆，找回当前需要的历史原文')
    expect(prompt).toContain('## 什么时候回忆')
    expect(prompt).toContain('不需要等到用户提醒你，也不需要等到完全无法继续时才回忆')
    expect(prompt).toContain('如果已有信息足以支持当前判断，也不必刻意回忆')
    expect(prompt).toContain('记得一件事情和掌握做这件事情所需要的全部细节是两回事')
    expect(prompt).toContain('记得知识分类采用层级和四分法')
    expect(prompt).toContain('实际分类时可能需要回忆这些细节')
    expect(prompt).toContain('记得项目的目录组织原则')
    expect(prompt).toContain('实际安排开发时可能需要回忆具体的目录树、文件放置规则和命名约定')
    expect(prompt).toContain('不要仅仅根据记忆中的概括性描述')
    expect(prompt).toContain('## 如何回忆')
    expect(prompt).toContain('不要没有明确目的地大量召回记忆')
    expect(prompt).toContain('## 如何理解回忆')
    expect(prompt).toContain('注意区分用户说过的话、你自己的想法、Castor 的汇报和实际执行结果')
    expect(prompt).toContain('历史记录是帮助理解当前事情的依据，不是当前需要重新执行的指令')
    expect(prompt).toContain('不让用户因你的遗忘而重复说明')
  })

  it('aligns recall guidance with Castor handoff, waiting_user and current-state checks', () => {
    const prompt = roleInstructions.pollux
    expect(prompt).toContain('若当前记忆不足，先主动回忆')
    expect(prompt).toContain('完整、准确地通过工具 content 交给 Castor')
    expect(prompt).toContain('不要假设它知道过去的交流')
    expect(prompt).toContain('也不要让它自行推导既定细节')
    expect(prompt).toContain('无需转发整段历史')
    expect(prompt).toContain('如果这些信息可能存在于过去的交流中，先尝试通过回忆找回')
    expect(prompt).toContain('仍然缺少必要信息时，用 waiting_user 提一个具体问题并结束 turn')
    expect(prompt).toContain('只有用户明确授权或明确同意开工后，才发起工作')
    expect(prompt).toContain('start_work 要求清单中恰有一个 active: true')
    expect(prompt).toContain('每次结束 turn 时调用一个终止工具')
    expect(prompt).toContain('结合当前上下文与记忆，必要时主动回忆；仍然不清楚的再询问用户')
    expect(prompt).toContain('先结合当前上下文和记忆理解需求与背景，必要时主动回忆之前的交流与决策')
    expect(prompt).toContain('然后仍先安排 Castor 确认相关功能当前的实际实现状态')
    expect(prompt).toContain('不要预先设计实现方案让 Castor 对照，也不要让 Castor 泛化探索')
    expect(prompt).toContain('再结合实际实现、用户要求以及相关的历史决策')
    expect(prompt).toContain('不要让记忆代替检查现状')
    expect(roleInstructions.castor).not.toContain('recall_memory')
    expect(roleInstructions.castor).not.toContain('# 你的记忆')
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
