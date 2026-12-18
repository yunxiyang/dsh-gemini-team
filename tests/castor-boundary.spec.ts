import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createSystemMessage } from '@deepseek-ai/dsh-llm'
import { checkSessionLog, SessionId, type Session } from '@deepseek-ai/dsh-session'
import { ArraySessionData, type SessionDataService } from '@deepseek-ai/dsh-session-data'
import { Session as SessionImpl } from '@deepseek-ai/dsh-session-store'
import { CastorBoundary } from '../src/host/castor-boundary.ts'
import type { ContextCheckpoint } from '../src/host/context-checkpoint.ts'

interface RequestConfig {
  readonly provider: string
  readonly model: string
}

type RequestHandler = (
  payload: {
    readonly agent: Agent
    readonly turn: number
    readonly step: number
    readonly signal: AbortSignal
  },
  next: () => Promise<RequestConfig>,
) => Promise<RequestConfig>

type EventHandler = (session: Session, event: { readonly type: string; readonly data: unknown }) => void

function createSession(id: string): Session {
  const sessionId = SessionId(id)
  const data = new ArraySessionData(
    checkSessionLog(sessionId, undefined, undefined, undefined, 'snapshot'),
    {} as SessionDataService,
  )
  return SessionImpl.fromData(data, { mode: 'create' })
}

function fixture() {
  const session = createSession('castor-1')
  let requestHandler: RequestHandler | undefined
  let eventHandler: EventHandler | undefined
  const systemUpdates = vi.fn(() => session.surface.systemNodes.length === 0
    ? [{
        message: createSystemMessage('mock system prompt'),
        intent: { surfaceOp: 'append' as const },
      }]
    : [])
  const assemble = vi.fn(async () => ({
    systemUpdates,
  }))
  const agent = {
    id: 'castor-1',
    session,
    model: {
      current: () => ({ provider: 'mock', model: 'castor-model' }),
    },
    ctx: {
      tools: { getAll: () => [] },
      systemPrompt: { assemble },
      on(name: string, callback: unknown) {
        if (name === 'agent/request') requestHandler = callback as RequestHandler
        if (name === 'session/event') eventHandler = callback as EventHandler
        return () => undefined
      },
    },
  } as unknown as Agent
  const resetAnchor = vi.fn()
  const checkpoint = { resetAnchor } as unknown as ContextCheckpoint
  const logger = { info: vi.fn() }
  const boundary = new CastorBoundary({ logger } as never, checkpoint)
  const dispose = boundary.install(agent)

  const runRequest = async (turn: number, step: number) => {
    const handler = requestHandler
    if (handler === undefined) throw new Error('missing agent/request handler')
    return handler(
      { agent, turn, step, signal: new AbortController().signal },
      async () => ({ provider: 'mock', model: 'castor-model' }),
    )
  }

  return {
    agent,
    boundary,
    dispose,
    assemble,
    emitEvent: (event: { readonly type: string; readonly data: unknown }) => {
      const handler = eventHandler
      if (handler === undefined) throw new Error('missing session/event handler')
      handler(session, event)
    },
    logger,
    resetAnchor,
    runRequest,
    session,
    systemUpdates,
  }
}

function openStep(session: Session, turn: number, step: number): void {
  session.append('turn/start', { turn })
  session.append('step/start', { turn, step })
}

function closeStep(session: Session, turn: number, step: number): void {
  session.append('step/end', { turn, step })
  session.append('turn/end', { turn, reason: { kind: 'completed' } })
}

function boundaryEvents(session: Session) {
  return session.snapshotEvents().filter(event =>
    event.type === 'assistant/message' || event.type === 'tool/call' || event.type === 'tool/result')
}

describe('Castor notify boundary', () => {
  it('injects one fake notify_pollux call pair at Castor startup', async () => {
    const f = fixture()
    openStep(f.session, 1, 1)

    await f.runRequest(1, 1)

    const surface = f.session.snapshotEvents().filter(event => event.surfaceOp !== undefined)
    expect(surface.map(event => event.type)).toEqual([
      'system/message',
      'assistant/message',
      'tool/result',
    ])
    const events = boundaryEvents(f.session)
    expect(events.map(event => event.type)).toEqual(['assistant/message', 'tool/call', 'tool/result'])
    const assistant = events[0]
    if (assistant?.type !== 'assistant/message') throw new Error('missing boundary assistant message')
    expect(assistant.data.message.content).toContainEqual(expect.objectContaining({
      type: 'tool-call',
      name: 'notify_pollux',
    }))
    expect(f.session.deriveMessages().map(message => message.role)).toEqual(['system', 'assistant', 'tool'])
    expect(f.resetAnchor).toHaveBeenCalledWith(f.agent)
    expect(f.logger.info).toHaveBeenCalledWith(expect.stringContaining('injected notify_pollux boundary'))
    expect(f.assemble).toHaveBeenCalledTimes(1)
    expect(f.systemUpdates).toHaveBeenCalledWith(false)

    await f.runRequest(1, 1)
    expect(boundaryEvents(f.session)).toHaveLength(3)
  })

  it('injects a new boundary after a successful compaction and not after a failed one', async () => {
    const f = fixture()
    openStep(f.session, 1, 1)
    await f.runRequest(1, 1)
    closeStep(f.session, 1, 1)

    f.emitEvent({
      type: 'compaction/end',
      data: { compactionId: 'failed', turn: null, error: 'boom' },
    })
    openStep(f.session, 2, 1)
    await f.runRequest(2, 1)
    expect(boundaryEvents(f.session)).toHaveLength(3)
    closeStep(f.session, 2, 1)

    f.emitEvent({
      type: 'compaction/end',
      data: { compactionId: 'ok', turn: null },
    })
    openStep(f.session, 3, 1)
    await f.runRequest(3, 1)
    expect(boundaryEvents(f.session)).toHaveLength(6)
    expect(f.resetAnchor).toHaveBeenCalledTimes(2)
    expect(f.assemble).toHaveBeenCalledTimes(1)
  })
})
