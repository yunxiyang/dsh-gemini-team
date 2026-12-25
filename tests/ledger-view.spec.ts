import { describe, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { LEDGER_STATE_ROUTE, watchLedgerState } from '../src/host/ledger-state.ts'
import { renderPersonalLedger, ledgerViewOf } from '../src/ledger-view.ts'
import { LedgerService } from '../src/state/ledger.ts'
import type { Ledger } from '../src/state/schema.ts'

const state = (role: 'pollux' | 'castor', root = 'pollux-1', sessionId = role === 'pollux' ? 'pollux-1' : 'castor-1') => ({
  schemaVersion: 1, revision: 1, rootSessionId: root, sessionId, role,
  ...(role === 'pollux' ? { activeTask: true, waitingUser: false, castor: { childId: 'castor-1', messageId: 'ready' } } : {}),
})

function makeLedger(): Ledger {
  return {
    schemaVersion: 1, revision: 2, balanceRevision: 1, rootSessionId: 'pollux-1',
    entries: [
      { node: 'pollux', peer: 'castor', channel: 'work', balance: -1 },
      { node: 'castor', peer: 'pollux', channel: 'work', balance: 1 },
      { node: 'pollux', peer: 'castor', channel: 'question', balance: -1 },
      { node: 'castor', peer: 'pollux', channel: 'question', balance: 1 },
    ],
    interactions: [
      { channel: 'work', from: 'pollux', to: 'castor', body: '完整正文 **原样**', createdAt: 1, corrections: [{ at: 2, by: 'pollux', content: '追加纠正' }] },
      { channel: 'question', from: 'pollux', to: 'castor', body: '问题正文', createdAt: 3, corrections: [] },
    ],
  }
}

function routeFixture(states: Map<string, unknown>, ledger: Ledger | null = makeLedger()) {
  const routes = new Map<string, (request: Request) => Response | Promise<Response>>()
  const store = {
    readStored: async (id: SessionId) => states.get(String(id)) ?? null,
  }
  const ledgers = { read: () => ledger, total: () => 0, entries: () => ledger?.entries ?? [] } as unknown as LedgerService
  const ctx = {
    agents: { get: () => ({ status: 'idle', model: { current: () => ({ provider: 'mock', model: 'mock' }) } }) },
    get: () => undefined,
    inject: (_names: string[], callback: (c: { get: (name: string) => unknown; effect: (setup: () => () => void) => () => void }) => void) => callback({
      get: name => name === 'connection'
        ? { fetch: { register: (route: { path: string; fetch: (request: Request) => Response | Promise<Response> }) => { routes.set(route.path, route.fetch); return () => undefined } } }
        : undefined,
      effect: (setup: () => () => void) => setup(),
    }),
  }
  watchLedgerState(ctx as never, store as never, ledgers, async () => undefined)
  return { routes }
}

async function post(route: (request: Request) => Response | Promise<Response>, body: unknown) {
  return route(new Request('http://localhost', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
}

describe('gemini personal ledger view and state isolation', () => {
  it('renders body, directions, waiting status, corrections and closing guidance only for the requested role', () => {
    const ledger = makeLedger()
    const pollux = renderPersonalLedger({ role: 'pollux', ledger })
    const castor = renderPersonalLedger({ role: 'castor', ledger })
    expect(pollux).toContain('个人账本（以 Pollux / pollux 为中心）')
    expect(pollux).toContain('完整正文 **原样**')
    expect(pollux).toContain('追加纠正')
    expect(pollux).toContain('Pollux → Castor')
    expect(pollux).toContain('你在等待')
    expect(pollux).toContain('work：Pollux 分派给 Castor；Castor 用 report_pollux_result 或 report_pollux_failure 结清。')
    expect(castor).toContain('个人账本（以 Castor / castor 为中心）')
    expect(castor).toContain('问题正文')
    expect(castor).toContain('待你回应')
    expect(pollux).not.toContain('个人账本（以 Castor')
    const view = ledgerViewOf({ sessionId: 'pollux-1', senderRole: 'pollux', rootSessionId: 'pollux-1', ledger, personalRole: 'castor', roles: [] })
    expect(view.personal?.role).toBe('castor')
    expect(view.personal?.entries.find(entry => entry.channel === 'work')?.body).toBe('完整正文 **原样**')
    expect(view.items.find(item => item.channel === 'work')?.from).toBe('pollux')
  })

  it('state route preserves legacy fields and supports explicit personal views without cross-team leaks', async () => {
    const states = new Map<string, unknown>([
      ['pollux-1', state('pollux')],
      ['castor-1', state('castor')],
      ['pollux-2', state('pollux', 'pollux-2', 'pollux-2')],
      ['castor-2', state('castor', 'pollux-2', 'castor-2')],
    ])
    const f = routeFixture(states)
    const route = f.routes.get(LEDGER_STATE_ROUTE)!
    const rootResponse = await (await post(route, { sessionId: 'pollux-1' })).json() as { ok: true; value: Record<string, any> }
    expect(rootResponse.ok).toBe(true)
    expect(rootResponse.value).toMatchObject({
      role: 'pollux', activeTask: true, waitingUser: false, total: 0,
      entries: makeLedger().entries,
      agents: { pollux: { sessionId: 'pollux-1', running: false }, castor: { sessionId: 'castor-1', running: false } },
    })
    expect(rootResponse.value.personalLedger).toContain('完整正文 **原样**')
    expect(rootResponse.value.ledger.personal.role).toBe('pollux')
    const castorView = await (await post(route, { sessionId: 'pollux-1', personalRole: 'castor' })).json() as { ok: true; value: Record<string, any> }
    expect(castorView.value.personalLedger).toContain('个人账本（以 Castor / castor 为中心）')
    expect(castorView.value.ledger.personal.role).toBe('castor')
    expect(castorView.value.ledger.items[0].body).toBe('完整正文 **原样**')

    const cross = await (await post(route, { sessionId: 'pollux-2' })).json() as { ok: boolean; value?: Record<string, unknown> }
    expect(cross.ok).toBe(true)
    expect(cross.value?.ledger).toBeTruthy()
    const orphan = routeFixture(new Map([['castor-2', state('castor', 'pollux-1', 'castor-2')]]))
    const orphanResponse = await (await post(orphan.routes.get(LEDGER_STATE_ROUTE)!, { sessionId: 'castor-2' })).json() as { ok: boolean; error?: { code: string } }
    expect(orphanResponse.ok).toBe(false)
    expect(orphanResponse.error?.code).toBe('dsh-gemini-team/state-unavailable')
    const invalid = await (await post(route, { sessionId: 'pollux-1', personalRole: 'unknown' })).json() as { ok: boolean }
    expect(invalid.ok).toBe(false)
  })

  it('state route rejects invalid session/body inputs and preserves uninitialized view semantics', async () => {
    const f = routeFixture(new Map([['pollux-1', state('pollux')]]), null)
    const route = f.routes.get(LEDGER_STATE_ROUTE)!
    expect((await (await post(route, { sessionId: '' })).json() as { ok: boolean }).ok).toBe(false)
    expect((await post(route, [])).status).toBe(200)
    const value = await (await post(route, { sessionId: 'pollux-1' })).json() as { ok: true; value: Record<string, any> }
    expect(value.ok).toBe(true)
    expect(value.value.entries).toEqual([])
    expect(value.value.ledger.initialized).toBe(false)
  })
})
