import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-loop'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { LedgerError, LedgerService } from './state/ledger.ts'
import type { PolluxSnapshot, TeamService } from './team.ts'
import type { LedgerChannel, LedgerEntry, LedgerNode } from './state/schema.ts'
import type { StateStore } from './state/store.ts'
import { polluxWakeAllowed } from './waiting-user.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'gemini-team-supervisor': {
      kind: 'gemini-team-supervisor'
      form: 'notice'
      summary: string
      rootSessionId: SessionId
    }
  }
}

type WakeRole = Exclude<LedgerNode, 'user'>
const wakeRoles: readonly WakeRole[] = ['pollux', 'castor']
const wakeChannels: readonly LedgerChannel[] = ['work', 'question']
const noticeOrigin = '这是插件注入的提醒，不是用户的输入。'
const maxConsecutiveReminders = 20

interface ReminderState {
  revision: number
  counts: Map<WakeRole, number>
  exhausted: Set<WakeRole>
}

export class Supervisor {
  private queued = false
  private running = false
  private disposed = false
  private timer: ReturnType<typeof setInterval> | undefined
  private readonly abort = new AbortController()
  private readonly resumed = new Map<SessionId, AgentHandle>()
  private readonly resuming = new Map<SessionId, Promise<Agent>>()
  private readonly reminders = new Map<SessionId, ReminderState>()

  constructor(
    private readonly ctx: Context,
    private readonly store: StateStore,
    private readonly ledger: LedgerService,
    private readonly teams: TeamService,
  ) {}

  start(intervalMs = 1000): void {
    if (this.timer) return
    this.timer = setInterval(() => this.request(), intervalMs)
    this.timer.unref()
  }

  async stop(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.queued = false
    this.abort.abort()
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    const handles = [...this.resumed.values()]
    this.resumed.clear()
    const results = await Promise.allSettled(handles.map(handle => handle.dispose()))
    const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length > 0) throw new AggregateError(failures, 'gemini-team supervisor failed to dispose resumed roots')
  }

  async stopSession(sessionId: SessionId): Promise<void> {
    const state = this.store.read(sessionId)
    const rootId = state ? SessionId(state.rootSessionId) : sessionId
    await this.markStopped(rootId)
    await this.stopTeam(rootId, true)
  }

  async forceReset(sessionId: SessionId): Promise<void> {
    const state = this.store.read(sessionId)
    if (!state) throw new Error(`Session ${sessionId}: gemini-team state is unavailable`)
    const rootId = SessionId(state.rootSessionId)
    const root = this.store.read(rootId)
    if (root?.role !== 'pollux') throw new Error(`Session ${rootId}: team root is not Pollux`)
    await this.markStopped(rootId)
    await this.stopAllLoops(rootId)
    await this.ledger.reset(rootId)
    await this.store.withTeamLock(rootId, tx => tx.update(rootId, current => {
      if (current?.role !== 'pollux') throw new Error(`Team ${rootId}: missing Pollux state`)
      return { ...current, revision: current.revision + 1, activeTask: false, waitingUser: false }
    }))
    this.reminders.delete(rootId)
  }

  async stopTeam(rootId: SessionId, disposeRoot = false): Promise<void> {
    const state = this.store.read(rootId)
    const agents: Agent[] = []
    const root = this.ctx.agents.get(rootId)
    if (disposeRoot && root) agents.push(root)
    if (state?.role === 'pollux' && state.castor !== undefined) {
      const castor = this.ctx.agents.get(SessionId(state.castor.childId))
      if (castor) agents.push(castor)
    }
    for (const agent of agents) {
      if (agent.status === 'running') agent.cancel({ kind: 'parent' })
    }
    const idle = await Promise.allSettled(agents.map(agent => agent.whenIdle()))
    const failures = idle.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length > 0) throw new AggregateError(failures, `Team ${rootId}: failed to stop agents`)
    if (!disposeRoot) return
    const handle = this.resumed.get(rootId)
    if (!handle) return
    this.resumed.delete(rootId)
    await handle.dispose()
  }

  request(): void {
    if (this.disposed) return
    this.queued = true
    if (this.running) return
    queueMicrotask(() => { void this.drain() })
  }

  private async drain(): Promise<void> {
    if (this.running || this.disposed) return
    this.running = true
    try {
      while (this.queued && !this.disposed) {
        this.queued = false
        try {
          await this.patrol()
        } catch (error: unknown) {
          this.ctx.logger.error(`gemini-team supervisor patrol failed: ${String(error)}`)
        }
      }
    } finally {
      this.running = false
    }
  }

  private async patrol(): Promise<void> {
    const archived = new Set(this.ctx.workspaceRegistry.archivedSessionIds)
    for (const [id, state] of this.store.entries()) {
      if (this.disposed) return
      if (archived.has(id)) continue
      if (state.role !== 'pollux' || state.activeTask !== true || state.castor?.messageId === undefined) continue
      try {
        const rootId = SessionId(id)
        this.observeLedger(rootId)
        this.ledger.assertValid(rootId)
        await this.inspectTeam(rootId, state)
      } catch (error: unknown) {
        if (error instanceof LedgerError) {
          this.ctx.logger.error(`gemini-team supervisor stopped for invalid ledger ${id}: ${error.message}`)
          await this.stopCorruptTeam(SessionId(id), error)
          continue
        }
        this.ctx.logger.error(`gemini-team supervisor inspection failed for ${id}: ${String(error)}`)
      }
    }
  }

  private async inspectTeam(rootId: SessionId, state: PolluxSnapshot): Promise<void> {
    this.ledger.assertValid(rootId)
    if (state.activeTask !== true || !this.hasTeamCredits(rootId)) return
    const root = await this.ensureRoot(rootId)
    await this.teams.ensureTeam(root, this.abort.signal)
    for (const role of wakeRoles) {
      const sessionId = role === 'pollux'
        ? rootId
        : state.castor === undefined ? undefined : SessionId(state.castor.childId)
      if (sessionId === undefined) continue
      const agent = this.ctx.agents.get(sessionId)
      if (agent?.status === 'running') continue
      if (this.credits(rootId, role).length === 0) continue
      await this.wake(agent, root, rootId, role)
    }
  }

  private async ensureRoot(rootId: SessionId): Promise<Agent> {
    const live = this.ctx.agents.get(rootId)
    if (live) return live
    if (this.ctx.workspaceRegistry.archivedSessionIds.includes(rootId)) {
      throw new Error(`Team ${rootId}: supervisor cannot resume an archived root`)
    }
    const running = this.resuming.get(rootId)
    if (running) return running
    const resume = this.ctx.agents.resume({ resumeSessionId: rootId, signal: this.abort.signal }).then(async handle => {
      if (this.disposed || this.ctx.workspaceRegistry.archivedSessionIds.includes(rootId)) {
        await handle.dispose()
        throw new Error(`Team ${rootId}: supervisor stopped while resuming the root`)
      }
      this.resumed.set(rootId, handle)
      return handle.agent
    }).catch((error: unknown) => {
      const current = this.ctx.agents.get(rootId)
      if (current) return current
      throw error
    }).finally(() => {
      this.resuming.delete(rootId)
    })
    this.resuming.set(rootId, resume)
    return resume
  }

  private async wake(agent: Agent | undefined, root: Agent, rootId: SessionId, role: WakeRole): Promise<void> {
    const state = this.store.read(rootId)
    if (state?.role !== 'pollux' || state.activeTask !== true || state.castor?.messageId === undefined) return
    if (this.ctx.workspaceRegistry.archivedSessionIds.includes(rootId)) return
    this.ledger.assertValid(rootId)
    const revision = this.ledger.read(rootId)?.revision ?? 0
    const current = this.credits(rootId, role)
    if (current.length === 0) return
    const reminder = this.reminders.get(rootId)
    if (reminder?.revision === revision && reminder.exhausted.has(role)) return
    const text = this.notice(current)
    if (role === 'pollux') {
      if (!polluxWakeAllowed(state)) return
      if (root.status !== 'idle') return
      if (root.inbox.nextTurn.length > 0 || root.inbox.nextStep.length > 0) return
      root.steer(createUserMessage({
        content: [{ type: 'text', text }],
        source: {
          kind: 'gemini-team-supervisor',
          form: 'notice',
          summary: 'Open team interaction notice',
          rootSessionId: rootId,
        },
      }))
      const exhausted = this.recordReminder(rootId, role, revision)
      this.ctx.logger.info(`gemini-team supervisor woke Pollux ${root.id} for team ${rootId}`)
      if (exhausted && (this.ledger.read(rootId)?.revision ?? 0) === revision) {
        await this.stopReminderExhaustedTeam(rootId, role)
      }
      return
    }
    if (state.castor === undefined) return
    const sessionId = SessionId(state.castor.childId)
    if (agent?.status === 'running') return
    let messageId: string
    try {
      messageId = await this.ctx.subagents.sendMessage(root, sessionId, [{ type: 'text', text }], {
        signal: this.abort.signal,
      })
    } catch (error: unknown) {
      if (this.abort.signal.aborted || this.disposed) throw error
      await this.stopRuntimeFailedTeam(rootId, role, sessionId, error)
      return
    }
    const exhausted = this.recordReminder(rootId, role, revision)
    this.ctx.logger.info(`gemini-team supervisor restored and woke Castor ${sessionId} for team ${rootId}: ${messageId}`)
    if (exhausted && (this.ledger.read(rootId)?.revision ?? 0) === revision) {
      await this.stopReminderExhaustedTeam(rootId, role)
    }
  }

  private async stopCorruptTeam(rootId: SessionId, error: LedgerError): Promise<void> {
    this.ctx.logger.error(`gemini-team corrupt ledger for ${rootId}: ${JSON.stringify(this.ledger.read(rootId))}`)
    await this.terminateTeam(rootId, [
      'Supervisor 提醒',
      '',
      noticeOrigin,
      '',
      '团队账本完整性校验失败，本次团队工作已经终止。',
      `原因：${error.message}`,
      '账本已经恢复为空白状态，旧任务不会重放。',
      '',
      '请向用户说明已经确认的进度、无法确认的部分，以及本次工作已经停止。',
    ].join('\n'), 'Team ledger integrity failure')
  }

  private async stopRuntimeFailedTeam(
    rootId: SessionId,
    role: WakeRole,
    sessionId: SessionId,
    error: unknown,
  ): Promise<void> {
    const detail = error instanceof Error ? error.message : String(error)
    this.ctx.logger.error(`gemini-team runtime recovery failed for ${role} ${sessionId} in ${rootId}: ${detail}`)
    await this.terminateTeam(rootId, [
      noticeOrigin,
      `${role} 的运行时无法恢复，本次团队工作已经停止。`,
      `原因：${detail}`,
      '团队交互已经结清，本次不会自动重试。',
      '',
      '请向用户说明当前进度并询问下一步。',
    ].join('\n'), 'Team runtime recovery failure')
  }

  private async stopReminderExhaustedTeam(rootId: SessionId, role: WakeRole): Promise<void> {
    this.ctx.logger.error(`gemini-team reminder limit reached for ${role} in ${rootId}`)
    await this.terminateTeam(rootId, [
      noticeOrigin,
      `${role} 的连续提醒已经达到 ${maxConsecutiveReminders} 次，团队账本没有变化，本次工作已经停止。`,
      '团队交互已经结清，本次不会自动重试。',
      '',
      '请向用户说明当前进度并询问下一步。',
    ].join('\n'), 'Team supervisor reminder limit reached')
  }

  private async terminateTeam(rootId: SessionId, text: string, summary: string): Promise<void> {
    await this.markStopped(rootId)
    await this.stopAllLoops(rootId)
    try {
      await this.ledger.settleTeam(rootId)
    } finally {
      this.reminders.delete(rootId)
    }
    await this.notifyPollux(rootId, text, summary)
  }

  private async notifyPollux(rootId: SessionId, text: string, summary: string): Promise<void> {
    let root = this.ctx.agents.get(rootId)
    if (!root) {
      try {
        root = await this.ensureRoot(rootId)
      } catch (error: unknown) {
        this.ctx.logger.error(`gemini-team supervisor could not notify ${rootId}: ${String(error)}`)
        return
      }
    }
    root.steer(createUserMessage({
      content: [{ type: 'text', text }],
      source: {
        kind: 'gemini-team-supervisor',
        form: 'notice',
        summary,
        rootSessionId: rootId,
      },
    }))
  }

  private async stopAllLoops(rootId: SessionId): Promise<void> {
    const state = this.store.read(rootId)
    if (state?.role !== 'pollux') return
    const agents: Agent[] = []
    const root = this.ctx.agents.get(rootId)
    if (root) agents.push(root)
    if (state.castor !== undefined) {
      const castor = this.ctx.agents.get(SessionId(state.castor.childId))
      if (castor) agents.push(castor)
    }
    for (const agent of agents) {
      agent.cancel({ kind: 'hook', reason: 'gemini-team generation stop' })
    }
    const idle = await Promise.allSettled(agents.map(agent => agent.whenIdle()))
    const failures = idle.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length > 0) throw new AggregateError(failures, `Team ${rootId}: failed to stop active loops`)
  }

  private async markStopped(rootId: SessionId): Promise<void> {
    const state = this.store.read(rootId)
    if (state?.role !== 'pollux' || state.activeTask !== true) return
    await this.store.withTeamLock(rootId, tx => tx.update(rootId, current => {
      if (current?.role !== 'pollux') throw new Error(`Team ${rootId}: missing Pollux state`)
      return { ...current, revision: current.revision + 1, activeTask: false, waitingUser: false }
    }))
  }

  private observeLedger(rootId: SessionId): void {
    const revision = this.ledger.read(rootId)?.revision ?? 0
    const current = this.reminders.get(rootId)
    if (current?.revision === revision) return
    this.reminders.delete(rootId)
  }

  private recordReminder(rootId: SessionId, role: WakeRole, revision: number): boolean {
    if ((this.ledger.read(rootId)?.revision ?? 0) !== revision) return false
    let state = this.reminders.get(rootId)
    if (state?.revision !== revision) {
      state = { revision, counts: new Map(), exhausted: new Set() }
      this.reminders.set(rootId, state)
    }
    const count = (state.counts.get(role) ?? 0) + 1
    state.counts.set(role, count)
    if (count < maxConsecutiveReminders || state.exhausted.has(role)) return false
    state.exhausted.add(role)
    this.ctx.logger.error(
      `gemini-team reminder limit reached for ${role} in ${rootId}: `
      + `${count} consecutive reminders without a ledger revision change`,
    )
    return true
  }

  private notice(credits: readonly LedgerEntry[]): string {
    return [
      'Supervisor 提醒',
      '',
      noticeOrigin,
      '',
      '你当前已停止运行，但账本中仍有属于你的欠账：',
      '',
      ...credits.map(entry => `- peer=${entry.peer} channel=${entry.channel} balance=+${entry.balance}`),
      '',
      '通过对应的团队交互完成回应后，欠账才会关闭。',
      '只输出普通 assistant 文本不会产生团队交互。',
    ].join('\n')
  }

  private hasTeamCredits(rootId: SessionId): boolean {
    return this.ledger.entries(rootId).some(entry => entry.balance > 0 && wakeChannels.includes(entry.channel))
  }

  private credits(rootId: SessionId, role: WakeRole): LedgerEntry[] {
    return this.ledger.entries(rootId).filter(entry => entry.node === role
      && wakeChannels.includes(entry.channel)
      && entry.balance > 0)
  }
}
