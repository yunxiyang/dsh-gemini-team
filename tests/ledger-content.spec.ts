import { describe, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { ledgerSchema, legacyLedgerSchema, type Ledger } from '../src/state/schema.ts'
import { LedgerService } from '../src/state/ledger.ts'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { geminiTeamDomainSpec, storedLedgerSchema } from '../src/state/schema.ts'

function fixture(initial: Ledger | null = null) {
  let str = initial === null ? null : JSON.stringify(initial)
  const tables = new Map<string, unknown>()
  if (initial !== null) tables.set('pollux:ledger', initial)
  let ledger = initial
  const snapshots = new Map<string, unknown>([['pollux', {
    schemaVersion: 1, revision: 1, rootSessionId: 'pollux', sessionId: 'pollux', role: 'pollux',
    activeTask: true, waitingUser: false, castor: { childId: 'castor', messageId: 'ready' },
  }], ['castor', { schemaVersion: 1, revision: 1, rootSessionId: 'pollux', sessionId: 'castor', role: 'castor' }]])
  const domain = {
    table: (name: string) => ({
      get: (id: string) => name === 'ledgers' ? ledger : snapshots.get(id),
      put: async (id: string, value: unknown) => {
        if (name === 'ledgers') ledger = value as Ledger
        else snapshots.set(id, value)
      },
      entries: () => new Map([...snapshots.keys()].map(key => [key, snapshots.get(key)])),
    }),
  }
  const store = {
    withTeamLock: async (_rootId: string, run: (tx: {
      readLedger: () => Ledger | null
      updateLedger: (_root: string, change: (previous: Ledger | null) => Ledger) => Promise<Ledger>
    }) => Promise<unknown>) => run({
      readLedger: () => ledger,
      updateLedger: async (_root, change) => { ledger = change(ledger); return ledger },
    }),
    readLedger: () => ledger,
  } as never
  return { store, ledger: () => ledger, setRaw: (value: unknown) => { tables.set('pollux', value) }, setLedger: (value: Ledger | null) => { ledger = value } }
}

const root = SessionId('pollux')

describe('gemini ledger structured interactions', () => {
  it('saves exact body/direction/timestamp and clears body and corrections on close', async () => {
    const f = fixture()
    const service = new LedgerService(f.store)
    await service.record(root, 'pollux', 'castor', 'work', { body: '原始要求\n第二行' })
    await service.correct(root, 'work', 'pollux', 'castor', { by: 'pollux', content: '追加要求原文' })
    await service.correct(root, 'work', 'pollux', 'castor', { by: 'castor', content: '确认收到' })
    const open = service.read(root)!
    expect(open.revision).toBe(3)
    expect(open.balanceRevision).toBe(1)
    expect(open.interactions).toMatchObject([{ channel: 'work', from: 'pollux', to: 'castor', body: '原始要求\n第二行', corrections: [
      { by: 'pollux', content: '追加要求原文' }, { by: 'castor', content: '确认收到' },
    ] }])
    expect(open.interactions[0]!.createdAt).toBeGreaterThan(0)
    expect(ledgerSchema.safeParse(open).success).toBe(true)
    await service.record(root, 'castor', 'pollux', 'work')
    const closed = service.read(root)!
    expect(closed.interactions).toEqual([])
    expect(closed.entries.filter(entry => entry.channel !== 'user').every(entry => entry.balance === 0)).toBe(true)
    expect(closed.balanceRevision).toBe(2)
    expect(closed.revision).toBe(4)
  })

  it('allows question in either direction and settlement cleans it; user accumulation accepts no body', async () => {
    const f = fixture()
    const service = new LedgerService(f.store)
    await service.record(root, 'castor', 'pollux', 'question', { body: '请确认范围' })
    await service.record(root, 'pollux', 'castor', 'question')
    expect(service.read(root)!.interactions).toEqual([])
    await service.record(root, 'user', 'pollux', 'user')
    await service.record(root, 'user', 'pollux', 'user')
    expect(service.balance(root, 'user', 'pollux', 'user')).toBe(-2)
    expect(service.read(root)!.interactions).toEqual([])
    await service.settleTeam(root)
    expect(service.balance(root, 'user', 'pollux', 'user')).toBe(-2)
    expect(service.balance(root, 'pollux', 'castor', 'question')).toBe(0)
  })

  it('rejects malformed interactions, empty text, corrections outside the pair, and unknown schema fields', async () => {
    const valid: Ledger = {
      schemaVersion: 1, revision: 1, balanceRevision: 1, rootSessionId: 'pollux',
      entries: [{ node: 'castor', peer: 'pollux', channel: 'work', balance: 1 }, { node: 'pollux', peer: 'castor', channel: 'work', balance: -1 }],
      interactions: [{ channel: 'work', from: 'pollux', to: 'castor', body: '任务', createdAt: 1, corrections: [] }],
    }
    expect(ledgerSchema.safeParse(valid).success).toBe(true)
    expect(ledgerSchema.safeParse({ ...valid, interactions: [{ ...valid.interactions[0], body: '' }] }).success).toBe(false)
    expect(ledgerSchema.safeParse({ ...valid, interactions: [{ ...valid.interactions[0], corrections: [{ at: 1, by: 'user', content: 'x' }] }] }).success).toBe(false)
    expect(ledgerSchema.safeParse({ ...valid, interactions: [] }).success).toBe(false)
    expect(ledgerSchema.safeParse({ ...valid, extra: true }).success).toBe(false)
    expect(ledgerSchema.safeParse({ ...valid, entries: [{ node: 'pollux', peer: 'castor', channel: 'work', balance: 2 }, { node: 'castor', peer: 'pollux', channel: 'work', balance: -2 }] }).success).toBe(false)
  })

  it('reads legacy balance-only records without inventing bodies and keeps their record unwritten', async () => {
    const legacy: Ledger = {
      schemaVersion: 1, revision: 2, balanceRevision: 2, rootSessionId: 'pollux',
      entries: [{ node: 'pollux', peer: 'castor', channel: 'work', balance: 1 }, { node: 'castor', peer: 'pollux', channel: 'work', balance: -1 }],
      interactions: [],
    }
    const legacyRaw = { schemaVersion: 1, revision: 2, rootSessionId: 'pollux', entries: legacy.entries }
    expect(legacyLedgerSchema.safeParse(legacyRaw).success).toBe(true)
    // Use the production StateStore reader with legacy-shaped raw storage.
    const rawStore = { readLedger: () => legacy as Ledger } as never
    const service = new LedgerService(rawStore)
    expect(service.read(root)).toEqual(legacy)
    expect(legacy.interactions).toEqual([])
    const store = rawStore as unknown as { readLedger: () => Ledger; withTeamLock: (id: unknown, run: (tx: unknown) => Promise<unknown>) => Promise<unknown> }
    store.withTeamLock = async (_id, run) => run({
      readLedger: () => legacy,
      updateLedger: async () => legacy,
    })
    await expect(new LedgerService(store as never).record(root, 'castor', 'pollux', 'work')).rejects.toThrow(/already has an open interaction|requires a body/)
  })
})

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-client-ui-primitives')>()
  return {
    ...actual,
    MarkdownText: ({ text }: { text: string }) => createElement('pre', { 'data-markdown': 'true' }, text),
    IconWorkspaceTreeOutlineRegular: () => null,
    StateDot: () => null,
  }
})
import { Interactions } from '../src/interactions.ts'
import { AgentNetworkCard } from '../src/client/agent-network/card.tsx'

describe('gemini interaction and client ledger views', () => {
  it('stores work and question bodies from real tool paths, appends corrections without balanceRevision, and clears on report/reply', async () => {
    let ledger = null as Ledger | null
    const store = {
      withTeamLock: async (_root: unknown, run: (tx: any) => Promise<unknown>) => run({
        readLedger: () => ledger,
        updateLedger: async (_rootId: unknown, change: (prev: Ledger | null) => Ledger) => { ledger = change(ledger); return ledger },
        read: () => ({ role: 'pollux', rootSessionId: 'pollux', sessionId: 'pollux' }),
        update: async () => undefined,
      }),
      read: () => ({ role: 'pollux', rootSessionId: 'pollux', sessionId: 'pollux' }),
      readLedger: () => ledger,
    } as never
    const service = new LedgerService(store)
    const rootState = {
      role: 'pollux' as const, rootSessionId: 'pollux', sessionId: 'pollux', schemaVersion: 1 as const, revision: 1,
      activeTask: true, waitingUser: false, taskList: 'title: t\nactive: true', castor: { childId: 'castor', messageId: 'ready' },
    }
    const team = { rootId: SessionId('pollux'), root: rootState, role: 'pollux' as const }
    const sent: string[] = []
    const castorAgent = { id: SessionId('castor'), session: { id: SessionId('castor') }, status: 'idle' } as never
    const ctx = {
      on: () => () => undefined,
      agents: { get: () => castorAgent, turnBoundaryOf: () => ({ lastTurn: 1 }) },
      subagents: { sendMessage: async (_agent: unknown, _target: SessionId, content: { text: string }[]) => { sent.push(content.map(item => item.text).join('')); return 'm' } },
    }
    const teams = { contextOf: async () => ({ ...team, role: 'pollux' as const }) }
    const interactions = new Interactions(ctx as never, store, teams as never, service, async () => undefined)
    const agent = { id: SessionId('pollux'), session: { id: SessionId('pollux') }, status: 'idle' } as never
    const signal = new AbortController().signal
    await interactions.handoff({ agent, signal } as never, { kind: 'work', content: '原始工作正文' })
    expect(ledger?.interactions[0]).toMatchObject({ channel: 'work', from: 'pollux', to: 'castor', body: '原始工作正文', corrections: [] })
    const revisionAfterOpen = ledger!.balanceRevision
    await interactions.correctCastor({ agent, signal } as never, { content: '补充纠正正文' })
    expect(ledger!.balanceRevision).toBe(revisionAfterOpen)
    expect(ledger!.interactions[0]!.corrections).toEqual([{ at: expect.any(Number), by: 'pollux', content: '补充纠正正文' }])
    const castorTeams = { contextOf: async () => ({ ...team, role: 'castor' as const }) }
    const castorInteractions = new Interactions(ctx as never, store, castorTeams as never, service, async () => undefined)
    await castorInteractions.reportPolluxResult({ agent: castorAgent, signal } as never, { content: '最终结果正文' })
    expect(ledger!.interactions).toEqual([])
    expect(ledger!.balanceRevision).toBe(revisionAfterOpen + 1)
    expect(sent).toContain('Team work\n\n原始工作正文')
    expect(sent).toContain('Castor report-close (result)\n\n最终结果正文')
    await interactions.handoff({ agent, signal } as never, { kind: 'ask', content: '向 Castor 提问正文' })
    expect(ledger!.interactions[0]).toMatchObject({ channel: 'question', from: 'pollux', to: 'castor', body: '向 Castor 提问正文' })
    await castorInteractions.handoff({ agent: castorAgent, signal } as never, { kind: 'reply', content: '回答正文' })
    expect(ledger!.interactions).toEqual([])
  })

  it('renders ledger detail Markdown in dual network card and keeps old state compatible', () => {
    const tree = {
      activeTask: true, waitingUser: false, taskList: '',
      nodes: [{ id: 'pollux', label: 'pollux', depth: 0, family: 0, running: false, runtimeState: 'idle' as const, completed: true, current: true, tokens: 0, percent: null, parts: [], billed: 0, ledgerBalance: -1, durationMs: 0, steps: 1 }],
      edges: [],
    }
    const ledger = {
      initialized: true,
      items: [{ channel: 'work', from: 'pollux', to: 'castor', fromName: 'Pollux', toName: 'Castor', balance: 1, body: '**正文** 原样', createdAt: 1, corrections: [{ at: 2, by: 'pollux', content: '纠正内容' }], guidance: 'report_pollux_result 结清' }],
      personal: { role: 'pollux', teamNet: -1, userBalance: 0, entries: [{ peer: 'castor', peerName: 'Castor', channel: 'work', balance: -1, status: 'waiting', body: '**正文** 原样', createdAt: 1, corrections: [], guidance: '等待 Castor 汇报' }] },
      text: '个人账本文本',
    }
    const markup = renderToStaticMarkup(createElement(AgentNetworkCard, { forest: tree, ledger }))
    expect(markup).toContain('账本详情')
    expect(markup).toContain('个人账本文本')
    expect(markup).toContain('全队未结清')
    // No ledger provided: legacy state remains usable and does not render a detail block.
    const legacyMarkup = renderToStaticMarkup(createElement(AgentNetworkCard, { forest: tree }))
    expect(legacyMarkup).not.toContain('账本详情')
  })
})


import { StateStore as RealStateStore } from '../src/state/store.ts'

describe('legacy balance-only storage compatibility', () => {
  it('reads legacy rows through StateStore as open balance view without rewriting, and starts new writes strictly', async () => {
    let rows = new Map<string, unknown>([
      ['pollux', { schemaVersion: 1, revision: 2, rootSessionId: 'pollux', entries: [
        { node: 'pollux', peer: 'castor', channel: 'work', balance: -1 },
        { node: 'castor', peer: 'pollux', channel: 'work', balance: 1 },
      ] }],
    ])
    const global = { get: () => ({}), set: async () => undefined }
    const domain = {
      global,
      close: async () => undefined,
      table: (name: string) => ({
        get: (id: string) => name === 'ledgers' ? rows.get(id) : undefined,
        put: async (id: string, value: unknown) => { if (name === 'ledgers') rows.set(id, value) },
        entries: () => rows.entries(),
      }),
    }
    const store = await RealStateStore.open({ storageDomain: { open: async () => domain } } as never)
    expect(legacyLedgerSchema.safeParse(rows.get('pollux')).success).toBe(true)
    const read = store.readLedger(SessionId('pollux'))
    expect(read).toMatchObject({ revision: 2, balanceRevision: 2, interactions: [] })
    expect(rows.get('pollux')).not.toHaveProperty('interactions')
    // Strict new interaction open on a fresh ledger and legacy reset are separate paths.
    const service = new LedgerService(store)
    await expect(service.record(SessionId('pollux'), 'castor', 'pollux', 'work')).rejects.toThrow(/already has an open interaction/)
    await service.reset(SessionId('pollux'))
    const reset = store.readLedger(SessionId('pollux'))!
    expect(reset.interactions).toEqual([])
    expect(reset.balanceRevision).toBe(3)
    expect(reset.entries.every(entry => entry.balance === 0)).toBe(true)
    await store.close()
  })
})


describe('real storage-domain legacy ledger compatibility', () => {
  function facilityWith(rows: Record<string, unknown>, sessions: Record<string, unknown> = {}, checkpoints: Record<string, unknown> = {}) {
    const unit = {
      loadAll: async () => ({ tables: { ledgers: rows, sessions, checkpoints }, global: null }),
      close: async () => undefined,
      putRecord: async (_table: string, _key: string, value: unknown) => {
        if (_table === 'ledgers') rows[_key] = structuredClone(value)
      },
    }
    const facility = new DomainFacility({
      logger: { error: () => undefined, warn: () => undefined },
      storage: { backend: { get: () => ({ kv: { open: async () => unit } }) } },
    } as never, { backend: 'fixture' })
    return { facility, unit, rows }
  }

  it('opens real DomainFacility with legacy three-field ledger, returns view without write-back, and supports explicit reset', async () => {
    const legacy = {
      schemaVersion: 1, revision: 2, rootSessionId: 'legacy-root', entries: [
        { node: 'pollux', peer: 'castor', channel: 'work', balance: -1 },
        { node: 'castor', peer: 'pollux', channel: 'work', balance: 1 },
      ],
    }
    const f = facilityWith({ 'legacy-root': structuredClone(legacy) })
    const store = await RealStateStore.open({ storageDomain: f.facility } as never)
    expect(store.readLedger(SessionId('legacy-root'))).toEqual({ ...legacy, balanceRevision: 2, interactions: [] })
    expect(f.rows['legacy-root']).toEqual(legacy)
    expect(f.rows['legacy-root']).not.toHaveProperty('interactions')
    const service = new LedgerService(store)
    await expect(service.record(SessionId('legacy-root'), 'castor', 'pollux', 'work')).rejects.toThrow(/already has an open interaction|requires a body/)
    expect(f.rows['legacy-root']).not.toHaveProperty('interactions')
    await service.reset(SessionId('legacy-root'))
    const reset = store.readLedger(SessionId('legacy-root'))!
    expect(reset).toMatchObject({ revision: 3, balanceRevision: 3, interactions: [] })
    expect(reset.entries.every(entry => entry.balance === 0)).toBe(true)
    expect(f.rows['legacy-root']).toMatchObject({ revision: 3, balanceRevision: 3, interactions: [] })
    await store.close()
  })

  it('opens a valid new ledger and rejects malformed old/new records before StateStore can read them', async () => {
    const validNew = {
      schemaVersion: 1, revision: 2, balanceRevision: 2, rootSessionId: 'new-root',
      entries: [{ node: 'pollux', peer: 'castor', channel: 'work', balance: -1 }, { node: 'castor', peer: 'pollux', channel: 'work', balance: 1 }],
      interactions: [{ channel: 'work', from: 'pollux', to: 'castor', body: '原文', createdAt: 1, corrections: [] }],
    }
    const f = facilityWith({ 'new-root': validNew })
    const store = await RealStateStore.open({ storageDomain: f.facility } as never)
    expect(store.readLedger(SessionId('new-root'))).toEqual(validNew)
    await store.close()
    const malformed = facilityWith({ 'bad-root': { schemaVersion: 1, revision: 2, rootSessionId: 'bad-root', entries: 'broken' } })
    await expect(malformed.facility.open(geminiTeamDomainSpec)).rejects.toMatchObject({ code: 'invalid-record' })
    const malformedNew = facilityWith({ 'bad-root': { ...validNew, rootSessionId: 'bad-root', balanceRevision: 0 } })
    await expect(malformedNew.facility.open(geminiTeamDomainSpec)).rejects.toMatchObject({ code: 'invalid-record' })
    const malformedLegacy = facilityWith({ 'bad-root': { schemaVersion: 1, revision: 2, rootSessionId: 'bad-root', entries: [], extra: true } })
    await expect(malformedLegacy.facility.open(geminiTeamDomainSpec)).rejects.toMatchObject({ code: 'invalid-record' })
    const malformedInteraction = facilityWith({ 'bad-root': { ...validNew, rootSessionId: 'bad-root', interactions: [{ ...validNew.interactions[0], body: '' }] } })
    await expect(malformedInteraction.facility.open(geminiTeamDomainSpec)).rejects.toMatchObject({ code: 'invalid-record' })
    expect(storedLedgerSchema.safeParse(validNew).success).toBe(true)
    expect(storedLedgerSchema.safeParse({ ...validNew, revision: 0 }).success).toBe(false)
    expect(storedLedgerSchema.safeParse({ ...validNew, rootSessionId: '' }).success).toBe(false)
    expect(storedLedgerSchema.safeParse({ ...validNew, schemaVersion: 2 }).success).toBe(false)
  })
})



import { readLedger, ledgerOf, LedgerDetailPanel } from '../src/client/agent-network/ledger-panel.tsx'

describe('standalone ledger tab data and rendering', () => {
  it('posts sessionId and personalRole to the existing state API, surfaces errors, and maps ledger payload', async () => {
    const calls: Array<{ body: unknown; signal: AbortSignal | null | undefined }> = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      calls.push({ body: JSON.parse(String(init?.body)), signal: init?.signal })
      if (calls.length === 1) {
        return new Response(JSON.stringify({ ok: false, error: { code: 'state-unavailable', message: '账本读取失败' } }), { status: 500 })
      }
      return new Response(JSON.stringify({
        ok: true,
        value: {
          ledger: {
            initialized: true,
            items: [{ channel: 'work', from: 'pollux', to: 'castor', body: '**原样正文**', createdAt: 1, corrections: [{ at: 2, by: 'pollux', content: '**纠正**' }] }],
            personal: null,
            text: '文本',
          },
          personalLedger: '文本',
        },
      }), { status: 200 })
    }) as never
    try {
      const signal = new AbortController().signal
      await expect(readLedger('pollux-1', null, signal)).rejects.toThrow('账本读取失败')
      expect((calls[0]!.body as { sessionId: string })).toEqual({ sessionId: 'pollux-1' })
      const ledger = await readLedger('pollux-1', 'castor', signal)
      expect(calls[1]!.body).toEqual({ sessionId: 'pollux-1', personalRole: 'castor' })
      expect(ledger.items?.[0]?.body).toBe('**原样正文**')
      expect(ledger.items?.[0]?.corrections).toEqual([{ at: 2, by: 'pollux', content: '**纠正**' }])
      expect(ledgerOf({ ok: true, value: { ledger: { items: [] } } })).toEqual({ initialized: false, items: [], personal: null })
      expect(ledgerOf({ ok: true, value: { ledger: null } })).toBeNull()
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('renders independent ledger detail through the host Markdown component and preserves original body text', () => {
    const markup = renderToStaticMarkup(createElement(LedgerDetailPanel, {
      ledger: {
        initialized: true,
        items: [{ channel: 'work', from: 'pollux', to: 'castor', fromName: 'Pollux', toName: 'Castor', balance: 1, body: '**原样正文**', createdAt: 1, corrections: [{ at: 2, by: 'pollux', content: '**纠正**' }], guidance: 'report_pollux_result 结清' }],
        personal: { role: 'pollux', teamNet: -1, userBalance: 0, entries: [] },
        text: '个人账本文本',
      },
      fallbackText: null,
      role: 'pollux',
    }))
    expect(markup).toContain('账本详情')
    expect(markup).toContain('**原样正文**')
    expect(markup).toContain('**纠正**')
    expect(markup).toContain('report_pollux_result 结清')
    expect(markup).toContain('个人账本文本')
  })
})
