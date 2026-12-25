import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Ledger, LedgerChannel, LedgerEntry, LedgerInteraction, LedgerNode } from './schema.ts'
import type { StateStore } from './store.ts'

const routes = new Set([
  'user:pollux',
  'pollux:user',
  'pollux:castor',
  'castor:pollux',
])
const singleOpenChannels = new Set<LedgerChannel>(['work', 'question'])
const teamChannels = new Set<LedgerChannel>(['work', 'question'])
type TeamChannel = 'work' | 'question'
interface OpenInteraction { readonly body: string; readonly createdAt?: number }

const keyOf = (entry: Pick<LedgerEntry, 'node' | 'peer' | 'channel'>) =>
  `${entry.node}:${entry.peer}:${entry.channel}`

export class LedgerError extends Error {
  constructor(message: string, readonly code: string) {
    super(message)
    this.name = 'LedgerError'
  }
}

export class LedgerService {
  constructor(private readonly store: StateStore) {}

  async record(
    rootId: SessionId,
    from: LedgerNode,
    to: LedgerNode,
    channel: LedgerChannel,
    open?: OpenInteraction,
  ): Promise<Ledger> {
    this.assertRoute(from, to)
    if (channel === 'user' && open !== undefined) {
      throw new LedgerError('User channel does not accept interaction content', 'GEMINI_LEDGER_ROUTE')
    }
    return this.store.withTeamLock(rootId, async tx => {
      const current = tx.readLedger(rootId)
      if (current) {
        this.assertBalanced(current)
        this.assertSingleOpen(current)
      }
      let interactions: LedgerInteraction[] = current?.interactions ?? []
      if (channel !== 'user') {
        const teamChannel = channel as TeamChannel
        const validDirection = channel === 'question'
          ? ((from === 'pollux' && to === 'castor') || (from === 'castor' && to === 'pollux'))
          : (from === 'pollux' && to === 'castor') || (open === undefined && from === 'castor' && to === 'pollux')
        if (!validDirection) {
          throw new LedgerError(`Invalid team interaction ${from} -> ${to} on ${channel}`, 'GEMINI_LEDGER_ROUTE')
        }
        if (open === undefined) {
          const matching = interactions.find(item => item.channel === teamChannel && item.from === to && item.to === from)
          if (matching === undefined) {
            const sameDirectionOpen = current?.entries.some(entry => entry.channel === teamChannel
              && entry.node === from && entry.peer === to && entry.balance !== 0) ?? false
            if (sameDirectionOpen) {
              throw new LedgerError(`Ledger ${rootId}: ${channel} between ${from} and ${to} already has an open interaction`, 'GEMINI_LEDGER_OPEN')
            }
            throw new LedgerError(`Ledger ${rootId}: ${channel} interaction requires a body`, 'GEMINI_BAD_CALL')
          }
          interactions = interactions.filter(item => item !== matching)
        }
      }
      if (open !== undefined) {
        const teamChannel = channel as TeamChannel
        const reverseOpen = current?.entries.some(entry => entry.channel === teamChannel
          && ((entry.node === from && entry.peer === to) || (entry.node === to && entry.peer === from))
          && entry.balance !== 0) ?? false
        if (reverseOpen || interactions.some(item => item.channel === teamChannel
          && ((item.from === from && item.to === to) || (item.from === to && item.to === from)))) {
          throw new LedgerError(`Ledger ${rootId}: ${channel} between ${from} and ${to} already has an open interaction`, 'GEMINI_LEDGER_OPEN')
        }
        if (open.body.trim() === '') {
          throw new LedgerError(`Ledger ${rootId}: ${channel} interaction requires a non-empty body`, 'GEMINI_BAD_CALL')
        }
        interactions = [...interactions, {
          channel: teamChannel,
          from,
          to,
          body: open.body,
          createdAt: open.createdAt ?? Date.now(),
          corrections: [],
        }]
      }
      const next: Ledger = {
        schemaVersion: 1,
        revision: (current?.revision ?? 0) + 1,
        balanceRevision: (current?.balanceRevision ?? 0) + 1,
        rootSessionId: rootId,
        entries: this.change(current?.entries ?? [], from, to, channel),
        interactions,
      }
      this.assertBalanced(next)
      this.assertSingleOpen(next)
      await tx.updateLedger(rootId, () => next)
      return next
    })
  }

  async correct(
    rootId: SessionId,
    channel: TeamChannel,
    from: LedgerNode,
    to: LedgerNode,
    correction: { readonly by: LedgerNode; readonly content: string },
  ): Promise<Ledger> {
    if (correction.by !== from && correction.by !== to) {
      throw new LedgerError(`Ledger ${rootId}: correction author ${correction.by} is not on ${channel}:${from}:${to}`, 'GEMINI_LEDGER_ROUTE')
    }
    if (correction.content.trim() === '') {
      throw new LedgerError(`Ledger ${rootId}: correction requires non-empty content`, 'GEMINI_BAD_CALL')
    }
    return this.store.withTeamLock(rootId, async tx => {
      const current = tx.readLedger(rootId)
      if (current === null) throw new LedgerError(`Ledger ${rootId}: no open ${channel} interaction for correction`, 'GEMINI_LEDGER_NO_DEBT')
      this.assertBalanced(current)
      this.assertSingleOpen(current)
      const index = current.interactions.findIndex(item => item.channel === channel && item.from === from && item.to === to)
      if (index < 0) throw new LedgerError(`Ledger ${rootId}: no open ${channel} interaction for correction`, 'GEMINI_LEDGER_NO_DEBT')
      const interactions = current.interactions.map((item, itemIndex) => itemIndex === index
        ? {
            ...item,
            corrections: [...item.corrections, {
              at: Date.now(),
              by: correction.by,
              content: correction.content,
            }],
          }
        : item)
      const next: Ledger = { ...current, revision: current.revision + 1, interactions }
      this.assertBalanced(next)
      this.assertSingleOpen(next)
      await tx.updateLedger(rootId, () => next)
      return next
    })
  }

  async reset(rootId: SessionId): Promise<Ledger | null> {
    return this.store.withTeamLock(rootId, async tx => {
      const current = tx.readLedger(rootId)
      if (!current) return null
      const next: Ledger = {
        ...current,
        revision: current.revision + 1,
        balanceRevision: current.balanceRevision + 1,
        entries: current.entries.map(entry => ({ ...entry, balance: 0 })),
        interactions: [],
      }
      await tx.updateLedger(rootId, () => next)
      return next
    })
  }

  async settleTeam(rootId: SessionId): Promise<Ledger | null> {
    return this.store.withTeamLock(rootId, async tx => {
      const current = tx.readLedger(rootId)
      if (!current) return null
      this.assertBalanced(current)
      this.assertSingleOpen(current)
      const next: Ledger = {
        ...current,
        revision: current.revision + 1,
        balanceRevision: current.balanceRevision + 1,
        entries: current.entries.map(entry => teamChannels.has(entry.channel)
          ? { ...entry, balance: 0 }
          : entry),
        interactions: [],
      }
      this.assertBalanced(next)
      await tx.updateLedger(rootId, () => next)
      return next
    })
  }

  read(rootId: SessionId): Ledger | null {
    return this.store.readLedger(rootId)
  }

  entries(rootId: SessionId): LedgerEntry[] {
    return [...(this.read(rootId)?.entries ?? [])]
  }

  total(rootId: SessionId): number {
    return this.entries(rootId).reduce((sum, entry) => sum + entry.balance, 0)
  }

  balance(rootId: SessionId, node: LedgerNode, peer: LedgerNode, channel: LedgerChannel): number {
    return this.entries(rootId).find(entry => entry.node === node && entry.peer === peer
      && entry.channel === channel)?.balance ?? 0
  }

  hasCredit(rootId: SessionId, node: LedgerNode, peer: LedgerNode, channel: LedgerChannel): boolean {
    return this.entries(rootId).some(entry => entry.node === node && entry.peer === peer
      && entry.channel === channel && entry.balance > 0)
  }

  assertValid(rootId: SessionId): void {
    const ledger = this.read(rootId)
    if (!ledger) return
    this.assertBalanced(ledger)
    this.assertSingleOpen(ledger)
  }

  assertSettled(rootId: SessionId): void {
    this.assertSettledChannels(rootId, ['work', 'question', 'user'])
  }

  assertTeamSettled(rootId: SessionId): void {
    this.assertSettledChannels(rootId, ['work', 'question'])
  }

  private assertSettledChannels(rootId: SessionId, channels: readonly LedgerChannel[]): void {
    const ledger = this.read(rootId)
    if (!ledger) return
    this.assertBalanced(ledger)
    const unsettled = ledger.entries.filter(entry => entry.balance !== 0 && channels.includes(entry.channel))
    if (unsettled.length > 0) {
      throw new LedgerError(`Team ${rootId}: interactions are still open`, 'GEMINI_LEDGER_OPEN')
    }
  }

  private assertBalanced(ledger: Ledger): void {
    const entries = new Map(ledger.entries.map(entry => [keyOf(entry), entry]))
    let total = 0
    for (const entry of ledger.entries) {
      if (!routes.has(`${entry.node}:${entry.peer}`)) {
        throw new LedgerError(`Ledger ${ledger.rootSessionId}: invalid route ${entry.node} -> ${entry.peer}`, 'GEMINI_LEDGER_ROUTE')
      }
      const reverse = entries.get(keyOf({ ...entry, node: entry.peer, peer: entry.node }))
      if (!reverse || reverse.balance !== -entry.balance) {
        throw new LedgerError(`Ledger ${ledger.rootSessionId}: ${keyOf(entry)} has no matching reverse entry`, 'GEMINI_LEDGER_UNBALANCED')
      }
      total += entry.balance
    }
    if (total !== 0) {
      throw new LedgerError(`Ledger ${ledger.rootSessionId}: total balance is ${total}`, 'GEMINI_LEDGER_UNBALANCED')
    }
  }

  private assertSingleOpen(ledger: Ledger): void {
    const multiple = ledger.entries.find(entry => singleOpenChannels.has(entry.channel)
      && Math.abs(entry.balance) > 1)
    if (multiple) {
      throw new LedgerError(
        `Ledger ${ledger.rootSessionId}: ${keyOf(multiple)} has ${multiple.balance} open interactions`,
        'GEMINI_LEDGER_MULTIPLE',
      )
    }
  }

  private assertRoute(from: LedgerNode, to: LedgerNode): void {
    if (from === to || !routes.has(`${from}:${to}`)) {
      throw new LedgerError(`Invalid team interaction ${from} -> ${to}`, 'GEMINI_LEDGER_ROUTE')
    }
  }

  private change(entries: readonly LedgerEntry[], from: LedgerNode, to: LedgerNode, channel: LedgerChannel): LedgerEntry[] {
    const next = new Map(entries.map(entry => [keyOf(entry), { ...entry }]))
    this.add(next, from, to, channel, -1)
    this.add(next, to, from, channel, 1)
    return [...next.values()]
  }

  private add(
    entries: Map<string, LedgerEntry>,
    node: LedgerNode,
    peer: LedgerNode,
    channel: LedgerChannel,
    delta: number,
  ): void {
    const key = keyOf({ node, peer, channel })
    const current = entries.get(key)
    if (current) {
      current.balance += delta
      return
    }
    entries.set(key, { node, peer, channel, balance: delta })
  }
}
