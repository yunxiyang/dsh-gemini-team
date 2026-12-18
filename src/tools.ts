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
    accepted: { type: 'boolean', required: true },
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
  accepted: boolean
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
        description: '向当前正在执行的 Castor 发送方向纠正。纠正会直接插入 Castor 的下一步，不结清当前 work，也不结束 Pollux 当前 turn。',
        parameters: {
          content: {
            ...text,
            required: true,
            description: '说明 Castor 当前具体哪里偏离了目标，以及应该修正到的方向。',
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
        name: 'supplement_work',
        description: '在当前开放工作内给 Castor 追加要求并结束当前 turn。任务清单必须恰有一个 active: true。',
        parameters: { content: { ...text, required: true }, display: text },
        output: { schema: terminalOutput, render: terminalRender },
        execute: ({ content, display }, exec) =>
          interactions.polluxTool(exec, { kind: 'supplement_work', content }, display),
      }),
      defineTool({
        name: 'ask_castor',
        description: '向 Castor 提出需要它回答的问题并结束当前 turn。',
        parameters: { content: { ...text, required: true }, display: text },
        output: { schema: terminalOutput, render: terminalRender },
        execute: ({ content, display }, exec) =>
          interactions.polluxTool(exec, { kind: 'ask_castor', content }, display),
      }),
      defineTool({
        name: 'reply_castor',
        description: '回答 Castor 当前等待的问题并结束当前 turn。',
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
        description: '向 Pollux 提问或回答它的问题。content 是跨 Agent 交付的唯一载体。',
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
        description: '向 Pollux 发送一条中间通知，总结上一次 notify_pollux 工具调用之后到这次调用之前的执行情况。该通知不结清当前 work，也不改变任务状态。',
        parameters: {
          goal: {
            ...text,
            required: true,
            description: '自上一次 notify_pollux 调用之后，这段时间原本要完成什么。',
          },
          status: {
            ...text,
            required: true,
            description: '这段时间实际得到的结果、完成程度和限制，只写已经发生的结果，不写后续计划。',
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
          return { accepted: true as const, interrupted }
        },
      }),
      defineTool({
        name: 'report_pollux_result',
        description: '向 Pollux 提交最终结果并结清当前 work。每次 work 调用一次。',
        parameters: { content: { ...text, required: true } },
        output: { schema: accepted, render: (_args, value) => json(value) },
        async execute(args, exec) {
          await interactions.reportPolluxResult(exec, args)
          return { accepted: true as const }
        },
      }),
      defineTool({
        name: 'report_pollux_failure',
        description: '向 Pollux 提交无法继续的最终结论并结清当前 work。每次 work 调用一次。',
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
    description: '读取当前角色和团队账本。work 是 Pollux 与 Castor 的工作交接，question 是提问与答复，user 是用户与 Pollux 的对话。',
    parameters: {},
    output: { schema: { type: 'object', additionalProperties: true, properties: {} }, render: (_args, value) => json(value) },
    execute: (_args, exec) => interactions.status(exec),
  }))

  const disposers = tools.map(tool => agent.ctx.tools.register(tool))
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}
