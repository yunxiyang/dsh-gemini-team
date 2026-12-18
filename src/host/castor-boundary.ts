import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-compaction'
import { createAssistantMessage, createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ContextCheckpoint } from './context-checkpoint.ts'

const BOUNDARY_TOOL = 'notify_pollux'
const BOUNDARY_ARGS = JSON.stringify({
  goal: '上下文边界',
  status: '从这里之后开始下一次总结',
})
const BOUNDARY_RESULT = '上下文边界。从这里开始留出下一次 notify_pollux 的总结范围。'

export class CastorBoundary {
  private readonly pending = new WeakSet<Agent>()

  constructor(
    private readonly ctx: Pick<Context, 'logger'>,
    private readonly checkpoint: ContextCheckpoint,
  ) {}

  install(agent: Agent): () => void {
    this.pending.add(agent)
    const stopCompaction = agent.ctx.on('session/event', (session, event) => {
      if (session !== agent.session
        || event.type !== 'compaction/end'
        || event.data.error !== undefined) return
      this.pending.add(agent)
    })
    const stopRequest = agent.ctx.on('agent/request', async (payload, next) => {
      const config = await next()
      if (payload.agent === agent) {
        this.inject(agent, payload.turn, payload.step, config.provider, config.model)
      }
      return config
    }, { prepend: true })
    return () => {
      stopRequest()
      stopCompaction()
      this.pending.delete(agent)
    }
  }

  private inject(
    agent: Agent,
    turn: number,
    step: number,
    provider: string,
    model: string,
  ): void {
    if (!this.pending.has(agent)) return
    if (provider === '' || model === '') {
      throw new Error(`Session ${agent.id}: cannot inject notify_pollux boundary without a model route`)
    }

    const callId = ToolCallId(`gemini-team-boundary-${randomUUID()}`)
    const assistant = createAssistantMessage({
      content: [{
        type: 'tool-call',
        id: callId,
        name: BOUNDARY_TOOL,
        arguments: BOUNDARY_ARGS,
      }],
      source: { provider, model },
    })
    const result = createToolResultMessage({
      callId,
      content: [{ type: 'text', text: BOUNDARY_RESULT }],
      isError: false,
    })

    agent.session.append('assistant/message', {
      turn,
      step,
      message: assistant,
      stream: [],
    }, { surfaceOp: 'append' })
    const call = agent.session.append('tool/call', {
      turn,
      step,
      callId,
      name: BOUNDARY_TOOL,
      arguments: BOUNDARY_ARGS,
    })
    agent.session.append('tool/result', {
      turn,
      step,
      message: result,
    }, {
      surfaceOp: 'append',
      sourceEventSeqs: [call.seq],
    })

    this.pending.delete(agent)
    this.checkpoint.resetAnchor(agent)
    this.ctx.logger.info(`gemini-team injected notify_pollux boundary: session=${agent.id} turn=${turn} step=${step}`)
  }
}
