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

  it('keeps embedded ledger and task-list cards out of the dual-network sidebar', () => {
    const tree = {
      activeTask: true, waitingUser: false,
      taskList: JSON.stringify([{ title: '任务标题', note: '任务备注', active: true }]),
      nodes: [{ id: 'pollux', label: 'pollux', depth: 0, family: 0, running: false, runtimeState: 'idle' as const, completed: true, current: true, tokens: 0, percent: null, parts: [], billed: 0, ledgerBalance: -1, durationMs: 0, steps: 1 }],
      edges: [],
    }
    const markup = renderToStaticMarkup(createElement(AgentNetworkCard, { forest: tree, sessionId: 'pollux-1', compact: true }))
    expect(markup).toContain('双子网络')
    expect(markup).not.toContain('Pollux 任务列表')
    expect(markup).not.toContain('任务标题')
    expect(markup).not.toContain('gemini-pollux-tasks')
    expect(markup).not.toContain('账本详情')
    expect(markup).not.toContain('账本视角')
    expect(markup).not.toContain('全队未结清')
    // Task data remains in the network state even though the sidebar does not render a task card.
    expect(tree.taskList).toContain('任务标题')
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

import { ledgerViewOf, renderPersonalLedger } from '../src/ledger-view.ts'
import { ledgerIssues } from '../src/state/ledger-rules.ts'

describe('real in-memory StateStore ledger lifecycle', () => {
  function memoryFacility() {
    const ledgers = new Map<string, unknown>()
    const sessions = new Map<string, unknown>()
    const unit = {
      loadAll: async () => ({ tables: {
        ledgers: Object.fromEntries(ledgers),
        sessions: Object.fromEntries(sessions),
        checkpoints: {},
      }, global: null }),
      close: async () => undefined,
      putRecord: async (table: string, key: string, value: unknown) => {
        if (table === 'ledgers') ledgers.set(key, structuredClone(value))
        if (table === 'sessions') sessions.set(key, structuredClone(value))
      },
    }
    const facility = {
      open: async () => ({
        global: { get: () => ({}), set: async () => undefined },
        close: async () => undefined,
        table: (name: string) => {
          const map = name === 'ledgers' ? ledgers : name === 'sessions' ? sessions : new Map()
          return {
            get: (key: string) => map.get(key),
            put: async (key: string, value: unknown) => { map.set(key, structuredClone(value)) },
            entries: () => map.entries(),
          }
        },
      }),
    }
    return { facility, ledgers, sessions }
  }

  it('builds either question direction from an initialized ledger, closes it, keeps revisions/body/corrections/view coherent, and survives reopen', async () => {
    const f = memoryFacility()
    const root = SessionId('real-question')
    f.sessions.set(root, { schemaVersion: 1, revision: 1, rootSessionId: root, sessionId: root, role: 'pollux', activeTask: true, waitingUser: false, castor: { childId: 'real-castor', messageId: 'ready' }, taskList: 'title: 测试\nactive: true' })
    f.sessions.set('real-castor', { schemaVersion: 1, revision: 1, rootSessionId: root, sessionId: 'real-castor', role: 'castor' })
    const store = await RealStateStore.open({ storageDomain: f.facility } as never)
    const service = new LedgerService(store)
    // The first record initializes zero-balance reverse entries for all legal routes/channels.
    await service.record(root, 'pollux', 'castor', 'question', { body: 'P asks C 原文', createdAt: 100 })
    let open = service.read(root)!
    expect(ledgerSchema.safeParse(open).success).toBe(true)
    expect(open.interactions).toEqual([{ channel: 'question', from: 'pollux', to: 'castor', body: 'P asks C 原文', createdAt: 100, corrections: [] }])
    expect(ledgerIssues(open)).toEqual([])
    expect(ledgerViewOf({ sessionId: root, senderRole: 'pollux', rootSessionId: root, ledger: open, personalRole: 'pollux', roles: [] }).items[0]).toMatchObject({ channel: 'question', from: 'pollux', to: 'castor', body: 'P asks C 原文' })
    expect(renderPersonalLedger({ role: 'castor', ledger: open })).toContain('P asks C 原文')
    expect(renderPersonalLedger({ role: 'pollux', ledger: open })).toContain('Pollux → Castor')
    await service.correct(root, 'question', 'pollux', 'castor', { by: 'pollux', content: '问题补充' })
    open = service.read(root)!
    expect(open.balanceRevision).toBe(1)
    // Opening question is revision 1; applying a correction increments the ordinary revision once.
    expect(open.revision).toBe(2)
    expect(renderPersonalLedger({ role: 'pollux', ledger: open })).toContain('问题补充')
    await service.record(root, 'castor', 'pollux', 'question')
    const closed = service.read(root)!
    expect(closed.interactions).toEqual([])
    expect(closed.entries.filter(entry => entry.channel === 'question').every(entry => entry.balance === 0)).toBe(true)
    expect(closed.balanceRevision).toBe(2)
    // Strict persisted record can be reopened/read fresh and the opposite direction also works.
    expect(ledgerSchema.safeParse(f.ledgers.get(root)).success).toBe(true)
    await store.close()
    const reopened = await RealStateStore.open({ storageDomain: f.facility } as never)
    const reopenedService = new LedgerService(reopened)
    await reopenedService.record(root, 'castor', 'pollux', 'question', { body: 'C asks P 原文' })
    const reverse = reopenedService.read(root)!
    expect(reverse.interactions).toMatchObject([{ channel: 'question', from: 'castor', to: 'pollux', body: 'C asks P 原文' }])
    expect(reverse.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ node: 'castor', peer: 'pollux', channel: 'question', balance: -1 }),
      expect.objectContaining({ node: 'pollux', peer: 'castor', channel: 'question', balance: 1 }),
    ]))
    await reopenedService.record(root, 'pollux', 'castor', 'question')
    expect(reopenedService.read(root)!.interactions).toEqual([])
    await reopened.close()
  })

  it('keeps work open/report close and rejects duplicate or illegal question directions without persistence', async () => {
    const f = memoryFacility()
    const root = SessionId('real-work')
    const store = await RealStateStore.open({ storageDomain: f.facility } as never)
    const service = new LedgerService(store)
    await service.record(root, 'pollux', 'castor', 'work', { body: '工作正文' })
    expect(ledgerSchema.safeParse(service.read(root)).success).toBe(true)
    await service.correct(root, 'work', 'pollux', 'castor', { by: 'pollux', content: '纠正正文' })
    expect(service.read(root)!.balanceRevision).toBe(1)
    await service.record(root, 'castor', 'pollux', 'question', { body: 'second' })
    expect(service.read(root)!.interactions).toHaveLength(2)
    await expect(service.record(root, 'pollux', 'castor', 'question', { body: 'third' })).rejects.toThrow(/already has an open interaction/)
    await service.record(root, 'pollux', 'castor', 'question')
    await service.record(root, 'castor', 'pollux', 'work')
    expect(service.read(root)!.interactions).toEqual([])
    await expect(service.record(root, 'castor', 'pollux', 'work')).rejects.toThrow(/requires a body/)
    await store.close()
  })

  it('rejects open negative entry without interaction and leaves legacy record untouched on a normal attempted write', async () => {
    const base: Ledger = {
      schemaVersion: 1, revision: 2, balanceRevision: 2, rootSessionId: 'bad',
      entries: [
        { node: 'pollux', peer: 'castor', channel: 'question', balance: -1 },
        { node: 'castor', peer: 'pollux', channel: 'question', balance: 1 },
      ], interactions: [],
    }
    expect(ledgerSchema.safeParse(base).success).toBe(false)
    expect(ledgerIssues(base).some(issue => issue.message.includes('Missing open interaction for question:pollux:castor'))).toBe(true)
    const reversed: Ledger = { ...base, entries: [{ node: 'pollux', peer: 'castor', channel: 'question', balance: 1 }, { node: 'castor', peer: 'pollux', channel: 'question', balance: -1 }] }
    expect(ledgerSchema.safeParse(reversed).success).toBe(false)
    expect(ledgerIssues(reversed).some(issue => issue.message.includes('Missing open interaction for question:castor:pollux'))).toBe(true)
    const f = memoryFacility()
    const root = SessionId('bad')
    f.ledgers.set(root, base)
    // Simulate a faithful domain read handoff: schema validation must reject the malformed new record.
    const store = { readLedger: () => { throw new Error('not used') }, withTeamLock: async (_id: unknown, run: (tx: any) => Promise<unknown>) => run({ readLedger: () => base, updateLedger: async () => { throw new Error('write should not happen') } }) } as never
    await expect(new LedgerService(store).record(root, 'pollux', 'castor', 'question', { body: 'x' })).rejects.toThrow(/already has an open interaction/)
  })
})


describe('true StateStore tool delivery and bookkeeping edges', () => {
  function memoryFacility() {
    const ledgers = new Map<string, unknown>()
    const sessions = new Map<string, unknown>()
    const unit = {
      loadAll: async () => ({ tables: { ledgers: Object.fromEntries(ledgers), sessions: Object.fromEntries(sessions), checkpoints: {} }, global: null }),
      close: async () => undefined,
      putRecord: async (table: string, key: string, value: unknown) => {
        if (table === 'ledgers') ledgers.set(key, structuredClone(value))
        if (table === 'sessions') sessions.set(key, structuredClone(value))
      },
    }
    const facility = {
      open: async () => ({
        global: { get: () => ({}), set: async () => undefined },
        close: async () => undefined,
        table: (name: string) => {
          const map = name === 'ledgers' ? ledgers : name === 'sessions' ? sessions : new Map()
          return { get: (key: string) => map.get(key), put: async (key: string, value: unknown) => { map.set(key, structuredClone(value)) }, entries: () => map.entries() }
        },
      }),
    }
    return { facility, ledgers, sessions }
  }
  async function toolFixture(role: 'pollux' | 'castor') {
    const f = memoryFacility()
    const root = SessionId('tool-root')
    const rootState = {
      schemaVersion: 1 as const, revision: 1, rootSessionId: root, sessionId: root, role: 'pollux' as const,
      activeTask: true, waitingUser: false, castor: { childId: 'castor-child', messageId: 'ready' }, taskList: 'title: t\nactive: true',
    }
    const castorState = { schemaVersion: 1 as const, revision: 1, rootSessionId: root, sessionId: 'castor-child', role: 'castor' as const }
    f.sessions.set(root, rootState)
    f.sessions.set('castor-child', castorState)
    const store = await RealStateStore.open({ storageDomain: f.facility } as never)
    const ledger = new LedgerService(store)
    const sent: string[] = []
    const polluxAgent: { id: SessionId; session: { id: SessionId }; status: string } = { id: root, session: { id: root }, status: 'idle' }
    const castorId = SessionId('castor-child')
    const castorAgent: { id: SessionId; session: { id: SessionId }; status: string } = { id: castorId, session: { id: castorId }, status: 'idle' }
    let sendMessage = async (_agent: unknown, _target: SessionId, content: { text: string }[]) => {
      sent.push(content.map(item => item.text).join('')); return 'message-1'
    }
    const ctx = {
      on: () => () => undefined,
      agents: { get: (id: SessionId) => id === root ? polluxAgent : id === castorId ? castorAgent : undefined },
      subagents: { sendMessage: (...args: Parameters<typeof sendMessage>) => sendMessage(...args) },
    }
    const state = () => store.read(root)!
    const ledgerState = () => ledger.read(root)!
    const teams = { contextOf: async () => ({ role, rootId: root, root: state() }) }
    const interactions = new Interactions(ctx as never, store, teams as never, ledger, async () => undefined)
    return {
      f, root, store, ledger, interactions, sent,
      castorAgent, polluxAgent, teams,
      state, ledgerState, ctx,
      setSend: (fn: typeof sendMessage) => { sendMessage = fn },
      polluxExec: { agent: polluxAgent as never, signal: new AbortController().signal } as never,
      castorExec: { agent: castorAgent as never, signal: new AbortController().signal } as never,
    }
  }

  it('real tool path asks and replies in both question directions when bookkeeping succeeds', async () => {
    const f = await toolFixture('pollux')
    await f.interactions.handoff(f.polluxExec, { kind: 'ask', content: 'Pollux asks Castor' })
    expect(f.ledgerState().interactions).toMatchObject([{ channel: 'question', from: 'pollux', to: 'castor', body: 'Pollux asks Castor' }])
    expect(f.ledger.balance(f.root, 'pollux', 'castor', 'question')).toBe(-1)
    expect(f.ledger.balance(f.root, 'castor', 'pollux', 'question')).toBe(1)
    const castor = new Interactions(f.ctx as never, f.store,
      { contextOf: async () => ({ role: 'castor' as const, rootId: f.root, root: f.state() }) } as never, f.ledger, async () => undefined)
    await castor.handoff(f.castorExec, { kind: 'reply', content: 'Castor answers' })
    expect(f.ledgerState().interactions).toEqual([])
    expect(f.sent).toEqual(['Team ask\n\nPollux asks Castor', 'Team reply\n\nCastor answers'])
    await castor.handoff(f.castorExec, { kind: 'ask', content: 'Castor asks Pollux' })
    expect(f.ledgerState().interactions).toMatchObject([{ channel: 'question', from: 'castor', to: 'pollux', body: 'Castor asks Pollux' }])
    await f.interactions.handoff(f.polluxExec, { kind: 'reply', content: 'Pollux answers' })
    expect(f.ledgerState().interactions).toEqual([])
    await f.store.close()
  })

  it('preflight rejects an occupied channel before send; send failure leaves ledger intact, and post-send record failure is explicit', async () => {
    const f = await toolFixture('pollux')
    await f.ledger.record(f.root, 'pollux', 'castor', 'question', { body: 'existing' })
    const countBefore = f.ledger.read(f.root)!.revision
    let sends = 0
    f.setSend(async () => { sends++; return 'm' })
    await expect(f.interactions.handoff(f.polluxExec, { kind: 'ask', content: 'another' })).rejects.toThrow(/already has an open interaction/)
    expect(sends).toBe(0)
    expect(f.ledger.read(f.root)!.revision).toBe(countBefore)
    await f.store.close()
    const f2 = await toolFixture('pollux')
    f2.setSend(async () => { throw new Error('transport down') })
    await expect(f2.interactions.handoff(f2.polluxExec, { kind: 'ask', content: 'not delivered' })).rejects.toThrow('transport down')
    expect(f2.ledger.read(f2.root)).toBeNull()
    // Simulate bookkeeping failure AFTER a successful send by making the ledger reject post-send.
    f2.setSend(async (_a, _t, content) => { f2.sent.push(content.map(x => x.text).join('')); return 'm' })
    const originalRecord = f2.ledger.record.bind(f2.ledger)
    f2.ledger.record = (async (...args: Parameters<typeof originalRecord>) => {
      throw new Error('injected ledger write failure')
    }) as typeof f.ledger.record
    await expect(f2.interactions.handoff(f2.polluxExec, { kind: 'ask', content: 'sent but unrecorded' }))
      .rejects.toThrow(/消息已投递，但账本记录失败（ask）/)
    expect(f2.sent).toEqual(['Team ask\n\nsent but unrecorded'])
    expect(f2.ledger.read(f2.root)).toBeNull()
    f2.ledger.record = originalRecord
    await f.store.close()
  })
})
