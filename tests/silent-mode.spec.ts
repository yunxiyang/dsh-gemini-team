import { createElement } from 'react'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  SILENT_MODE_ROUTE,
  SilentModeStore,
  watchSilentMode,
} from '../src/host/silent-mode.ts'
import { readSilentMode, SilentModeToggle, writeSilentMode } from '../src/client/silent-mode.tsx'
import { agentNetworkStyles } from '../src/client/agent-network/style.ts'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
}))

function captureRoutes() {
  const routes = new Map<string, (request: Request) => Response | Promise<Response>>()
  const register = vi.fn((route: {
    path: string
    fetch: (request: Request) => Response | Promise<Response>
  }) => {
    routes.set(route.path, route.fetch)
    return () => undefined
  })
  const ctx = {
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

async function post(
  route: (request: Request) => Response | Promise<Response>,
  body: unknown,
): Promise<Response> {
  return route(new Request('http://localhost', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
}

describe('gemini pollux silent mode', () => {
  it('defaults off, toggles independently per session and resets with a new host store', async () => {
    const modes = new SilentModeStore()
    const { ctx, routes } = captureRoutes()
    watchSilentMode(ctx as never, modes)
    const route = routes.get(SILENT_MODE_ROUTE)!
    expect(await (await post(route, { sessionId: 'pollux-1' })).json()).toEqual({ ok: true, value: { enabled: false } })
    expect(await (await post(route, { sessionId: 'pollux-1', enabled: true })).json()).toEqual({ ok: true, value: { enabled: true } })
    expect(await (await post(route, { sessionId: 'pollux-2' })).json()).toEqual({ ok: true, value: { enabled: false } })
    expect(await (await post(route, { sessionId: 'pollux-1', enabled: false })).json()).toEqual({ ok: true, value: { enabled: false } })
    expect(await (await post(route, { sessionId: 'pollux-1', enabled: true })).json()).toEqual({ ok: true, value: { enabled: true } })
    expect(new SilentModeStore().isEnabled('pollux-1')).toBe(false)
    expect(modes.isEnabled('pollux-1')).toBe(true)
  })

  it('rejects malformed bodies, missing sessionId and nonboolean enabled without modifying state', async () => {
    const modes = new SilentModeStore()
    const { ctx, routes } = captureRoutes()
    watchSilentMode(ctx as never, modes)
    const route = routes.get(SILENT_MODE_ROUTE)!
    for (const [body, expected] of [
      [{}, 'missing sessionId'],
      [{ sessionId: '', enabled: true }, 'missing sessionId'],
      [{ sessionId: 'p', enabled: 'yes' }, 'enabled must be a boolean'],
      [{ sessionId: 'p', enabled: null }, 'enabled must be a boolean'],
    ] as const) {
      const response = await post(route, body)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ ok: false, error: { code: 'dsh-gemini-team/bad-request', message: expected } })
    }
    expect(modes.isEnabled('p')).toBe(false)
    const malformed = await route(new Request('http://localhost', { method: 'POST', body: '{' }))
    expect(await malformed.json()).toMatchObject({ ok: false, error: { code: 'dsh-gemini-team/bad-request', message: 'body is not JSON' } })
  })

  it('renders the standalone Gemini button only when enabled and has no side effects before ready state', () => {
    const hidden = renderToStaticMarkup(createElement(SilentModeToggle, { sessionId: 'pollux-1', enabled: false }))
    expect(hidden).toBe('')
    const markup = renderToStaticMarkup(createElement(SilentModeToggle, { sessionId: 'pollux-1', enabled: true }))
    expect(markup).toContain('gemini-silent-mode-button')
    expect(markup).toContain('aria-pressed="false"')
    expect(markup).toContain('aria-label="开启静默模式"')
    expect(markup).toContain('disabled=""')
    expect(agentNetworkStyles).toContain('.gemini-silent-mode-button')
    expect(agentNetworkStyles).toContain('order: -2;')
    expect(agentNetworkStyles).not.toContain('.atnet-silent-mode-button')
  })

  it('client POSTs only sessionId for reads and sessionId + boolean for writes', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as { sessionId: string; enabled?: boolean }
      return Response.json({ ok: true, value: { enabled: request.enabled ?? false } })
    })
    vi.stubGlobal('fetch', fetchMock)
    expect(await readSilentMode('pollux-1', new AbortController().signal)).toBe(false)
    expect(await writeSilentMode('pollux-1', true)).toBe(true)
    expect(fetchMock).toHaveBeenCalledWith('api/dsh-gemini-team/silent-mode', expect.objectContaining({ method: 'POST' }))
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ sessionId: 'pollux-1' })
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({ sessionId: 'pollux-1', enabled: true })
    vi.unstubAllGlobals()
  })
})
