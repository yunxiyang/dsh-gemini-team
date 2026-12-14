import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-agent-team'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-subagent'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { PolluxSnapshot, Snapshot } from './state/schema.ts'
import { StateStore } from './state/store.ts'
import { presetId } from './roles.ts'
import type { Role } from './roles.ts'

export type { PolluxSnapshot }

export const readyMessage = 'Castor 会话初始化。当前没有分派工作；确认会话已就绪并保持空闲，等待 Pollux 后续 work。'

const legacyReadyMessage = 'Castor 会话已就绪。接收 Pollux 的工作并直接执行。'
const relayPrefix = 'Agent lead sent a message:'
const initializationBodies = new Set([readyMessage, legacyReadyMessage])

interface InitializationMessage {
  readonly content: readonly {
    readonly type: string
    readonly text?: string | undefined
  }[]
  readonly source: {
    readonly kind: string
    readonly senderSessionId?: string | undefined
  }
}

function initializationBody(message: InitializationMessage): string | undefined {
  const text = message.content
    .filter(block => block.type === 'text')
    .map(block => block.text ?? '')
    .join('')
  const body = text.startsWith(relayPrefix)
    ? text.slice(relayPrefix.length).trimStart()
    : text
  const normalized = body.trim()
  return initializationBodies.has(normalized) ? normalized : undefined
}

export function isCastorInitializationMessage(
  message: InitializationMessage,
  rootId: SessionId,
): boolean {
  if (initializationBody(message) === undefined) return false
  if (message.source.kind === 'user') return true
  return message.source.kind === 'agent-message' && message.source.senderSessionId === rootId
}

export function castorInitializationMessageIdOf(
  event: {
    readonly type: string
    readonly data: unknown
  },
  rootId: SessionId,
): string | undefined {
  if (event.type !== 'agent/inbox/spliced') return undefined
  const data = event.data as {
    readonly target?: string | undefined
    readonly inserted?: readonly (InitializationMessage & { readonly id: string })[] | undefined
  }
  if (data.target !== 'next-turn') return undefined
  return data.inserted?.find(message => isCastorInitializationMessage(message, rootId))?.id
}

export class TeamService {
  private readonly initializing = new Map<SessionId, Promise<void>>()
  private readonly starting = new Map<SessionId, { rootId: SessionId; parentId: SessionId }>()
  private readonly verified = new WeakSet<Agent>()

  constructor(private readonly ctx: Context, private readonly store: StateStore) {}

  async bindCreatedCastor(agent: Agent): Promise<void> {
    const parentId = agent.session.header.parentSession
    const start = this.starting.get(agent.id)
    if (agent.session.header.origin !== 'subagent' || parentId === undefined) {
      throw new Error(`Preset ${presetId('castor')} requires a subagent Session`)
    }
    const parent = await this.store.readStored(parentId)
    if (parent?.role !== 'pollux') throw new Error(`Session ${parentId}: Castor parent is not Pollux`)
    const rootId = SessionId(parent.rootSessionId)
    if (start !== undefined && (start.rootId !== rootId || start.parentId !== parentId)) {
      throw new Error(`Session ${agent.id}: incorrect Castor parent or root`)
    }
    if (parent.castor !== undefined && parent.castor.childId !== agent.id) {
      throw new Error(`Session ${agent.id}: Pollux is already bound to Castor ${parent.castor.childId}`)
    }
    const prior = this.store.read(agent.session)
    if (prior?.role === 'castor' && prior.rootSessionId === rootId) return
    await this.store.withTeamLock(rootId, tx => tx.update(agent.session, current => current === null
      ? { schemaVersion: 1, revision: 1, rootSessionId: rootId, sessionId: agent.id, role: 'castor' }
      : current.role === 'castor' && current.rootSessionId === rootId ? current
        : (() => { throw new Error(`Session ${agent.id}: inconsistent Castor identity`) })()))
  }

  isInitializingCastor(id: SessionId): boolean {
    return this.starting.has(id)
  }

  async read(id: SessionId): Promise<Snapshot | null> {
    const live = this.ctx.agents.get(id)
    return live ? this.store.read(live.session) : this.store.readStored(id)
  }

  rootIdOf(agent: Agent): SessionId {
    const state = this.store.read(agent.session)
    if (state) return SessionId(state.rootSessionId)
    const parentId = agent.session.header.parentSession
    return parentId ?? agent.id
  }

  async contextOf(agent: Agent): Promise<{ role: Role; rootId: SessionId; root: PolluxSnapshot }> {
    if (this.ctx.agents.get(agent.id) !== agent) throw new Error(`Session ${agent.id}: calling Agent is inactive`)
    const state = this.store.read(agent.session)
    if (!state || this.ctx.agentPresets.composedPreset(agent.ctx) !== presetId(state.role)) {
      throw new Error(`Session ${agent.id}: gemini-team role is unavailable`)
    }
    const rootId = SessionId(state.rootSessionId)
    const root = state.role === 'pollux' ? state : await this.read(rootId)
    if (root?.role !== 'pollux') throw new Error(`Session ${agent.id}: team root is not Pollux`)
    if (this.ctx.subagents.rootOf(agent).id !== rootId) {
      throw new Error(`Session ${agent.id}: subagent root is not Pollux ${rootId}`)
    }
    if (state.role === 'castor') {
      if (root.castor?.childId !== agent.id || agent.session.header.parentSession !== rootId) {
        throw new Error(`Session ${agent.id}: Castor binding could not be confirmed`)
      }
    }
    return { role: state.role, rootId, root }
  }

  ensureTeam(root: Agent, signal: AbortSignal): Promise<void> {
    if (this.verified.has(root)) return Promise.resolve()
    const running = this.initializing.get(root.id)
    if (running) return running
    const initialized = this.initialize(root, signal).then(() => {
      this.verified.add(root)
    }).finally(() => this.initializing.delete(root.id))
    this.initializing.set(root.id, initialized)
    return initialized
  }

  async installPollux(agent: Agent, signal: AbortSignal): Promise<void> {
    if (this.store.read(agent.session) !== null) return
    await this.ctx.agentTeams.setEnabled(agent, true, signal)
    await this.store.withTeamLock(agent.id, tx => tx.update(agent.session, () => ({
      schemaVersion: 1,
      revision: 1,
      rootSessionId: agent.id,
      sessionId: agent.id,
      role: 'pollux',
      activeTask: false,
      waitingUser: false,
    })))
  }

  private rootSnapshot(root: Agent): PolluxSnapshot {
    const current = this.store.read(root.session)
    if (current?.role !== 'pollux') throw new Error(`Session ${root.id}: missing Pollux state`)
    return current
  }

  private async initialize(root: Agent, signal: AbortSignal): Promise<void> {
    if (this.ctx.subagents.rootOf(root) !== root) {
      throw new Error(`Session ${root.id}: gemini-team requires the live Pollux root`)
    }
    if (this.store.read(root.session) === null) await this.installPollux(root, signal)
    const state = this.rootSnapshot(root)
    if (state.castor?.messageId !== undefined) {
      await this.verifyCastor(root, { childId: state.castor.childId, messageId: state.castor.messageId }, signal)
      return
    }
    await this.ensureCastor(root, signal)
  }

  private async ensureCastor(root: Agent, signal: AbortSignal): Promise<void> {
    const state = this.rootSnapshot(root)
    const existing = state.castor
    if (existing?.messageId !== undefined) {
      await this.verifyCastor(root, { childId: existing.childId, messageId: existing.messageId }, signal)
      return
    }
    const childId = SessionId(existing?.childId ?? `session-${randomUUID()}`)
    if (existing === undefined) await this.saveCastor(root, { childId })
    const matching = await this.findCastor(root, childId, signal)
    const persisted = await this.ctx.sessionPersistence.stat(childId, { signal })
    if (matching !== (persisted !== undefined)) {
      throw new Error(`Session ${root.id}: incomplete Castor catalog and Session for ${childId}`)
    }
    let messageId: string
    let bindingSaved = false
    if (matching) {
      using observation = await this.ctx.sessionQuery.observeSession(childId, { signal })
      const found = observation.events
        .map(event => castorInitializationMessageIdOf(event, root.id))
        .find(id => id !== undefined)
      if (found === undefined) {
        throw new Error(`Session ${childId}: missing Castor initialization input`)
      }
      messageId = found
    } else {
      this.starting.set(childId, { rootId: root.id, parentId: root.id })
      try {
        const activation = await this.ctx.subagents.startActivation({
          provider: 'spawn',
          childId,
          name: 'castor',
          label: 'castor',
          agentPreset: presetId('castor'),
          parent: root,
          agentOptions: agentOptionsOf(root),
          delivery: 'caller',
          prompt: [{ type: 'text', text: readyMessage }],
          signal,
        })
        messageId = activation.messageId
        await this.saveCastor(root, { childId, messageId })
        bindingSaved = true
        const result = await activation.result
        if (result.stopReason !== 'completed') throw new Error(`Session ${childId}: Castor initialization stopped: ${result.stopReason}`)
      } finally {
        this.starting.delete(childId)
      }
      if (!await this.ctx.sessions.flush(root.session)) throw new Error(`Session ${root.id}: Castor durability unavailable`)
    }
    const castor = { childId, messageId }
    await this.verifyCastor(root, castor, signal)
    if (!bindingSaved) await this.saveCastor(root, castor)
  }

  private async findCastor(root: Agent, childId: SessionId, signal: AbortSignal): Promise<boolean> {
    const descendants = await this.ctx.subagents.listDescendants(root.id, signal)
    const matches = descendants.filter(row => row.id === childId || (row.parentId === root.id && row.path === 'castor'))
    if (matches.length === 0) return false
    const [candidate] = matches
    if (matches.length !== 1 || candidate?.kind !== 'child' || candidate.mode !== 'continuable'
      || candidate.parentId !== root.id || candidate.id !== childId || candidate.name !== 'castor') {
      throw new Error(`Session ${root.id}: inconsistent Castor ${childId}`)
    }
    return true
  }

  private async verifyCastor(
    root: Agent,
    castor: { childId: string; messageId: string },
    signal: AbortSignal,
  ): Promise<void> {
    const childId = SessionId(castor.childId)
    if (!await this.findCastor(root, childId, signal)) throw new Error(`Session ${root.id}: missing Castor catalog entry ${childId}`)
    const stored = await this.store.readStored(childId)
    using observation = await this.ctx.sessionQuery.observeSession(childId, { signal })
    if (stored?.rootSessionId !== root.id || stored.role !== 'castor'
      || observation.header.parentSession !== root.id
      || observation.projections?.values.agentPreset !== presetId('castor')
      || !observation.events.some(event => event.type === 'agent/inbox/spliced'
        && event.data.inserted.some(message => message.id === castor.messageId))) {
      throw new Error(`Session ${childId}: could not confirm persisted Castor identity and initialization`)
    }
  }

  private async saveCastor(root: Agent, castor: { childId: SessionId; messageId?: string }): Promise<void> {
    await this.store.withTeamLock(root.id, tx => tx.update(root.session, previous => {
      if (previous?.role !== 'pollux') throw new Error(`Session ${root.id}: missing Pollux state`)
      return {
        ...previous,
        revision: previous.revision + 1,
        castor: { childId: castor.childId, ...castor.messageId === undefined ? {} : { messageId: castor.messageId } },
      }
    }))
  }
}

function agentOptionsOf(agent: Agent): AgentOptions {
  const selected = agent.model.current()
  const provider = selected?.provider ?? agent.session.requestHeader()?.config.provider ?? agent.options.provider
  const model = selected?.model ?? agent.session.requestHeader()?.config.model ?? agent.options.model
  if (provider === undefined || model === undefined) throw new Error(`Session ${agent.id}: Pollux has no model route`)
  const effort = selected?.reasoningEffort
    ?? agent.session.requestHeader()?.config.reasoningEffort
    ?? agent.options.reasoningEffort
  return {
    provider,
    model,
    ...effort === undefined ? {} : { reasoningEffort: ReasoningEffortId(effort) },
  }
}
