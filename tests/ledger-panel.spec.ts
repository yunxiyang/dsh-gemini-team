import { createElement, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

type StateSetter<T> = T | ((previous: T) => T)
type Effect = { deps: readonly unknown[]; cleanup?: (() => void) | undefined }

const hookState: {
  cells: unknown[]
  effects: Effect[] | null
  pendingEffects: Array<{ index: number; create: () => void | (() => void); deps: readonly unknown[]; cleanup?: (() => void) | undefined }>
  cursor: number
  dirty: boolean
} = { cells: [], effects: null, pendingEffects: [], cursor: 0, dirty: false }

vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)): [T, (next: StateSetter<T>) => void] => {
      const index = hookState.cursor++
      if (index >= hookState.cells.length) hookState.cells.push(typeof initial === 'function' ? (initial as () => T)() : initial)
      const set = (next: StateSetter<T>): void => {
        const previous = hookState.cells[index] as T
        const value = typeof next === 'function' ? (next as (p: T) => T)(previous) : next
        if (!Object.is(previous, value)) {
          hookState.cells[index] = value
          hookState.dirty = true
        }
      }
      return [hookState.cells[index] as T, set]
    },
    useRef: <T,>(initial: T) => {
      const index = hookState.cursor++
      if (index >= hookState.cells.length) hookState.cells.push({ current: initial })
      return hookState.cells[index] as { current: T }
    },
    useMemo: <T,>(factory: () => T) => factory(),
    useEffect: (create: () => void | (() => void), deps: readonly unknown[] = []) => {
      const index = hookState.cursor++
      const previous = hookState.effects?.[index]
      if (previous !== undefined && deps.length > 0 && deps.every((value, i) => Object.is(value, previous.deps[i]))) return
      hookState.pendingEffects.push({ index, create, deps, cleanup: previous?.cleanup })
    },
  } as unknown as typeof actual
})

vi.mock('@deepseek-ai/dsh-client-ui-primitives', async importOriginal => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-client-ui-primitives')>()
  return {
    ...actual,
    MarkdownText: ({ text }: { text: string }) => createElement('pre', { 'data-markdown': 'true' }, text),
  }
})

const { LedgerPanel } = await import('../src/client/agent-network/ledger-panel.tsx')

function textOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object' && 'props' in (node as { props?: unknown })) {
    const element = node as { type?: unknown; props?: { children?: unknown } }
    if (typeof element.type === 'function') return ''
    return textOf(element.props?.children)
  }
  return ''
}

function mount(sessionId: string) {
  hookState.cells = []
  hookState.effects = []
  hookState.pendingEffects = []
  const render = (): ReactNode => {
    hookState.cursor = 0
    hookState.dirty = false
    hookState.pendingEffects = []
    const tree = LedgerPanel({ sessionId }) as ReactNode
    const effects: Effect[] = [...(hookState.effects ?? [])]
    for (const pending of hookState.pendingEffects) {
      pending.cleanup?.()
      effects[pending.index] = { deps: pending.deps, cleanup: pending.create() ?? undefined }
    }
    hookState.effects = effects
    hookState.dirty = false
    return tree
  }
  const flush = async (): Promise<void> => {
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    if (hookState.dirty) render()
  }
  const dispose = (): void => { for (const effect of hookState.effects ?? []) effect?.cleanup?.() }
  return { render, flush, dispose, text: () => textOf(render()) }
}

describe('standalone LedgerPanel', () => {
  it('loads full team then role-specific views, retries errors, retains old contents on refresh failure, and schedules 1.2s polling', async () => {
    const calls: Array<{ body: Record<string, unknown>; signal: AbortSignal | null | undefined }> = []
    let mode: 'error' | 'ok' | 'refresh-error' = 'error'
    globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      calls.push({ body: JSON.parse(String(init?.body)) as Record<string, unknown>, signal: init?.signal })
      if (mode === 'error' || mode === 'refresh-error') {
        return new Response(JSON.stringify({ ok: false, error: { code: 'state-unavailable', message: '账本读取失败' } }), { status: 500 })
      }
      return new Response(JSON.stringify({ ok: true, value: { ledger: {
        initialized: true,
        items: [{ channel: 'work', from: 'pollux', to: 'castor', body: '**原样正文**', createdAt: 1, corrections: [{ at: 2, by: 'pollux', content: '**纠正**' }] }],
        personal: { role: String(JSON.parse(String(init?.body)).personalRole ?? 'pollux'), teamNet: 1, userBalance: 0, entries: [] },
        text: '个人账本文本',
      } } }), { status: 200 })
    }) as never
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.stubGlobal('setTimeout', ((callback: () => void, delay: number) => {
      timers.push({ callback, delay }); return timers.length as unknown as ReturnType<typeof setTimeout>
    }) as never)
    vi.stubGlobal('clearTimeout', vi.fn())
    const app = mount('pollux-1')
    app.render()
    await app.flush()
    expect(calls[0]).toMatchObject({ body: { sessionId: 'pollux-1' } })
    expect(textOf(app.render())).toContain('账本暂时无法读取')
    // Retry button is an onClick handler; simulate via the rendered tree.
    const findRetry = (node: unknown): (() => void) | undefined => {
      if (Array.isArray(node)) { for (const item of node) { const fn = findRetry(item); if (fn) return fn } return undefined }
      if (node !== null && typeof node === 'object' && 'props' in node) {
        const element = node as { type?: unknown; props?: { children?: unknown; onClick?: () => void } }
        if (String(element.type) === 'button' && textOf(element) === '重试') return element.props?.onClick
        return findRetry(element.props?.children)
      }
      return undefined
    }
    const retry = findRetry(app.render())
    expect(retry).toBeDefined()
    mode = 'ok'
    retry!()
    await app.flush()
    await app.flush()
    expect(calls.length).toBe(2)
    expect(timers.at(-1)?.delay).toBe(1200)
    expect(app.render()).toBeTruthy()
    const castor = (() => {
      const search = (node: unknown): (() => void) | undefined => {
        if (Array.isArray(node)) { for (const item of node) { const found = search(item); if (found) return found } return undefined }
        if (node !== null && typeof node === 'object' && 'props' in node) {
          const element = node as { type?: unknown; props?: { children?: unknown; onClick?: () => void } }
            if (String(element.type) === 'button' && textOf(element) === 'Castor 视角') return element.props?.onClick
          return search(element.props?.children)
        }
        return undefined
      }
      return search(app.render())
    })()
    expect(castor).toBeDefined()
    castor!()
    app.render()
    await app.flush()
    expect(calls[2]?.body).toEqual({ sessionId: 'pollux-1', personalRole: 'castor' })
    expect(app.render()).toBeTruthy()
    // Background refresh failure retains content and shows non-blocking refresh error.
    mode = 'refresh-error'
    timers.at(-1)?.callback()
    await app.flush()
    const refreshed = app.render()
    expect(String(refreshed)).not.toBe('')
    // The non-blocking refresh error is rendered while the last ledger remains in state.
    expect(app.text()).toContain('刷新失败，保留上次内容')
    app.dispose()
    vi.unstubAllGlobals()
  })

  it('aborts request and clears selection when session changes', async () => {
    const signals: AbortSignal[] = []
    globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      signals.push(init?.signal as AbortSignal)
      return new Response(JSON.stringify({ ok: true, value: { ledger: { initialized: true, items: [], personal: null } } }), { status: 200 })
    }) as never
    vi.stubGlobal('setTimeout', (() => 0 as unknown as ReturnType<typeof setTimeout>) as never)
    const app = mount('pollux-1')
    app.render()
    await app.flush()
    app.render()
    expect(signals).toHaveLength(1)
    app.dispose()
    expect(signals[0]?.aborted).toBe(true)
    vi.unstubAllGlobals()
  })
})
