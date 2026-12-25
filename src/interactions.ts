import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { BlockAssembler, LlmError, createUserMessage, type FinishReason } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-subagent'
import type { ToolExecution, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { SessionId, type SessionId as SessionIdType } from '@deepseek-ai/dsh-session'
import {
  appendUserDisplay,
  actionContent,
  lastAssistantVisibleText,
  parseRecoveryDecision,
  recordTerminalIntent,
  recoveryMessage,
  terminalRecoveryRequest,
  terminalIntentFor,
  terminalOptions,
  visibleDisplay,
  type PolluxRecoveryDecision,
  type PolluxTerminalKind,
  type TerminalAvailability,
} from './pollux-terminal.ts'
import type { LedgerChannel, LedgerNode } from './state/schema.ts'
import { renderPersonalLedger, ledgerViewOf } from './ledger-view.ts'
import type { LedgerService } from './state/ledger.ts'
import type { StateStore } from './state/store.ts'
import type { TeamService } from './team.ts'
import { activeTaskCount, activeTaskRule } from './task-list.ts'
import { polluxTurnSource } from './waiting-user.ts'

type Team = Awaited<ReturnType<TeamService['contextOf']>>
type Handoff = 'work' | 'ask' | 'reply'

interface CastorNotification {
  readonly goal: string
  readonly status: string
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'gemini-team-notify': {
      readonly kind: 'gemini-team-notify'
      readonly form: 'relay'
      readonly senderSessionId: SessionIdType
      readonly notifications: readonly CastorNotification[]
    }
  }
}

export type PolluxToolAction =
  | { readonly kind: 'reply_user'; readonly content: string }
  | { readonly kind: 'waiting_user'; readonly question: string }
  | { readonly kind: 'wait_team' }
  | { readonly kind: 'start_work'; readonly content: string }
  | { readonly kind: 'ask_castor'; readonly content: string }
  | { readonly kind: 'reply_castor'; readonly content: string }
  | { readonly kind: 'team_finish' }
  | { readonly kind: 'team_stop'; readonly reason: string }

export class TeamError extends Error {
  constructor(message: string, readonly code: string) {
    super(message)
    this.name = 'TeamError'
  }
}

function requireContent(content: string, kind: PolluxTerminalKind): string {
  const value = content.trim()
  if (value === '') throw new TeamError(`终止动作 ${kind} 缺少内容。`, 'GEMINI_TERMINAL_RESPONSE')
  return value
}

export class Interactions {
  private readonly waiting = new Set<SessionIdType>()
  private readonly polluxTurns = new WeakMap<Agent, { readonly turn: number; readonly source: 'notification' | 'user' | 'other' }>()
  private readonly terminalDisplayPending = new Map<ToolExecution, {
    readonly agent: Agent
    readonly turn: number
    readonly text: string
  }>()
  private disposed = false

  constructor(
    private readonly ctx: Context,
    private readonly store: StateStore,
    private readonly teams: TeamService,
    private readonly ledger: LedgerService,
    private readonly stopTeam: (rootId: SessionIdType) => Promise<void>,
  ) {
    ctx.on('tools/result', (exec, result) => {
      const pending = this.terminalDisplayPending.get(exec)
      if (pending === undefined) return
      this.terminalDisplayPending.delete(exec)
      if (result.isError || exec.agent !== pending.agent) return
      appendUserDisplay(pending.agent, pending.turn, pending.text)
    })
  }

  async handoff(exec: ToolRunContext, input: { kind: Handoff; content: string }) {
    if (!exec.agent) throw new TeamError('Tool call has no Agent', 'GEMINI_BAD_CALL')
    const team = await this.teams.contextOf(exec.agent)
    if (team.role === 'pollux') {
      if (this.waiting.has(team.rootId) || team.root.waitingUser === true) {
        throw new TeamError('当前正在等待用户回答。收到真实用户回复后再继续团队交互。', 'GEMINI_WAITING_USER')
      }
      if (!['work', 'ask', 'reply'].includes(input.kind)) {
        throw new TeamError(`Pollux cannot send ${input.kind}`, 'GEMINI_ROLE_MISMATCH')
      }
      return this.polluxHandoff(team, exec.agent, input.kind as Handoff, input.content, exec.signal)
    }
    if (!['ask', 'reply'].includes(input.kind)) {
      throw new TeamError(`Castor cannot send ${input.kind}`, 'GEMINI_ROLE_MISMATCH')
    }
    this.assertActive(team)
    const channel = this.handoffChannel(team.rootId, 'castor', 'pollux', 'castor', input.kind)
    await this.ledger.preflight(
      team.rootId, 'castor', 'pollux', channel,
      input.kind === 'ask' ? { body: input.content } : undefined,
    )
    await this.sendText(exec.agent, SessionId(team.rootId), `Team ${input.kind}\n\n${input.content}`, exec.signal)
    try {
      await this.ledger.record(
        team.rootId,
        'castor',
        'pollux',
        channel,
        input.kind === 'ask' ? { body: input.content } : undefined,
      )
    } catch (error: unknown) {
      throw this.deliveryBookkeepingError(input.kind, error)
    }
    return { accepted: true as const }
  }

  async notifyPollux(
    exec: ToolRunContext,
    input: { goal: string; status: string },
  ): Promise<void> {
    const team = await this.castorTeam(exec)
    const goal = input.goal.trim()
    const status = input.status.trim()
    if (goal === '' || status === '') {
      throw new TeamError('notify_pollux 需要非空的 goal 和 status。', 'GEMINI_BAD_CALL')
    }
    const target = SessionId(team.rootId)
    const targetAgent = this.ctx.agents.get(target)
    if (targetAgent === undefined) {
      throw new TeamError(`Session ${target}: Pollux is unavailable`, 'GEMINI_AGENT_UNAVAILABLE')
    }
    exec.signal.throwIfAborted()
    this.enqueueNotification(
      targetAgent,
      exec.agent!,
      { goal, status },
      this.polluxTurns.get(targetAgent)?.source === 'notification',
      team.root.waitingUser === true,
    )
  }

  async correctCastor(exec: ToolRunContext, input: { content: string }): Promise<void> {
    const team = await this.polluxTeam(exec)
    const content = input.content
    if (content.trim() === '') throw new TeamError('correct_castor 需要非空的 content。', 'GEMINI_BAD_CALL')
    const castor = team.root.castor
    if (castor === undefined) throw new TeamError('Castor 尚未就绪。', 'GEMINI_STATE_MISSING')
    this.assertActive(team)
    if (this.ledger.balance(team.rootId, 'pollux', 'castor', 'work') === 0) {
      throw new TeamError('当前没有开放的 work，无法向 Castor 发送要求或纠正。', 'GEMINI_LEDGER_NO_DEBT')
    }
    exec.signal.throwIfAborted()
    await (this.ledger.preflightCorrect?.(team.rootId, 'work', 'pollux', 'castor', { by: 'pollux', content }) ?? Promise.resolve())
    await this.ctx.subagents.sendMessage(
      exec.agent!,
      SessionId(castor.childId),
      [{ type: 'text', text: `Pollux instruction\n\n${content}` }],
      { signal: exec.signal },
    )
    try {
      await this.ledger.correct(team.rootId, 'work', 'pollux', 'castor', { by: 'pollux', content })
    } catch (error: unknown) {
      throw this.deliveryBookkeepingError('correct', error)
    }
  }

  async reportPolluxResult(exec: ToolRunContext, input: { content: string }): Promise<void> {
    const team = await this.castorTeam(exec)
    this.assertActive(team)
    this.assertOpenPolluxWork(team)
    await this.ledger.preflight(team.rootId, 'castor', 'pollux', 'work')
    await this.sendText(exec.agent!, SessionId(team.rootId), `Castor report-close (result)\n\n${input.content}`, exec.signal)
    try {
      await this.ledger.record(team.rootId, 'castor', 'pollux', 'work')
    } catch (error: unknown) {
      throw this.deliveryBookkeepingError('report', error)
    }
  }

  async reportPolluxFailure(exec: ToolRunContext, input: { content: string }): Promise<void> {
    const team = await this.castorTeam(exec)
    this.assertActive(team)
    this.assertOpenPolluxWork(team)
    await this.ledger.preflight(team.rootId, 'castor', 'pollux', 'work')
    await this.sendText(exec.agent!, SessionId(team.rootId), `Castor report-close (failure)\n\n${input.content}`, exec.signal)
    try {
      await this.ledger.record(team.rootId, 'castor', 'pollux', 'work')
    } catch (error: unknown) {
      throw this.deliveryBookkeepingError('report', error)
    }
  }

  async polluxTool(
    exec: ToolRunContext,
    action: PolluxToolAction,
    display?: string | undefined,
  ): Promise<{ accepted: true; display: string }> {
    if (!exec.agent) throw new TeamError('Tool call has no Agent', 'GEMINI_BAD_CALL')
    const team = await this.teams.contextOf(exec.agent)
    if (team.role !== 'pollux') throw new TeamError(`Operation unavailable to ${team.role}`, 'GEMINI_ROLE_MISMATCH')
    const turn = this.ctx.agents.turnBoundaryOf(exec.agent.session).lastTurn
    if (turn <= 0) throw new TeamError(`Session ${exec.agent.id}: terminal tool ran outside a turn`, 'GEMINI_TERMINAL_TURN')
    if (terminalIntentFor(exec.agent, turn)) {
      throw new TeamError(`Session ${exec.agent.id}: turn ${turn} already has a terminal intent`, 'GEMINI_TERMINAL_DUPLICATE')
    }
    await this.applyPolluxAction(exec.agent, team, action, exec.signal)
    const text = display?.trim() || ''
    recordTerminalIntent(exec.agent, turn, action.kind, text || undefined)
    if (text !== '') this.terminalDisplayPending.set(exec, { agent: exec.agent, turn, text })
    exec.concludeTurn()
    return { accepted: true, display: text }
  }

  async reconcileTerminal(agent: Agent, turn: number, signal: AbortSignal): Promise<void> {
    if (turn <= 0) throw new TeamError(`Session ${agent.id}: terminal check ran outside a turn`, 'GEMINI_TERMINAL_TURN')
    if (terminalIntentFor(agent, turn)) return
    const team = await this.teams.contextOf(agent)
    if (team.role !== 'pollux') throw new Error(`Session ${agent.id}: terminal recovery requires Pollux`)
    const options = terminalOptions(this.terminalAvailability(team))
    const existingDisplay = lastAssistantVisibleText(agent, turn)
    const assistantText = await this.requestTerminalDecision(agent, turn, existingDisplay, options, signal)
    const decision = parseRecoveryDecision(assistantText, options.map(option => option.kind), existingDisplay)
    if (decision.kind === 'unknown') {
      throw new TeamError(`Pollux 终止意图无法确定：${decision.reason ?? '未提供原因'}`, 'GEMINI_TERMINAL_UNKNOWN')
    }
    const action = this.recoveryAction(decision, existingDisplay)
    await this.applyPolluxAction(agent, team, action, signal)
    recordTerminalIntent(agent, turn, decision.kind, visibleDisplay(decision, existingDisplay) || undefined)
    appendUserDisplay(agent, turn, visibleDisplay(decision, existingDisplay))
  }

  async status(exec: ToolRunContext) {
    if (!exec.agent) throw new TeamError('Tool call has no Agent', 'GEMINI_BAD_CALL')
    const team = await this.teams.contextOf(exec.agent)
    this.ledger.assertValid(team.rootId)
    const ledger = this.ledger.read(team.rootId)
    return {
      role: team.role,
      activeTask: team.root.activeTask === true,
      waitingUser: team.root.waitingUser === true,
      total: this.ledger.total(team.rootId),
      entries: this.ledger.entries(team.rootId),
      personalLedger: renderPersonalLedger({ role: team.role, ledger }),
    }
  }

  async readTaskList(exec: ToolRunContext): Promise<{ content: string }> {
    const team = await this.polluxTeam(exec)
    return { content: team.root.taskList ?? '' }
  }

  async updateTaskList(exec: ToolRunContext, input: { content: string }): Promise<{ content: string }> {
    const team = await this.polluxTeam(exec)
    const content = input.content.trim()
    const active = activeTaskCount(content)
    if (active > 1) {
      throw new TeamError(
        `任务清单包含 ${String(active)} 个 active: true。请只保留一个当前推进中的任务。`,
        'GEMINI_TASK_LIST_MULTIPLE_ACTIVE',
      )
    }
    await this.store.withTeamLock(team.rootId, tx => tx.update(team.rootId, current => {
      if (current?.role !== 'pollux') throw new TeamError(`Missing Pollux state ${team.rootId}`, 'GEMINI_STATE_MISSING')
      return { ...current, revision: current.revision + 1, taskList: content }
    }))
    return { content }
  }

  async clearWaitingUser(agent: Agent): Promise<void> {
    const state = this.store.read(agent.session)
    if (state?.role !== 'pollux' || state.waitingUser !== true) return
    this.waiting.delete(SessionId(state.rootSessionId))
    await this.setWaitingUser(SessionId(state.rootSessionId), false)
  }

  async recordUserInput(agent: Agent, count: number): Promise<void> {
    if (count <= 0) return
    const state = this.store.read(agent.session)
    if (state?.role !== 'pollux') throw new TeamError(`Session ${agent.id}: user input belongs to Pollux`, 'GEMINI_ROLE_MISMATCH')
    for (let index = 0; index < count; index += 1) {
      await this.ledger.record(SessionId(state.rootSessionId), 'user', 'pollux', 'user')
    }
    const turn = this.ctx.agents.turnBoundaryOf(agent.session).lastTurn
    if (turn > 0) this.polluxTurns.set(agent, { turn, source: 'user' })
  }

  classifyPolluxTurn(agent: Agent, turn: number, messages: Parameters<typeof polluxTurnSource>[0]): void {
    const source = polluxTurnSource(messages)
    const current = this.polluxTurns.get(agent)
    // Later input must not hide user input or downgrade a notification-origin turn.
    if (current?.turn === turn && current.source === 'user') return
    if (current?.turn === turn && source === 'other') return
    this.polluxTurns.set(agent, { turn, source })
  }

  async recordUserReply(agent: Agent, turn: number): Promise<void> {
    const state = this.store.read(agent.session)
    if (state?.role !== 'pollux') throw new TeamError(`Session ${agent.id}: user reply belongs to Pollux`, 'GEMINI_ROLE_MISMATCH')
    const rootId = SessionId(state.rootSessionId)
    if (!this.ledger.hasCredit(rootId, 'pollux', 'user', 'user')) return
    if (terminalIntentFor(agent, turn)) {
      await this.ledger.record(rootId, 'pollux', 'user', 'user')
      return
    }
    const reply = agent.session.snapshotEvents().filter(event => event.type === 'assistant/message'
      && event.data.turn === turn
      && event.data.message.content.some(block => block.type === 'text' && block.text.trim().length > 0)
      && !event.data.message.content.some(block => block.type === 'tool-call')).at(-1)
    if (!reply) return
    await this.ledger.record(rootId, 'pollux', 'user', 'user')
  }

  dispose(): void {
    this.disposed = true
    this.waiting.clear()
    this.terminalDisplayPending.clear()
  }

  private async polluxTeam(exec: ToolRunContext): Promise<Team & { role: 'pollux' }> {
    if (!exec.agent) throw new TeamError('Tool call has no Agent', 'GEMINI_BAD_CALL')
    const team = await this.teams.contextOf(exec.agent)
    if (team.role !== 'pollux') throw new TeamError(`Operation unavailable to ${team.role}`, 'GEMINI_ROLE_MISMATCH')
    return team as Team & { role: 'pollux' }
  }

  private async castorTeam(exec: ToolRunContext): Promise<Team & { role: 'castor' }> {
    if (!exec.agent) throw new TeamError('Tool call has no Agent', 'GEMINI_BAD_CALL')
    const team = await this.teams.contextOf(exec.agent)
    if (team.role !== 'castor') throw new TeamError(`Operation unavailable to ${team.role}`, 'GEMINI_ROLE_MISMATCH')
    return team as Team & { role: 'castor' }
  }

  private async setActiveTask(rootId: SessionIdType, active: boolean): Promise<void> {
    await this.store.withTeamLock(rootId, tx => tx.update(rootId, current => {
      if (current?.role !== 'pollux') throw new TeamError(`Missing Pollux state ${rootId}`, 'GEMINI_STATE_MISSING')
      return {
        ...current,
        revision: current.revision + 1,
        activeTask: active,
        waitingUser: active ? current.waitingUser : false,
      }
    }))
  }

  private async setWaitingUser(rootId: SessionIdType, waiting: boolean): Promise<void> {
    await this.store.withTeamLock(rootId, tx => tx.update(rootId, current => {
      if (current?.role !== 'pollux') throw new TeamError(`Missing Pollux state ${rootId}`, 'GEMINI_STATE_MISSING')
      return { ...current, revision: current.revision + 1, waitingUser: waiting }
    }))
  }

  private async setWaitingRoot(rootId: SessionIdType): Promise<void> {
    this.waiting.add(rootId)
    try {
      await this.setWaitingUser(rootId, true)
    } catch (error: unknown) {
      this.waiting.delete(rootId)
      throw error
    }
  }

  private assertActive(team: Team): void {
    if (team.root.activeTask !== true) {
      throw new TeamError('当前没有进行中的团队工作，无法执行此操作。需要开始一项工作时，请调用 start_work。', 'GEMINI_WORK_NOT_FOUND')
    }
  }

  private assertOpenPolluxWork(team: Team): void {
    if (!this.ledger.hasCredit(team.rootId, 'castor', 'pollux', 'work')) {
      throw new TeamError('当前没有开放的 work 可以交付。', 'GEMINI_LEDGER_NO_DEBT')
    }
  }

  private terminalAvailability(team: Team): TerminalAvailability {
    const entries = this.ledger.entries(team.rootId)
    const teamEntries = entries.filter(entry => entry.channel !== 'user')
    return {
      teamReady: team.root.castor?.messageId !== undefined,
      activeTask: team.root.activeTask === true,
      taskListActive: activeTaskCount(team.root.taskList ?? ''),
      openWork: this.ledger.balance(team.rootId, 'pollux', 'castor', 'work') !== 0,
      openQuestion: this.ledger.hasCredit(team.rootId, 'pollux', 'castor', 'question'),
      openTeamInteraction: teamEntries.some(entry => entry.balance !== 0),
      teamSettled: teamEntries.every(entry => entry.balance === 0),
    }
  }

  private async requestTerminalDecision(
    agent: Agent,
    turn: number,
    existingDisplay: string,
    options: ReturnType<typeof terminalOptions>,
    signal: AbortSignal,
  ): Promise<string> {
    const assembler = new BlockAssembler()
    const request = terminalRecoveryRequest({
      header: agent.session.requestHeader(),
      messages: agent.session.deriveMessages(),
      toolHistory: agent.session.toolHistory(),
      recovery: recoveryMessage({ turn, existingDisplay, options }),
      sessionId: agent.id,
      signal,
    })
    for await (const chunk of this.ctx.llm.stream(request)) {
      signal.throwIfAborted()
      assembler.push(chunk)
    }
    signal.throwIfAborted()
    this.assertFinish(assembler.finish)
    const raw = assembler.blocks()
      .filter(block => block.type === 'text')
      .map(block => block.text)
      .join('')
    if (raw.trim() === '') throw new TeamError('终止意图恢复没有返回文本。', 'GEMINI_TERMINAL_RESPONSE')
    return raw
  }

  private assertFinish(finish: FinishReason): void {
    if (finish.kind === 'error' || finish.kind === 'aborted') {
      throw LlmError.fromFailure(finish.failure)
    }
    if (finish.kind === 'max-tokens') throw new TeamError('终止意图恢复输出达到 token 上限。', 'GEMINI_TERMINAL_RESPONSE')
  }

  private recoveryAction(decision: PolluxRecoveryDecision, existingDisplay: string): PolluxToolAction {
    const content = actionContent(decision, existingDisplay)
    switch (decision.kind) {
      case 'reply_user': return { kind: decision.kind, content: content || visibleDisplay(decision, existingDisplay) }
      case 'waiting_user': return { kind: decision.kind, question: requireContent(content, decision.kind) }
      case 'wait_team': return { kind: decision.kind }
      case 'start_work': return { kind: decision.kind, content: requireContent(content, decision.kind) }
      case 'ask_castor': return { kind: decision.kind, content: requireContent(content, decision.kind) }
      case 'reply_castor': return { kind: decision.kind, content: requireContent(content, decision.kind) }
      case 'team_finish': return { kind: decision.kind }
      case 'team_stop': return { kind: decision.kind, reason: requireContent(content, decision.kind) }
      case 'unknown': throw new TeamError('unknown terminal recovery action reached execution', 'GEMINI_TERMINAL_UNKNOWN')
    }
  }

  private async applyPolluxAction(
    agent: Agent,
    team: Team,
    action: PolluxToolAction,
    signal: AbortSignal,
  ): Promise<void> {
    if (team.root.waitingUser === true && action.kind !== 'waiting_user' && action.kind !== 'reply_user') {
      throw new TeamError('当前正在等待用户回答。收到真实用户回复后再继续团队交互。', 'GEMINI_WAITING_USER')
    }
    const castorQuestion = this.ledger.hasCredit(team.rootId, 'pollux', 'castor', 'question')
    if (castorQuestion
      && action.kind !== 'reply_castor'
      && action.kind !== 'reply_user'
      && action.kind !== 'waiting_user'
      && action.kind !== 'team_stop') {
      throw new TeamError('Castor 当前有等待回答的问题。先用 reply_castor 回答它，或等待用户输入。', 'GEMINI_QUESTION_OPEN')
    }
    switch (action.kind) {
      case 'reply_user':
        return
      case 'waiting_user':
        if (team.root.waitingUser !== true) await this.setWaitingRoot(team.rootId)
        return
      case 'wait_team':
        this.assertActive(team)
        if (!this.ledger.entries(team.rootId).some(entry => entry.channel !== 'user' && entry.balance !== 0)) {
          throw new TeamError('wait_team 被拒绝：当前没有等待中的团队交互。', 'GEMINI_LEDGER_NO_DEBT')
        }
        return
      case 'start_work':
      case 'ask_castor':
      case 'reply_castor': {
        const kind = action.kind === 'start_work'
          ? 'work'
          : action.kind === 'ask_castor' ? 'ask' : 'reply'
        await this.polluxHandoff(team, agent, kind, action.content, signal)
        return
      }
      case 'team_finish':
        await this.finishPollux(team)
        return
      case 'team_stop':
        await this.stopPollux(team, action.reason)
        return
    }
  }

  private async polluxHandoff(
    team: Team,
    agent: Agent,
    kind: Handoff,
    content: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (content.trim() === '') throw new TeamError(`${kind} 需要正文内容。`, 'GEMINI_BAD_CALL')
    if (kind === 'work') this.assertActiveTaskList(team)
    const castor = team.root.castor
    if (castor === undefined) throw new TeamError('Castor 尚未就绪。', 'GEMINI_STATE_MISSING')
    const target = SessionId(castor.childId)
    if (kind === 'work') {
      if (this.ledger.balance(team.rootId, 'pollux', 'castor', 'work') !== 0) {
        throw new TeamError(
          '当前已有进行中的 work。追加要求或纠正方向请使用 correct_castor；发起新的 work 前需等待当前 work 收口。',
          'GEMINI_LEDGER_OPEN',
        )
      }
    } else {
      this.assertActive(team)
    }
    const channel = this.handoffChannel(team.rootId, 'pollux', 'castor', 'pollux', kind)
    await this.ledger.preflight(team.rootId, 'pollux', 'castor', channel, kind === 'reply' ? undefined : { body: content })
    await this.sendText(agent, target, `Team ${kind}\n\n${content}`, signal)
    try {
      await this.ledger.record(
        team.rootId,
        'pollux',
        'castor',
        channel,
        kind === 'reply' ? undefined : { body: content },
      )
    } catch (error: unknown) {
      throw this.deliveryBookkeepingError(kind, error)
    }
    if (kind === 'work') await this.setActiveTask(team.rootId, true)
  }

  private assertActiveTaskList(team: Team): void {
    const content = team.root.taskList ?? ''
    const rule = activeTaskRule(content)
    if (rule === 'missing') {
      throw new TeamError(
        '任务清单中没有 active: true。请先调用 update_task_list。',
        'GEMINI_TASK_LIST_ACTIVE_REQUIRED',
      )
    }
    if (rule === 'multiple') {
      throw new TeamError(
        `任务清单包含 ${String(activeTaskCount(content))} 个 active: true。请只保留一个。`,
        'GEMINI_TASK_LIST_MULTIPLE_ACTIVE',
      )
    }
  }

  private async finishPollux(team: Team): Promise<void> {
    if (this.waiting.has(team.rootId) || team.root.waitingUser === true) {
      throw new TeamError('当前正在等待用户回答，不能结束团队工作。', 'GEMINI_WAITING_USER')
    }
    if (team.root.activeTask !== true) throw new TeamError('当前没有可结束的团队工作。', 'GEMINI_WORK_NOT_FOUND')
    this.ledger.assertTeamSettled(team.rootId)
    await this.setActiveTask(team.rootId, false)
  }

  private async stopPollux(team: Team, _reason: string): Promise<void> {
    if (this.waiting.has(team.rootId) || team.root.waitingUser === true) {
      throw new TeamError('当前正在等待用户回答，不能停止团队工作。', 'GEMINI_WAITING_USER')
    }
    if (team.root.activeTask !== true) throw new TeamError('当前没有可停止的团队工作。', 'GEMINI_WORK_NOT_FOUND')
    await this.setActiveTask(team.rootId, false)
    await this.stopTeam(team.rootId)
    await this.ledger.settleTeam(team.rootId)
  }

  /** Delivery already happened when the post-send bookkeeping fails; state stays explicitly uncertain. */
  private deliveryBookkeepingError(kind: Handoff | 'report' | 'correct', cause: unknown): TeamError {
    const detail = cause instanceof Error ? cause.message : String(cause)
    return new TeamError(
      `消息已投递，但账本记录失败（${kind}）：${detail}。投递与账本现在可能不一致；不要自动重试发送，请先核对账本和对话后再按显式恢复流程处理。`,
      'GEMINI_DELIVERY_UNACCOUNTED',
    )
  }

  private async sendText(agent: Agent, target: SessionIdType, text: string, signal: AbortSignal): Promise<void> {
    if (this.disposed) throw new TeamError('Team interactions stopped', 'GEMINI_STOPPED')
    const targetState = this.store.read(target)
    if (targetState?.role === 'pollux' && targetState.waitingUser === true) {
      const targetAgent = this.ctx.agents.get(target)
      if (targetAgent === undefined) {
        throw new TeamError(`Session ${target}: Pollux is unavailable while waiting for the user`, 'GEMINI_AGENT_UNAVAILABLE')
      }
      targetAgent.send(this.relayMessage(agent, text), 'next-step', false)
      return
    }
    await this.ctx.subagents.sendMessage(agent, target, [{ type: 'text', text }], { signal })
  }

  private enqueueNotification(
    target: Agent,
    sender: Agent,
    notification: CastorNotification,
    activeNotificationTurn: boolean,
    waitingUser: boolean,
  ): void {
    const steer = activeNotificationTurn || waitingUser
    const pending = steer ? target.inbox.nextStep : target.inbox.nextTurn
    const tail = pending.at(-1)
    const pendingBatch = tail !== undefined
      && tail.source.kind === 'gemini-team-notify'
      && tail.source.senderSessionId === sender.id
      ? {
          id: tail.id,
          notifications: tail.source.notifications,
        }
      : undefined
    if (pendingBatch !== undefined) {
      const combined = this.notificationMessage(sender, [
        ...pendingBatch.notifications,
        notification,
      ])
      if (target.inbox.replace(pendingBatch.id, combined)) return
    }
    const message = this.notificationMessage(sender, [notification])
    if (steer) {
      target.steer(message)
      return
    }
    target.followup(message)
  }

  private notificationMessage(sender: Agent, notifications: readonly CastorNotification[]) {
    const body = [
      `Castor Agent → Pollux · notify_pollux 阶段通知（${notifications.length} 条）`,
      '来源：Castor Agent',
      '',
      ...notifications.flatMap((notification, index) => [
        `[${index + 1}/${notifications.length}]`,
        `目标：${notification.goal}`,
        `实现情况：${notification.status}`,
        ...index + 1 === notifications.length ? [] : [''],
      ]),
    ].join('\n')
    return createUserMessage({
      content: [{ type: 'text', text: body }],
      source: {
        kind: 'gemini-team-notify',
        form: 'relay',
        senderSessionId: sender.id,
        notifications: notifications.map(notification => ({
          goal: notification.goal,
          status: notification.status,
        })),
      },
    })
  }

  private relayMessage(agent: Agent, text: string) {
    const senderRole = this.store.read(agent.session)?.role ?? agent.id
    return createUserMessage({
      content: [
        { type: 'text', text: `Agent ${senderRole} sent a message: ` },
        { type: 'text', text },
      ],
      source: {
        kind: 'agent-message',
        form: 'relay',
        senderSessionId: agent.id,
      },
    })
  }

  private handoffChannel(
    rootId: SessionIdType,
    from: LedgerNode,
    to: LedgerNode,
    role: 'pollux' | 'castor',
    kind: Handoff,
  ): LedgerChannel {
    if (kind === 'ask') return 'question'
    if (kind === 'work') {
      if (role !== 'pollux') throw new TeamError(`${role} cannot account ${kind}`, 'GEMINI_ROLE_MISMATCH')
      return 'work'
    }
    if (kind === 'reply') {
      if (this.ledger.balance(rootId, from, to, 'question') <= 0) {
        throw new TeamError('当前没有需要回复的问题。', 'GEMINI_LEDGER_NO_DEBT')
      }
      return 'question'
    }
    throw new TeamError(`${role} cannot account ${kind}`, 'GEMINI_ROLE_MISMATCH')
  }
}
