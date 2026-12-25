import { describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { Interactions } from '../src/interactions.ts'
import { LedgerService } from '../src/state/ledger.ts'
import { rolePromptOverridesSchema, snapshotSchema, teamRoles } from '../src/state/schema.ts'

describe('two-agent team roles', () => {
  it('contains only Pollux and Castor', () => {
    expect(teamRoles).toEqual(['pollux', 'castor'])
  })

  it('accepts a Pollux snapshot with one Castor binding', () => {
    const parsed = snapshotSchema.safeParse({
      schemaVersion: 1,
      revision: 1,
      rootSessionId: 'pollux',
      sessionId: 'pollux',
      role: 'pollux',
      activeTask: false,
      waitingUser: false,
      castor: { childId: 'castor', messageId: 'ready' },
    })
    expect(parsed.success).toBe(true)
  })

  it('keeps role prompt overrides in the global schema', () => {
    const parsed = rolePromptOverridesSchema.safeParse({
      pollux: 'custom pollux',
      castor: 'custom castor',
    })
    expect(parsed.success).toBe(true)
  })

  it('rejects Castor using the root Session', () => {
    const parsed = snapshotSchema.safeParse({
      schemaVersion: 1,
      revision: 1,
      rootSessionId: 'pollux',
      sessionId: 'pollux',
      role: 'castor',
    })
    expect(parsed.success).toBe(false)
  })

  it('exposes personal ledger text from team_status while retaining role and entries', async () => {
    const { createElement } = await import('react')
    const interactions = new Interactions(
      { on: () => () => undefined } as never,
      {} as never,
      { contextOf: async () => ({ role: 'pollux', rootId: 'pollux', root: { activeTask: true, waitingUser: false } }) } as never,
      {
        assertValid: () => undefined,
        total: () => -1,
        entries: () => [{ node: 'pollux', peer: 'castor', channel: 'work', balance: -1 }],
        read: () => ({ schemaVersion: 1, revision: 1, balanceRevision: 1, rootSessionId: 'pollux', entries: [], interactions: [] }),
      } as never,
      async () => undefined,
    )
    const status = await interactions.status({ agent: { id: 'pollux' } } as never)
    expect(status).toMatchObject({ role: 'pollux', activeTask: true, waitingUser: false, total: -1 })
    expect(status.personalLedger).toContain('个人账本（以 Pollux / pollux 为中心）')
    void createElement
  })

  it('tells Pollux how to start work when a team action requires an active work', async () => {
    const interactions = new Interactions(
      { on: () => () => undefined } as never,
      {} as never,
      {} as never,
      {} as never,
      async () => undefined,
    )
    const team: {
      rootId: string
      root: {
        activeTask: boolean
        castor: { childId: string }
      }
    } = {
      rootId: 'pollux',
      root: {
        activeTask: false,
        castor: { childId: 'castor' },
      },
    }
    const polluxHandoff = (interactions as unknown as {
      polluxHandoff(
        team: {
          rootId: string
          root: {
            activeTask: boolean
            castor: { childId: string }
          }
        },
        agent: Agent,
        kind: 'ask',
        content: string,
        signal: AbortSignal,
      ): Promise<void>
    }).polluxHandoff.bind(interactions)

    await expect(polluxHandoff(
      team,
      { id: 'pollux' } as Agent,
      'ask',
      '确认当前实现',
      new AbortController().signal,
    )).rejects.toThrow(
      '当前没有进行中的团队工作，无法执行此操作。需要开始一项工作时，请调用 start_work。',
    )
  })
})
