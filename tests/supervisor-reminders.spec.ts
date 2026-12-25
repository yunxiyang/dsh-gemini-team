import { describe, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { Supervisor } from '../src/supervisor.ts'
import { LedgerService } from '../src/state/ledger.ts'
import type { PolluxSnapshot, Ledger } from '../src/state/schema.ts'
import type { StateStore } from '../src/state/store.ts'

function fixture() {
  const rootId = SessionId('pollux-1')
  const castorId = SessionId('castor-1')
  let rootState: PolluxSnapshot = {
    schemaVersion: 1, revision: 1, rootSessionId: rootId, sessionId: rootId, role: 'pollux',
    activeTask: true, waitingUser: false, taskList: 'title: work\nactive: true',
    castor: { childId: castorId, messageId: 'ready' },
  }
  let castorState = { schemaVersion: 1 as const, revision: 1, rootSessionId: rootId, sessionId: castorId, role: 'castor' as const }
  let ledger: Ledger | null = null
  const sent: { target: string; text: string }[] = []
  const steered: unknown[] = []
  const root: { id: SessionId; status: string; inbox: { nextTurn: unknown[]; nextStep: unknown[] }; steer: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn>; whenIdle: () => Promise<void> } = {
    id: rootId, status: 'idle', inbox: { nextTurn: [], nextStep: [] },
    steer: vi.fn((message: unknown) => { steered.push(message) }),
    cancel: vi.fn(), whenIdle: async () => undefined,
  }
  const castor: { id: SessionId; status: string; inbox: { nextTurn: unknown[]; nextStep: unknown[] }; steer: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn>; whenIdle: () => Promise<void> } = {
    id: castorId, status: 'idle', inbox: { nextTurn: [], nextStep: [] },
    steer: vi.fn(), cancel: vi.fn(), whenIdle: async () => undefined,
  }
  const agents = new Map<string, unknown>([[String(rootId), root], [String(castorId), castor]])
  const store = {
    read: (id: unknown) => String(id) === String(rootId) ? rootState : String(id) === String(castorId) ? castorState : null,
    readStored: async (id: unknown) => String(id) === String(rootId) ? rootState : String(id) === String(castorId) ? castorState : null,
    readLedger: () => ledger,
    withTeamLock: async (_rootId: unknown, run: (tx: {
      read: (id: unknown) => unknown
      update: (id: unknown, change: (current: unknown) => unknown) => Promise<unknown>
      readLedger: () => Ledger | null
      updateLedger: (_root: unknown, change: (previous: Ledger | null) => Ledger) => Promise<Ledger>
    }) => Promise<unknown>) => run({
      read: (id) => String(id) === String(rootId) ? rootState : null,
      update: async (_id, change) => {
        const next = change(rootState) as PolluxSnapshot
        rootState = next
        return next
      },
      readLedger: () => ledger,
      updateLedger: async (_root, change) => {
        ledger = change(ledger)
        return ledger!
      },
    }),
    entries: () => new Map<string, unknown>([[String(rootId), rootState], [String(castorId), castorState]]).entries(),
  } as unknown as StateStore
  const ledgerService = new LedgerService(store)
  const ctx = {
    agents: { get: (id: SessionId) => agents.get(String(id)), resume: vi.fn() },
    workspaceRegistry: { archivedSessionIds: [] },
    subagents: {
      rootOf: (agent: { id: SessionId }) => agent.id === rootId ? root : root,
      sendMessage: vi.fn(async (_root: unknown, target: SessionId, content: { text: string }[]) => {
        sent.push({ target: String(target), text: content.map(item => item.text).join('') })
        return 'msg-1'
      }),
    },
    logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
  } as never
  const teams = { ensureTeam: vi.fn(async () => undefined) } as never
  const supervisor = new Supervisor(ctx, store, ledgerService, teams)
  const patrol = () => (supervisor as unknown as { inspectTeam(rootId: SessionId, state: PolluxSnapshot): Promise<void> }).inspectTeam(rootId, rootState)
  const expire = () => (supervisor as unknown as { observeLedger(rootId: SessionId): void }).observeLedger(rootId)
  return {
    rootId, castorId, ledgerService, supervisor, patrol, expire,
    rootState: () => rootState,
    ledger: () => ledger,
    sent, steered, root, castor, agents, rootIdValue: rootId,
  }
}

async function openWork(f: ReturnType<typeof fixture>) {
  await f.ledgerService.record(f.rootId, 'pollux', 'castor', 'work', { body: '实现当前任务' })
}

describe('gemini supervisor balance progress reminders', () => {
  it('sends 3 progressive notices with personal ledger and stops on the 4th eligible turn', async () => {
    const f = fixture()
    await openWork(f)
    await f.patrol()
    expect(f.sent).toHaveLength(1)
    expect(f.sent[0]?.text).toContain('第 1/3 次提醒')
    expect(f.sent[0]?.text).toContain('实现当前任务')
    expect(f.sent[0]?.text).toContain('个人账本')
    expect(f.sent[0]?.text).toContain('Castor')
    await f.patrol()
    expect(f.sent[1]?.text).toContain('第 2/3 次提醒')
    expect(f.sent[1]?.text).toContain('没有进展')
    await f.patrol()
    expect(f.sent[2]?.text).toContain('第 3/3 次提醒')
    // Castor still has the work credit; its 4th eligible patrol stops the team.
    await expect(f.patrol()).resolves.toBeUndefined()
    expect(f.sent).toHaveLength(3)
    expect(f.rootState().activeTask).toBe(false)
    expect(f.steered.length).toBeGreaterThanOrEqual(1)
    expect((f.steered.at(-1) as { content?: { text?: string }[] }).content?.[0]?.text).toContain('连续提醒已经达到 3 次')
    expect(f.ledger()?.interactions).toEqual([])
    expect(f.ledger()?.entries.find(entry => entry.channel !== 'user' && entry.balance !== 0)).toBeUndefined()
  })

  it('does not reset reminders for correction-only writes, but resets on a real balance change', async () => {
    const f = fixture()
    await openWork(f)
    await f.patrol()
    await f.patrol()
    expect(f.sent.map(item => item.text.match(/第 (\d)\/3 次提醒/)?.[1])).toEqual(['1', '2'])
    await f.ledgerService.correct(f.rootId, 'work', 'pollux', 'castor', { by: 'pollux', content: '请补充检查' })
    expect(f.ledger()?.balanceRevision).toBe(1)
    // A fresh balance movement creates a new balanceRevision and restarts the count.
    await f.ledgerService.record(f.rootId, 'castor', 'pollux', 'work')
    await f.ledgerService.record(f.rootId, 'pollux', 'castor', 'work', { body: '再次实现任务' })
    // Normal patrol observes balanceRevision before checking wake conditions.
    f.expire()
    await f.patrol()
    expect(f.sent[2]?.text).toContain('第 1/3 次提醒')
    expect(f.sent[2]?.text).toContain('再次实现任务')
  })

  it('does not wake waiting-user Pollux or inflate counts while running/inbox busy', async () => {
    const f = fixture()
    await openWork(f)
    f.rootState().waitingUser = true
    await f.patrol()
    expect(f.sent.map(item => item.target)).toEqual(['castor-1'])
    expect(f.sent[0]?.text).toContain('第 1/3 次提醒')
    f.rootState().waitingUser = false
    f.root.status = 'running'
    await f.patrol()
    expect(f.sent.map(item => item.target)).toEqual(['castor-1', 'castor-1'])
    f.root.status = 'idle'
    f.root.inbox.nextStep.push({ id: 'pending' })
    // Castor still gets third notice; Pollux is blocked by busy inbox and its
    // attempt is not counted. Castor's third notice does not stop immediately.
    await f.patrol()
    expect(f.sent).toHaveLength(3)
    expect(f.steered).toHaveLength(0)
    f.root.inbox.nextStep.length = 0
    await f.patrol()
    expect(f.steered).toHaveLength(1)
    expect(f.rootState().activeTask).toBe(false)
  })

  it('keeps user balances out of team wakeups and settling', async () => {
    const f = fixture()
    await f.ledgerService.record(f.rootId, 'user', 'pollux', 'user')
    await f.patrol()
    expect(f.sent).toHaveLength(0)
    await f.ledgerService.settleTeam(f.rootId)
    expect(f.ledger()?.balanceRevision).toBeGreaterThan(0)
    expect(f.ledger()?.entries.find(entry => entry.channel === 'user' && entry.node === 'pollux')?.balance).toBe(1)
  })
})
