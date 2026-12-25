import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-loop'
import type {} from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import { CacheGuard } from './host/cache-guard.ts'
import { SilentModeStore, watchSilentMode } from './host/silent-mode.ts'
import { CastorBoundary } from './host/castor-boundary.ts'
import { ContextCheckpoint } from './host/context-checkpoint.ts'
import { watchLedgerState } from './host/ledger-state.ts'
import { replayContextProjectionDefinition } from './host/replay-context.ts'
import { watchSubagentCompact } from './host/subagent-compact.ts'
import { watchCastorModel } from './host/castor-model.ts'
import { watchRolePrompt } from './host/role-prompt.ts'
import { LedgerService } from './state/ledger.ts'
import { StateStore } from './state/store.ts'
import { TeamService, isCastorInitializationMessage } from './team.ts'
import { installRole, roleForPreset, roleInstructionFor } from './roles.ts'
import { Interactions } from './interactions.ts'
import { installTeamTools } from './tools.ts'
import { installPolluxRecallTool } from './memory-recall.ts'
import { assertPolluxToolFilter, installPolluxToolFilter, type PolluxToolFilter } from './pollux-tools.ts'
import { Supervisor } from './supervisor.ts'
import { terminalPreStepDecision } from './pollux-terminal.ts'
import { admitPreStepUserInput, filterIgnoredSettlements, hasBusinessInput, partitionWaitingInput } from './waiting-user.ts'

export const name = 'gemini-team'
export const inject = [
  'agents',
  'agentPresets',
  'agentTeams',
  'commands',
  'llm',
  'sessionPersistence',
  'sessionProjections',
  'sessionQuery',
  'sessions',
  'storageDomain',
  'subagents',
  'systemPrompt',
  'tokenMeter',
  'tools',
  'userQuestions',
  'workspaceRegistry',
]

export async function apply(ctx: Context): Promise<void> {
  const { agentPresetProjectionDefinition } = await import('@deepseek-ai/dsh-agent-preset-registry')
  const presetProjection = await ctx.sessionProjections.register(agentPresetProjectionDefinition)
  const replayProjection = await ctx.sessionProjections.register(replayContextProjectionDefinition)
  const store = await StateStore.open(ctx)
  const team = new TeamService(ctx, store)
  const ledger = new LedgerService(store)
  const replayTokens = (session: Agent['session']) => replayProjection.stateOf(session).totalTokens
  const checkpoint = new ContextCheckpoint(ctx, store, replayTokens)
  const boundary = new CastorBoundary(ctx, checkpoint)
  ctx.effect(() => checkpoint.installGuard(), 'gemini-team: context checkpoint guard')
  watchSubagentCompact(ctx, store)
  watchCastorModel(ctx, store)
  watchRolePrompt(ctx, store)
  const supervisor = new Supervisor(ctx, store, ledger, team)
  const interactions = new Interactions(
    ctx,
    store,
    team,
    ledger,
    rootId => supervisor.stopTeam(rootId),
  )
  const silentModes = new SilentModeStore()
  watchSilentMode(ctx, silentModes)
  const cacheGuard = new CacheGuard(ctx, replayTokens, sessionId => silentModes.isEnabled(sessionId))
  watchLedgerState(ctx, store, ledger, sessionId => supervisor.forceReset(SessionId(sessionId)))
  supervisor.start()

  const disposers = new Map<Agent, () => void>()
  const polluxFilters = new Map<Agent, PolluxToolFilter>()
  const selectedPresets = new WeakMap<Agent, string>()
  const observedPresets = new WeakMap<Agent, string | null>()

  function updateObservedPreset(agent: Agent): string | null {
    const value = presetProjection.stateOf(agent.session)
    observedPresets.set(agent, value)
    return value
  }

  function declaredPreset(agent: Agent, composed = ctx.agentPresets.composedPreset(agent.ctx)): string | null | undefined {
    return selectedPresets.get(agent) ?? observedPresets.get(agent) ?? updateObservedPreset(agent) ?? composed
  }

  async function alignComposition(agent: Agent): Promise<string | null> {
    const declared = declaredPreset(agent)
    const composed = ctx.agentPresets.composedPreset(agent.ctx)
    if (declared !== null && declared !== undefined && declared !== composed) {
      await ctx.agentPresets.recompose(agent.ctx, declared)
    }
    return declared ?? composed ?? null
  }

  function disposeAgentResources(agent: Agent): void {
    const dispose = disposers.get(agent)
    disposers.delete(agent)
    dispose?.()
  }

  function disposeAgentFilter(agent: Agent): void {
    const filter = polluxFilters.get(agent)
    polluxFilters.delete(agent)
    filter?.dispose()
  }

  function configure(agent: Agent): ReturnType<typeof roleForPreset> {
    const role = roleForPreset(declaredPreset(agent))
    if (role && disposers.has(agent)) {
      if (role === 'pollux') {
        const filter = polluxFilters.get(agent)
        if (filter === undefined) throw new Error(`Session ${agent.id}: Pollux tool whitelist root is not installed`)
        if (!filter.enabled) filter.enable()
        assertPolluxToolFilter(agent)
      }
      return role
    }
    disposeAgentResources(agent)
    if (role !== 'pollux') polluxFilters.get(agent)?.disable()
    if (role) {
      let removeRole: (() => void) | undefined
      let removeTools: (() => void) | undefined
      let removeRecall: (() => void) | undefined
      let removeBoundary: (() => void) | undefined
      let installedFilter: PolluxToolFilter | undefined
      try {
        removeRole = installRole(agent, role, () => roleInstructionFor(store.rolePromptOverrides(), role))
        removeTools = installTeamTools(agent, role, interactions, checkpoint)
        removeRecall = role === 'pollux' ? installPolluxRecallTool(ctx, agent, store) : undefined
        removeBoundary = role === 'castor' ? boundary.install(agent) : undefined
        if (role === 'pollux') {
          const existing = polluxFilters.get(agent)
          if (existing !== undefined && !existing.enabled) existing.enable()
          else if (existing === undefined) {
            installedFilter = installPolluxToolFilter(agent)
            polluxFilters.set(agent, installedFilter)
          }
          assertPolluxToolFilter(agent)
        }
      } catch (error) {
        removeBoundary?.()
        removeRecall?.()
        removeTools?.()
        removeRole?.()
        if (installedFilter !== undefined) {
          polluxFilters.delete(agent)
          installedFilter.dispose()
        } else if (role === 'castor') {
          polluxFilters.get(agent)?.disable()
        }
        throw error
      }
      disposers.set(agent, () => {
        removeBoundary?.()
        removeRecall?.()
        removeTools?.()
        removeRole?.()
      })
    }
    return role
  }

  function assertConfigured(agent: Agent, role: NonNullable<ReturnType<typeof roleForPreset>>): void {
    const required = role === 'pollux' ? 'reply_user' : 'team_status'
    if (!disposers.has(agent) || agent.ctx.tools.get(required, agent) === undefined) {
      throw new Error(`Session ${agent.id}: ${role} role tools are not installed in its Agent scope`)
    }
    if (role === 'pollux') assertPolluxToolFilter(agent)
  }

  ctx.on('agent/created', async ({ agent }) => {
    const role = configure(agent)
    if (role) assertConfigured(agent, role)
    if (role === 'castor') await team.bindCreatedCastor(agent)
    return undefined
  })
  ctx.on('agent/disposed', ({ agent }) => {
    disposeAgentResources(agent)
    disposeAgentFilter(agent)
  })
  ctx.on('agent/status', ({ status }) => {
    if (status === 'idle') supervisor.request()
  })
  ctx.on('workspace/session-stop', ({ sessionId }) => supervisor.stopSession(SessionId(sessionId)))
  ctx.on('agent-preset/selected', (sessionId, preset) => {
    const agent = ctx.agents.get(sessionId)
    if (!agent) return
    selectedPresets.set(agent, preset)
    observedPresets.set(agent, preset)
    configure(agent)
  })

  ctx.on('agent/pre-step', async ({ agent, messages, step }, next) => {
    if (step === 1 && team.isInitializingCastor(agent.id)) {
      const inputs = messages.filter(message => String(message.source.kind) !== 'working-directory')
      const message = inputs[0]
      const rootId = agent.session.header.parentSession
      if (inputs.length === 1 && message !== undefined && rootId !== undefined
        && isCastorInitializationMessage(message, rootId)) {
        return { kind: 'enter', messages: [] }
      }
    }
    return next()
  }, { prepend: true })

  ctx.on('agent/pre-step', async ({ agent, messages, signal, step, turn }, next) => {
    const firstTurn = ctx.agents.turnBoundaryOf(agent.session).lastTurn === 0
    await alignComposition(agent)
    const role = configure(agent)
    if (role === 'pollux') interactions.classifyPolluxTurn(agent, turn, messages)
    if (role === 'castor') checkpoint.observe(agent, turn, step)
    const modelSelection = agent.model.current()
    if (messages.length > 0) {
      ctx.logger.info(
        `gemini-team pre-step: Session ${agent.id}, declared=${String(declaredPreset(agent))}, `
        + `composed=${String(ctx.agentPresets.composedPreset(agent.ctx))}, role=${String(role)}, `
        + `installed=${String(disposers.has(agent))}, tools=${ctx.tools.getAll(agent)
          .map(tool => tool.name)
          .filter(name => name.startsWith('team_') || name.startsWith('report_') || name.startsWith('ask_') || name.startsWith('reply_')
            || name === 'notify_pollux' || name === 'correct_castor')
          .join(',')}`,
      )
    }
    if (role) assertConfigured(agent, role)
    if (role) {
      if (modelSelection === undefined) throw new Error(`Session ${agent.id}: role ${role} has no model selection`)
      const toolSetNames = ctx.tools.getAll(agent).map(tool => tool.name)
      if (!toolSetNames.includes('team_status')) {
        throw new Error(`Session ${agent.id}: role ${role} is installed but the tool set is missing team_status`)
      }
      if (role === 'pollux') assertPolluxToolFilter(agent)
    }
    const composed = ctx.agentPresets.composedPreset(agent.ctx)
    if (firstTurn && composed !== null && composed !== undefined && composed !== declaredPreset(agent)) {
      throw new Error(`Session ${agent.id}: declared preset ${String(declaredPreset(agent))} is not composed (${composed})`)
    }
    if (role === 'pollux') {
      const terminalDecision = terminalPreStepDecision(agent, turn, messages)
      if (terminalDecision !== null) {
        // The empty batch closes the completed turn before agent/turn-stopping runs.
        await interactions.recordUserReply(agent, turn)
        ctx.logger.info(`gemini-team terminal intent already recorded for turn ${turn}; deferred ${messages.length} claimed messages to next turn`)
        return terminalDecision
      }
    }
    const actorState = role === undefined ? null : store.read(agent.session)
    const rootState = actorState?.role === 'pollux'
      ? actorState
      : actorState === null ? null : store.read(SessionId(actorState.rootSessionId))
    const ignoredSettlementSenders = new Set<string>()
    if (role === 'pollux' && rootState?.role === 'pollux' && rootState.castor !== undefined) {
      ignoredSettlementSenders.add(rootState.castor.childId)
    }
    const stored = rootState?.role === 'pollux' ? rootState : null
    const waiting = role === 'pollux' && stored?.waitingUser === true
    const partition = partitionWaitingInput(messages, ignoredSettlementSenders)
    for (const message of partition.ignored) {
      if (message.source.kind !== 'subagent-settled') continue
      ctx.logger.info(
        `gemini-team ignored subagent settlement: session=${agent.id} `
        + `sender=${message.source.senderSessionId ?? 'unknown'} `
        + `stopReason=${message.source.stopReason ?? 'unknown'} summary=${message.source.summary}`,
      )
    }
    let deferred: readonly (typeof messages)[number][] = []
    if (role === 'pollux' && step === 1 && waiting) {
      if (partition.user.length === 0) {
        for (const message of [...partition.deferred, ...partition.immediate]) agent.inject(message)
        return { kind: 'reject' }
      }
      await interactions.clearWaitingUser(agent)
      for (const message of partition.deferred) agent.steer(message)
      deferred = partition.deferred
    }
    const userInputs = partition.user.filter(message =>
      message.content.some(block => block.type === 'text' && block.text.trim().length > 0))
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    const withoutDeferred = filterIgnoredSettlements(decision.messages, deferred)
    const filtered = filterIgnoredSettlements(withoutDeferred, partition.ignored)
    const requested = { ...decision, messages: partition.ignored.length > 0 && !hasBusinessInput(filtered) ? [] : filtered }
    return admitPreStepUserInput({
      role,
      userInputCount: userInputs.length,
      modelSelection,
      requested,
      guard: decision => cacheGuard.guard({
        agent,
        role,
        step,
        messages,
        selection: modelSelection!,
        decision,
        signal,
      }),
      recordAccepted: async () => {
        await team.installPollux(agent, signal)
        await team.ensureTeam(agent, signal)
        await interactions.recordUserInput(agent, userInputs.length)
      },
    })
  })

  ctx.on('agent/turn-stopping', async ({ agent, turn, signal }) => {
    const role = roleForPreset(declaredPreset(agent))
    if (role !== 'pollux') return
    await interactions.reconcileTerminal(agent, turn, signal)
    await interactions.recordUserReply(agent, turn)
  })

  ctx.effect(() => async () => {
    await supervisor.stop()
    interactions.dispose()
    await store.close()
    for (const agent of [...disposers.keys()]) disposeAgentResources(agent)
    for (const agent of [...polluxFilters.keys()]) disposeAgentFilter(agent)
  })

  for (const agent of ctx.agents.list()) configure(agent)
  supervisor.request()
  ctx.logger.info('geminiTeam storage domain opened')
}
