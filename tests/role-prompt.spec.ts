import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { ROLE_PROMPT_ROUTE, watchRolePrompt } from '../src/host/role-prompt.ts'
import { installRole, roleInstructionFor, roleInstructions } from '../src/roles.ts'
import {
  ROLE_PROMPT_VIEW_ID,
  LEDGER_VIEW_ID,
  clearRolePromptDraft,
  installRolePromptView,
  readRolePromptDraft,
  writeRolePromptDraft,
  type RolePromptClientContext,
} from '../src/client/role-prompt.tsx'
import type { PolluxSnapshot, RolePromptOverrides, Snapshot } from '../src/state/schema.ts'
import { StateStore } from '../src/state/store.ts'

type State = Snapshot

function polluxState(rootId = 'pollux-1', childId = 'castor-1'): PolluxSnapshot {
  return {
    schemaVersion: 1,
    revision: 1,
    rootSessionId: rootId,
    sessionId: rootId,
    role: 'pollux',
    activeTask: false,
    waitingUser: false,
    castor: { childId, messageId: 'ready' },
  }
}

function castorState(rootId = 'pollux-1', sessionId = 'castor-1'): State {
  return {
    schemaVersion: 1,
    revision: 1,
    rootSessionId: rootId,
    sessionId,
    role: 'castor',
  }
}

function stateStore(initial: readonly [string, State][]) {
  const states = new Map(initial.map(([id, state]) => [SessionId(id), state]))
  let rolePromptOverrides: RolePromptOverrides = {}
  const store = {
    async readStored(id: SessionId) {
      return states.get(id) ?? null
    },
    rolePromptOverrides: () => rolePromptOverrides,
    async updateRolePrompt(role: keyof RolePromptOverrides, prompt: string | null) {
      const next = { ...rolePromptOverrides }
      if (prompt === null) delete next[role]
      else next[role] = prompt
      rolePromptOverrides = next
      return next
    },
  }
  return { store, states, rolePromptOverrides: () => rolePromptOverrides }
}

function captureRoutes(agent: { status: string } | undefined = undefined) {
  const routes = new Map<string, (request: Request) => Response | Promise<Response>>()
  const register = vi.fn((route: {
    path: string
    fetch: (request: Request) => Response | Promise<Response>
  }) => {
    routes.set(route.path, route.fetch)
    return () => undefined
  })
  const ctx = {
    agents: { get: () => agent },
    inject: (
      _names: readonly string[],
      callback: (injected: {
        get(name: string): unknown
        effect(setup: () => () => void): () => void
      }) => void,
    ) => callback({
      get: name => name === 'connection' ? { fetch: { register } } : undefined,
      effect: (setup: () => () => void) => setup(),
    }),
  }
  return { ctx, routes }
}

async function post(route: (request: Request) => Response | Promise<Response>, body: unknown) {
  return route(new Request('http://localhost', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
}

describe('role prompt host API', () => {
  it('reads and updates the current role prompt', async () => {
    const { store, rolePromptOverrides } = stateStore([
      ['pollux-1', polluxState()],
      ['castor-1', castorState()],
    ])
    const { ctx, routes } = captureRoutes()
    watchRolePrompt(ctx as never, store as never)
    const route = routes.get(ROLE_PROMPT_ROUTE)!

    const initial = await post(route, { sessionId: 'pollux-1' })
    expect(await initial.json()).toEqual({
      ok: true,
      value: {
        role: 'pollux',
        prompt: roleInstructions.pollux,
        defaultPrompt: roleInstructions.pollux,
        customized: false,
      },
    })

    const saved = await post(route, { sessionId: 'pollux-1', prompt: 'custom pollux' })
    expect(await saved.json()).toMatchObject({
      ok: true,
      value: { role: 'pollux', prompt: 'custom pollux', customized: true },
    })
    expect(rolePromptOverrides()).toEqual({ pollux: 'custom pollux' })

    const reset = await post(route, { sessionId: 'pollux-1', prompt: null })
    expect(await reset.json()).toMatchObject({
      ok: true,
      value: { role: 'pollux', prompt: roleInstructions.pollux, customized: false },
    })
    expect(rolePromptOverrides()).toEqual({})
  })

  it('shares role overrides across all Pollux and Castor sessions', async () => {
    const { store } = stateStore([
      ['pollux-1', polluxState()],
      ['castor-1', castorState()],
      ['pollux-2', polluxState('pollux-2', 'castor-2')],
      ['castor-2', castorState('pollux-2', 'castor-2')],
    ])
    const { ctx, routes } = captureRoutes()
    watchRolePrompt(ctx as never, store as never)
    const route = routes.get(ROLE_PROMPT_ROUTE)!

    const polluxSaved = await post(route, {
      sessionId: 'pollux-1',
      prompt: 'shared pollux',
    })
    expect(await polluxSaved.json()).toMatchObject({
      ok: true,
      value: { role: 'pollux', prompt: 'shared pollux', customized: true },
    })
    const otherPollux = await post(route, { sessionId: 'pollux-2' })
    expect(await otherPollux.json()).toMatchObject({
      ok: true,
      value: { role: 'pollux', prompt: 'shared pollux', customized: true },
    })

    const castorSaved = await post(route, {
      sessionId: 'castor-1',
      prompt: 'shared castor',
    })
    expect(await castorSaved.json()).toMatchObject({
      ok: true,
      value: { role: 'castor', prompt: 'shared castor', customized: true },
    })
    const otherCastor = await post(route, { sessionId: 'castor-2' })
    expect(await otherCastor.json()).toMatchObject({
      ok: true,
      value: { role: 'castor', prompt: 'shared castor', customized: true },
    })

    const polluxStillIndependent = await post(route, { sessionId: 'pollux-2' })
    expect(await polluxStillIndependent.json()).toMatchObject({
      ok: true,
      value: { role: 'pollux', prompt: 'shared pollux', customized: true },
    })
  })

  it('refuses a prompt change while the session Agent is running', async () => {
    const { store, rolePromptOverrides } = stateStore([
      ['pollux-1', polluxState()],
      ['castor-1', castorState()],
    ])
    const { ctx, routes } = captureRoutes({ status: 'running' })
    watchRolePrompt(ctx as never, store as never)

    const response = await post(routes.get(ROLE_PROMPT_ROUTE)!, {
      sessionId: 'pollux-1',
      prompt: 'custom',
    })
    expect(await response.json()).toMatchObject({
      ok: false,
      error: {
        code: 'dsh-gemini-team/prompt-busy',
        message: '当前 Agent 正在运行；本轮结束后再修改提示词',
      },
    })
    expect(rolePromptOverrides()).toEqual({})
  })
})

describe('global role prompt storage', () => {
  it('serializes concurrent role updates without losing either role', async () => {
    let value: RolePromptOverrides = {}
    const global = {
      get: () => value,
      set: async (next: RolePromptOverrides) => {
        await new Promise(resolve => setTimeout(resolve, 5))
        value = next
      },
    }
    const store = await StateStore.open({
      storageDomain: {
        open: async () => ({
          global,
          table: () => ({}),
        }),
      },
    } as never)

    await Promise.all([
      store.updateRolePrompt('pollux', 'global pollux'),
      store.updateRolePrompt('castor', 'global castor'),
    ])

    expect(store.rolePromptOverrides()).toEqual({
      pollux: 'global pollux',
      castor: 'global castor',
    })
  })
})

function observable<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set: (next: T) => {
      value = next
      for (const listener of [...listeners]) listener()
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

interface ProjectionObservable {
  getSnapshot(): unknown
  subscribe(listener: () => void): () => void
}

describe('dynamic conversation view registration', () => {
  it('registers only for Pollux and Castor sessions', () => {
    const pollux = observable('pollux')
    const castor = observable('castor')
    const standard = observable('standard')
    const bind = (key: string, projection: ProjectionObservable) => ({
      key,
      keyedHooks: {
        projection: (name: string) => name === 'agentPreset' ? projection : undefined,
      },
    })
    const current = observable(bind('pollux-1', pollux))
    const registrations: Array<{ active: boolean; id: string; order: number; label: unknown }> = []
    const injected: Array<{ active: boolean }> = []
    const ctx: RolePromptClientContext = {
      uiSession: { adapter: { current } },
      slots: {
        inject: (_name, setup) => {
          const entry = { active: true }
          injected.push(entry)
          const dispose = setup()
          return () => {
            if (!entry.active) return
            entry.active = false
            dispose()
          }
        },
        register: (options) => {
          const entry = { active: true, id: options.id, order: options.order, label: options.label }
          registrations.push(entry)
          return () => { entry.active = false }
        },
      },
    }

    const dispose = installRolePromptView(ctx)
    expect(registrations).toHaveLength(2)
    expect(registrations[0]).toMatchObject({
      active: true,
      id: ROLE_PROMPT_VIEW_ID,
      order: 40,
      label: '提示词',
    })
    expect(registrations[1]).toMatchObject({
      active: true,
      id: LEDGER_VIEW_ID,
      order: 41,
      label: '账本',
    })

    pollux.set('standard')
    expect(injected[0]?.active).toBe(false)
    expect(injected[1]?.active).toBe(false)

    pollux.set('pollux')
    expect(registrations).toHaveLength(4)
    expect(registrations[2]?.active).toBe(true)
    expect(registrations[3]?.active).toBe(true)

    current.set(bind('castor-1', castor))
    expect(registrations[2]?.active).toBe(true)
    expect(registrations[3]?.active).toBe(true)

    current.set(bind('standard-1', standard))
    expect(registrations[2]?.active).toBe(false)
    expect(registrations[3]?.active).toBe(false)

    current.set(bind('castor-1', castor))
    expect(registrations).toHaveLength(6)
    expect(registrations[4]?.id).toBe(ROLE_PROMPT_VIEW_ID)
    expect(registrations[5]?.id).toBe(LEDGER_VIEW_ID)

    dispose()
    expect(registrations[4]?.active).toBe(false)
    expect(registrations[5]?.active).toBe(false)
  })
})

describe('role prompt provider', () => {
  it('resolves the current instruction on each system-prompt assembly', () => {
    let provider: string | (() => string) | undefined
    const section = vi.fn((value: { text: string | (() => string) }) => {
      provider = value.text
      return () => undefined
    })
    const agent = {
      ctx: {
        tools: { restrict: () => () => undefined },
        systemPrompt: { section },
      },
    }
    let instruction = 'first'
    const dispose = installRole(agent as never, 'pollux', () => instruction)
    expect(typeof provider).toBe('function')
    expect((provider as () => string)()).toBe('first')
    instruction = 'second'
    expect((provider as () => string)()).toBe('second')
    dispose()
  })

  it('uses the global override for only its role', () => {
    expect(roleInstructionFor({ pollux: 'custom pollux' }, 'pollux')).toBe('custom pollux')
    expect(roleInstructionFor({ pollux: 'custom pollux' }, 'castor')).toBe(roleInstructions.castor)
  })
})

describe('role prompt local draft', () => {
  it('round-trips global drafts per role', () => {
    const values = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) },
      removeItem: (key: string) => { values.delete(key) },
    })

    expect(writeRolePromptDraft('pollux', 'draft pollux')).toBeNull()
    expect(writeRolePromptDraft('castor', 'draft castor')).toBeNull()
    expect(readRolePromptDraft('pollux')).toBe('draft pollux')
    expect(readRolePromptDraft('castor')).toBe('draft castor')

    clearRolePromptDraft('pollux')
    expect(readRolePromptDraft('pollux')).toBeNull()
    expect(readRolePromptDraft('castor')).toBe('draft castor')
  })
})
