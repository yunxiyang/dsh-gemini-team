import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { assembleContextFor, type Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-compaction'
import { createAssistantMessage, createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import type { ContextCheckpoint } from './context-checkpoint.ts'

const BOUNDARY_TOOL = 'notify_pollux'
function boundaryArguments(reason: '压缩成功'): string {
  return JSON.stringify({
    goal: reason,
    status: reason,
  })
}

export class CastorBoundary {
  private readonly pending = new WeakSet<Agent>()

  constructor(
    private readonly ctx: Pick<Context, 'logger'>,
    private readonly checkpoint: ContextCheckpoint,
  ) {}

  install(agent: Agent): () => void {
    const stopCompaction = agent.ctx.on('session/event', (session, event) => {
      if (session !== agent.session
        || event.type !== 'compaction/end'
        || event.data.error !== undefined) return
      this.pending.add(agent)
    })
    const stopRequest = agent.ctx.on('agent/request', async (payload, next) => {
      const config = await next()
      if (payload.agent === agent) {
        await this.inject(
          agent,
          payload.turn,
          payload.step,
          config.provider,
          config.model,
          payload.signal,
        )
      }
      return config
    }, { prepend: true })
    return () => {
      stopRequest()
      stopCompaction()
      this.pending.delete(agent)
    }
  }

  private async inject(
    agent: Agent,
    turn: number,
    step: number,
    provider: string,
    model: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (!this.pending.has(agent)) return
    if (provider === '' || model === '') {
      throw new Error(`Session ${agent.id}: cannot inject notify_pollux boundary without a model route`)
    }
    await this.commitSystemHead(agent, turn, step, signal)

    const reason = '压缩成功'
    const args = boundaryArguments(reason)
    const callId = ToolCallId(`gemini-team-boundary-${randomUUID()}`)
    const assistant = createAssistantMessage({
      content: [{
        type: 'tool-call',
        id: callId,
        name: BOUNDARY_TOOL,
        arguments: args,
      }],
      source: { provider, model },
    })
    const result = createToolResultMessage({
      callId,
      content: [{ type: 'text', text: reason }],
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
      arguments: args,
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
    this.ctx.logger.info(`gemini-team injected notify_pollux boundary: session=${agent.id} turn=${turn} step=${step} reason=${reason}`)
  }

  private async commitSystemHead(
    agent: Agent,
    turn: number,
    step: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (agent.session.surface.systemNodes.length > 0) return
    if (agent.session.surface.nodes.length > 0) {
      throw new Error(`Session ${agent.id}: cannot commit a protected system head after surface content already exists`)
    }
    const selection = agent.model.current()
    if (selection === undefined) {
      throw new Error(`Session ${agent.id}: cannot commit system prompt without a model selection`)
    }
    const assembly = await agent.ctx.systemPrompt.assemble({
      ...assembleContextFor(agent, signal),
      modelSelection: selection,
      toolStep: ToolStep.capture(agent.ctx.tools, agent),
    })
    for (const update of assembly.systemUpdates(false)) {
      agent.session.append('system/message', {
        turn,
        step,
        message: update.message,
      }, update.intent)
    }
    if (agent.session.surface.systemNodes.length === 0) {
      throw new Error(`Session ${agent.id}: system prompt did not commit a protected surface head`)
    }
  }
}
