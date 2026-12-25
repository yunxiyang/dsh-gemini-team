import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import type SessionQueryEngine from '@deepseek-ai/dsh-session-query'
import { teamRoles, type LedgerChannel, type LedgerNode, type TeamRole } from '../state/schema.ts'
import { ledgerViewOf, type LedgerView } from '../ledger-view.ts'
import type { StateStore } from '../state/store.ts'
import type { LedgerService } from '../state/ledger.ts'

export const LEDGER_STATE_ROUTE = '/api/dsh-gemini-team/state'
export const TEAM_RESET_ROUTE = '/api/dsh-gemini-team/reset'

interface ConnectionHostFace {
  fetch?: {
    register?(route: {
      path: string
      methods: readonly string[]
      requestBody: 'buffered'
      fetch: (request: Request) => Response | Promise<Response>
    }): () => void
  }
}

interface LedgerSnapshot {
  role: string
  activeTask: boolean
  waitingUser: boolean
  taskList: string
  total: number
  entries: {
    node: LedgerNode
    peer: LedgerNode
    channel: LedgerChannel
    balance: number
  }[]
  agents: Record<string, { sessionId: string; role: LedgerNode; running: boolean }>
  model: {
    castor: string
    selection: string
  } | null
  personalLedger: string | null
  ledger: LedgerView | null
}

interface ModelSelection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: unknown
}

export function modelLabel(selection: ModelSelection | undefined): string | null {
  if (selection === undefined) return null
  const effort = selection.reasoningEffort === undefined ? '' : ` · ${String(selection.reasoningEffort)}`
  return `${selection.provider}/${selection.model}${effort}`
}

export function projectedModelSelection(value: unknown): ModelSelection | undefined {
  const modelSelection = recordOf(recordOf(value)?.modelSelection)
  if (modelSelection === null) return undefined
  const selected = recordOf(modelSelection.pending)
    ?? recordOf(modelSelection.next)
    ?? recordOf(modelSelection.lastUsed)
  if (selected === null
    || typeof selected.provider !== 'string' || selected.provider === ''
    || typeof selected.model !== 'string' || selected.model === '') {
    return undefined
  }
  return {
    provider: selected.provider,
    model: selected.model,
    ...selected.reasoningEffort === undefined ? {} : { reasoningEffort: selected.reasoningEffort },
  }
}

function json(value: unknown): Response {
  return Response.json(value, { headers: { 'cache-control': 'no-store' } })
}

function error(code: string, message: string): Response {
  return json({ ok: false, error: { code, message } })
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function registerPostRoute(
  ctx: Context,
  connection: ConnectionHostFace | undefined,
  path: string,
  fetch: (request: Request) => Response | Promise<Response>,
  label: string,
): void {
  const register = connection?.fetch?.register
  if (typeof register !== 'function') return
  ctx.effect(() => register.call(connection?.fetch, {
    path,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch,
  }), label)
}

async function snapshotOf(
  ctx: Context,
  store: StateStore,
  ledger: LedgerService,
  sessionId: string,
  personalRoleArg?: TeamRole,
): Promise<LedgerSnapshot> {
  const state = await store.readStored(SessionId(sessionId))
  if (state === null) throw new Error(`Session ${sessionId}: gemini-team state is unavailable`)
  const rootId = SessionId(state.rootSessionId)
  const root = state.role === 'pollux' ? state : await store.readStored(rootId)
  if (root?.role !== 'pollux') throw new Error(`Session ${rootId}: team root is not Pollux`)
  if (state.role === 'castor' && root.castor?.childId !== sessionId) {
    throw new Error(`Session ${sessionId}: castor is not assigned to ${rootId}`)
  }
  const agents: LedgerSnapshot['agents'] = {
    pollux: {
      sessionId: root.sessionId,
      role: 'pollux',
      running: ctx.agents.get(rootId)?.status === 'running',
    },
  }
  const castorState = root.castor
  if (castorState !== undefined) {
    agents.castor = {
      sessionId: castorState.childId,
      role: 'castor',
      running: ctx.agents.get(SessionId(castorState.childId))?.status === 'running',
    }
  }
  const castor = castorState === undefined ? undefined : ctx.agents.get(SessionId(castorState.childId))
  let castorModel: string | null = null
  if (castorState !== undefined) {
    if (castor !== undefined) {
      castorModel = modelLabel(castor.model.current())
    } else {
      const query = ctx.get('sessionQuery') as SessionQueryEngine | undefined
      if (query === undefined) throw new Error('gemini-team state requires the Host session query service')
      using observation = await query.observeSession(SessionId(castorState.childId), { projectionMode: 'all' })
      castorModel = modelLabel(projectedModelSelection(observation.projections?.values))
    }
  }
  const roles: readonly { role: TeamRole; name: string; sessionId: string | null }[] = [
    { role: 'pollux', name: 'Pollux', sessionId: root.sessionId },
    { role: 'castor', name: 'Castor', sessionId: castorState?.childId ?? null },
  ]
  const personalRole = personalRoleArg ?? state.role
  const ledgerView = ledgerViewOf({
    sessionId,
    senderRole: state.role,
    rootSessionId: rootId,
    ledger: ledger.read(rootId),
    personalRole,
    roles,
  })
  return {
    role: state.role,
    activeTask: root.activeTask === true,
    waitingUser: root.waitingUser === true,
    taskList: root.taskList ?? '',
    total: ledger.total(rootId),
    entries: ledger.entries(rootId),
    agents,
    model: castorState === undefined ? null : {
      castor: castorState.childId,
      selection: castorModel ?? '',
    },
    personalLedger: ledgerView.text,
    ledger: ledgerView,
  }
}

export function watchLedgerState(
  ctx: Context,
  store: StateStore,
  ledger: LedgerService,
  forceReset: (sessionId: string) => Promise<void>,
): void {
  ctx.inject(['connection'], c => {
    registerPostRoute(c, c.get('connection') as ConnectionHostFace | undefined, LEDGER_STATE_ROUTE, async request => {
      let sessionId: unknown
      let rawPersonal: unknown
      try {
        const body = recordOf(await request.json())
        sessionId = body?.sessionId
        rawPersonal = body?.personalRole
      } catch {
        return error('dsh-gemini-team/bad-request', 'body is not JSON')
      }
      if (typeof sessionId !== 'string' || sessionId === '') {
        return error('dsh-gemini-team/bad-request', 'missing sessionId')
      }
      if (rawPersonal !== undefined && rawPersonal !== null
        && (typeof rawPersonal !== 'string' || !teamRoles.includes(rawPersonal as TeamRole))) {
        return error('dsh-gemini-team/bad-request', 'invalid personalRole')
      }
      try {
        return json({
          ok: true,
          value: await snapshotOf(ctx, store, ledger, sessionId, rawPersonal as TeamRole | undefined),
        })
      } catch (reason) {
        return error('dsh-gemini-team/state-unavailable', reason instanceof Error ? reason.message : String(reason))
      }
    }, 'dsh-gemini-team: ledger state route')
    registerPostRoute(c, c.get('connection') as ConnectionHostFace | undefined, TEAM_RESET_ROUTE, async request => {
      let sessionId: unknown
      try {
        sessionId = recordOf(await request.json())?.sessionId
      } catch {
        return error('dsh-gemini-team/bad-request', 'body is not JSON')
      }
      if (typeof sessionId !== 'string' || sessionId === '') {
        return error('dsh-gemini-team/bad-request', 'missing sessionId')
      }
      try {
        await forceReset(sessionId)
        return json({ ok: true, value: await snapshotOf(ctx, store, ledger, sessionId) })
      } catch (reason) {
        return error('dsh-gemini-team/reset-failed', reason instanceof Error ? reason.message : String(reason))
      }
    }, 'dsh-gemini-team: team reset route')
  })
}
