import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-shell'
import type { Interactions } from './interactions.ts'
import type { ContextCheckpoint } from './host/context-checkpoint.ts'
import type { Role } from './roles.ts'
import { castorHandoffKinds } from './state/schema.ts'

const text = { type: 'string' } as const
const json = (value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }]
const accepted = { type: 'object', additionalProperties: false, properties: { accepted: { type: 'boolean' } } } as const
const notifyOutput = {
  type: 'object',
  additionalProperties: false,
  properties: {
    interrupted: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { ...text, required: true },
          arguments: { ...text, required: true },
        },
      },
    },
  },
} as const
const notifyRender = (_args: unknown, value: {
  interrupted: readonly { name: string; arguments: string }[]
}) => [{
  type: 'text' as const,
  text: value.interrupted.length === 0
    ? '已通知 Pollux。'
    : [
        '已通知 Pollux。',
        '继续执行被拦截的工具调用：',
        ...value.interrupted.map(call => `${call.name}(${call.arguments})`),
      ].join('\n'),
}]
const terminalOutput = {
  type: 'object',
  additionalProperties: false,
  properties: {
    accepted: { type: 'boolean' },
    display: { type: 'string' },
  },
} as const
const terminalRender = (_args: unknown, value: { display: string }) => [
  { type: 'text' as const, text: value.display || '已结束当前 turn。' },
]
const taskListOutput = {
  type: 'object',
  additionalProperties: false,
  properties: { content: text },
} as const
const taskListRender = (_args: unknown, value: { content: string }) => [
  { type: 'text' as const, text: value.content || '任务列表为空。' },
]

export function installTeamTools(
  agent: Agent,
  role: Role,
  interactions: Interactions,
  checkpoint: ContextCheckpoint,
): () => void {
  const tools: ToolDefinition[] = []

  if (role === 'pollux') {
    tools.push(
      defineTool({
        name: 'read_task_list',
        description: '读取 Pollux 当前维护的任务清单。清单只包含尚未完成或放弃的任务。',
        parameters: {},
        output: { schema: taskListOutput, render: taskListRender },
        execute: (_args, exec) => interactions.readTaskList(exec),
      }),
      defineTool({
        name: 'update_task_list',
        description: '用 content 整体替换当前任务清单。每项写 title、note、active；active: true 最多一个。',
        parameters: { content: { ...text, required: true } },
        output: { schema: taskListOutput, render: taskListRender },
        execute: ({ content }, exec) => interactions.updateTaskList(exec, { content }),
      }),
      defineTool({
        name: 'correct_castor',
        description: '在存在正文的当前开放 work 内向 Castor 追加要求或纠正执行方向；旧格式无正文的开放 work 需先走既有显式恢复流程。内容会直接插入 Castor 的下一步，并作为纠正记录显示在 personalLedger；不结清 work，也不改变余额进展版本或重置 Supervisor 提醒。调用后用 wait_team 结束本轮。',
        parameters: {
          content: {
            ...text,
            required: true,
            description: '写清要追加的要求，或 Castor 当前具体哪里偏离了目标以及应该修正到的方向。',
          },
        },
        output: { schema: accepted, render: (_args, value) => json(value) },
        async execute({ content }, exec) {
          await interactions.correctCastor(exec, { content })
          return { accepted: true as const }
        },
      }),
      defineTool({
        name: 'reply_user',
        description: '回复用户并结束当前 turn。content 是用户会看到的正文。',
        parameters: { content: { ...text, required: true } },
        output: { schema: terminalOutput, render: terminalRender },
        execute: ({ content }, exec) => interactions.polluxTool(exec, { kind: 'reply_user', content }, content),
      }),
      defineTool({
        name: 'waiting_user',
        description: '向用户提出需要回答的问题，登记等待真实用户输入，并结束当前 turn。',
        parameters: { question: { ...text, required: true }, display: text },
        output: { schema: terminalOutput, render: terminalRender },
        execute: ({ question, display }, exec) =>
          interactions.polluxTool(exec, { kind: 'waiting_user', question }, display ?? question),
      }),
      defineTool({
        name: 'wait_team',
        description: '处理完当前消息并等待 Castor 后续回报时使用，调用后结束当前 turn。',
        parameters: { display: text },
        output: { schema: terminalOutput, render: terminalRender },
        execute: ({ display }, exec) => interactions.polluxTool(exec, { kind: 'wait_team' }, display),
      }),
      defineTool({
        name: 'start_work',
        description: '把一项工作交给 Castor 并结束当前 turn。任务清单必须恰有一个 active: true。',
        parameters: { content: { ...text, required: true }, display: text },
        output: { schema: terminalOutput, render: terminalRender },
        execute: ({ content, display }, exec) =>
          interactions.polluxTool(exec, { kind: 'start_work', content }, display),
      }),
      defineTool({
        name: 'ask_castor',
        description: '向 Castor 提出需要它回答的问题并结束当前 turn。提问正文会记入当前已打开的 question；Castor 通过配对的 team_handoff(reply) 回答成功后关闭该 question 并清理其正文。',
        parameters: { content: { ...text, required: true }, display: text },
        output: { schema: terminalOutput, render: terminalRender },
        execute: ({ content, display }, exec) =>
          interactions.polluxTool(exec, { kind: 'ask_castor', content }, display),
      }),
      defineTool({
        name: 'reply_castor',
        description: '回答 Castor 当前等待的问题并结束当前 turn。回答正文会记入当前已打开的 question，成功后关闭该 question 并清理其正文。',
        parameters: { content: { ...text, required: true }, display: text },
        output: { schema: terminalOutput, render: terminalRender },
        execute: ({ content, display }, exec) =>
          interactions.polluxTool(exec, { kind: 'reply_castor', content }, display),
      }),
      defineTool({
        name: 'team_finish',
        description: '当前团队交互已经全部结清并正常完成时使用，调用后结束当前 turn。',
        parameters: { display: text },
        output: { schema: terminalOutput, render: terminalRender },
        execute: ({ display }, exec) => interactions.polluxTool(exec, { kind: 'team_finish' }, display),
      }),
      defineTool({
        name: 'team_stop',
        description: '停止当前团队任务并结束当前 turn。',
        parameters: { reason: { ...text, required: true }, display: text },
        output: { schema: terminalOutput, render: terminalRender },
        execute: ({ reason, display }, exec) =>
          interactions.polluxTool(exec, { kind: 'team_stop', reason }, display),
      }),
    )
  }

  if (role === 'castor') {
    tools.push(
      defineTool({
        name: 'team_handoff',
        description: '向 Pollux 提问或回答它的问题。content 是跨 Agent 交付的唯一载体。ask 的提问正文会记入当前已打开的 question；reply 的回答正文会记入该 question，成功后关闭该 question 并清理其正文。',
        parameters: {
          kind: { ...text, enum: castorHandoffKinds, required: true },
          content: { ...text, required: true },
        },
        output: { schema: accepted, render: (_args, value) => json(value) },
        async execute(args, exec) {
          await interactions.handoff(exec, args)
          return { accepted: true as const }
        },
      }),
      defineTool({
        name: 'notify_pollux',
        description: '向 Pollux 发送中间的阶段汇报，不结清当前 work，也不改变任务状态。',
        parameters: {
          goal: {
            ...text,
            required: true,
            description: '自最近一次 notify_pollux 工具结果之后，这段时间原本要完成什么。',
          },
          status: {
            ...text,
            required: true,
            description: '这段时间实际完成了什么、还剩什么，以及仍存在的限制。',
          },
        },
        output: { schema: notifyOutput, render: notifyRender },
        async execute(args, exec) {
          const interrupted = checkpoint.interruptedOf(exec.agent).map(call => ({
            name: call.name,
            arguments: JSON.stringify(call.arguments) ?? String(call.arguments),
          }))
          await interactions.notifyPollux(exec, args)
          checkpoint.consume(exec.agent)
          return { interrupted }
        },
      }),
      defineTool({
        name: 'report_pollux_result',
        description: '向 Pollux 提交最终结果并结清当前 work，清理对应的 work 正文和纠正记录。每次 work 调用一次。',
        parameters: { content: { ...text, required: true } },
        output: { schema: accepted, render: (_args, value) => json(value) },
        async execute(args, exec) {
          await interactions.reportPolluxResult(exec, args)
          return { accepted: true as const }
        },
      }),
      defineTool({
        name: 'report_pollux_failure',
        description: '向 Pollux 提交无法继续的最终结论并结清当前 work，清理对应的 work 正文和纠正记录。每次 work 调用一次。',
        parameters: { content: { ...text, required: true } },
        output: { schema: accepted, render: (_args, value) => json(value) },
        async execute(args, exec) {
          await interactions.reportPolluxFailure(exec, args)
          return { accepted: true as const }
        },
      }),
      defineTool({
        name: 'run_checks',
        description: '在只读沙箱中运行本次交付的构建、测试或验证命令。',
        parameters: { command: { ...text, required: true } },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              exitCode: { type: 'integer' },
              stdout: text,
              stderr: text,
              truncated: { type: 'boolean' },
            },
          },
          render: (_args, value) => json(value),
        },
        async execute({ command }, exec) {
          const shell = agent.ctx.get('shell')
          const workspaceRoot = agent.session.header.cwd
          if (exec.agent !== agent || !shell?.sandboxMode || !workspaceRoot) {
            throw new HarnessError('Checks require a sandboxed workspace shell', 'GEMINI_CHECKS_UNAVAILABLE')
          }
          if (!command.trim()) throw new HarnessError('Check command is empty', 'GEMINI_BAD_CALL')
          const process = await shell.execute(shell.resolve({
            command,
            workdir: workspaceRoot,
            signal: exec.signal,
            sandboxPolicy: { mode: 'read-only', workspaceRoot, sessionId: agent.id },
          }))
          const result = await process.result()
          if (result.sandbox?.mode !== 'read-only' || result.sandbox.enforcement !== 'full'
            || result.sandbox.runnerFailed || result.sandbox.denied || result.timedOut || result.aborted || result.exitCode === null) {
            throw new HarnessError(
              `Check did not complete under the read-only workspace policy: ${result.stderr.text}`,
              'GEMINI_CHECK_FAILED',
            )
          }
          return {
            exitCode: result.exitCode,
            stdout: result.stdout.text,
            stderr: result.stderr.text,
            truncated: result.stdout.truncated || result.stderr.truncated,
          }
        },
      }),
    )
  }

  tools.push(defineTool({
    name: 'team_status',
    description: '读取当前角色、团队状态及账本。返回 role、activeTask、waitingUser、total、entries 和 personalLedger。personalLedger 以当前角色为中心，说明团队账目中谁在等谁、余额方向、work/question 的开放原文、创建时间、纠正记录和对应结清工具；user 只显示余额、不保存正文且不计入团队净额。',
    parameters: {},
    output: { schema: { type: 'object', additionalProperties: true, properties: {} }, render: (_args, value) => json(value) },
    execute: (_args, exec) => interactions.status(exec),
  }))

  const disposers = tools.map(tool => agent.ctx.tools.register(tool))
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}
