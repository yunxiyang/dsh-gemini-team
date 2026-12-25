import { SessionId } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import { LedgerService } from '../src/state/ledger.ts'
import type { Ledger } from '../src/state/schema.ts'
import type { StateStore } from '../src/state/store.ts'

function ledgerFixture() {
  let current: Ledger | null = null
  const store = {
    readLedger: () => current,
    withTeamLock: async <T>(
      _rootId: ReturnType<typeof SessionId>,
      run: (tx: {
        read: () => null
        update: () => Promise<never>
        readLedger: () => Ledger | null
        updateLedger: (_root: ReturnType<typeof SessionId>, change: (previous: Ledger | null) => Ledger) => Promise<Ledger>
      }) => Promise<T>,
    ): Promise<T> => run({
      read: () => null,
      update: () => Promise.reject(new Error('unexpected session update')),
      readLedger: () => current,
      updateLedger: async (_root, change) => {
        current = change(current)
        return current
      },
    }),
  } as unknown as StateStore
  return {
    service: new LedgerService(store),
    current: () => current,
  }
}

describe('team ledger', () => {
  it('records a question credit on the receiving node', async () => {
    const { service } = ledgerFixture()
    const root = SessionId('ledger-direction')

    await service.record(root, 'pollux', 'castor', 'question', { body: '请确认当前实现' })

    expect(service.balance(root, 'pollux', 'castor', 'question')).toBe(-1)
    expect(service.balance(root, 'castor', 'pollux', 'question')).toBe(1)
  })

  it('refuses a second open interaction in the same channel', async () => {
    const { service, current } = ledgerFixture()
    const root = SessionId('ledger-single-open')

    await service.record(root, 'pollux', 'castor', 'question', { body: '请确认当前实现' })
    const before = current()

    await expect(service.record(root, 'pollux', 'castor', 'question'))
      .rejects.toThrow(/already has an open interaction/)
    expect(current()).toBe(before)
  })

  it('settles work and question channels together', async () => {
    const { service } = ledgerFixture()
    const root = SessionId('ledger-settle-team')

    await service.record(root, 'pollux', 'castor', 'work', { body: '完成这项工作' })
    await service.record(root, 'castor', 'pollux', 'question', { body: '当前实现如下' })
    await service.settleTeam(root)

    expect(service.entries(root).filter(entry => entry.channel !== 'user')
      .every(entry => entry.balance === 0)).toBe(true)
  })
})
