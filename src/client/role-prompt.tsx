import { useEffect, useState, type ReactNode } from 'react'
import { LedgerPanel } from './agent-network/ledger-panel.tsx'

const ROLE_PROMPT_ROUTE = 'api/dsh-gemini-team/role-prompt'
const ROLE_PROMPT_DRAFT_PREFIX = 'dsh.gemini-team.role-prompt.draft.'

export const ROLE_PROMPT_VIEW_ID = 'gemini-team-role-prompt'
export const LEDGER_VIEW_ID = 'gemini-team-ledger'

interface RolePromptValue {
  readonly role: RolePromptRole
  readonly prompt: string
  readonly defaultPrompt: string
  readonly customized: boolean
}

export type RolePromptRole = 'pollux' | 'castor'

type RolePromptViewMode = 'default' | 'current' | 'draft'

interface RolePromptProjection {
  getSnapshot(): unknown
  subscribe(listener: () => void): () => void
}

interface RolePromptBinding {
  readonly key: string | undefined
  readonly keyedHooks: {
    readonly projection?: (key: string) => RolePromptProjection | undefined
  }
}

export interface RolePromptClientContext {
  readonly slots: {
    inject(
      name: 'conversation.view',
      setup: () => () => void,
    ): () => void
    register(
      options: {
        name: 'conversation.view'
        id: string
        order: number
        label: string | (() => string)
      },
      component: (props: { sessionId: string }) => ReactNode,
    ): () => void
  }
  readonly uiSession: {
    readonly adapter: {
      readonly current: {
        getSnapshot(): RolePromptBinding
        subscribe(listener: () => void): () => void
      }
    }
  }
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function rolePromptValueOf(value: unknown): RolePromptValue {
  const root = recordOf(value)
  if (root?.ok !== true) {
    const error = recordOf(root?.error)
    throw new Error(typeof error?.message === 'string' ? error.message : '提示词请求失败')
  }
  const payload = recordOf(root.value)
  if ((payload?.role !== 'pollux' && payload?.role !== 'castor')
    || typeof payload.prompt !== 'string'
    || typeof payload.defaultPrompt !== 'string'
    || typeof payload.customized !== 'boolean') {
    throw new Error('提示词响应格式无效')
  }
  return {
    role: payload.role,
    prompt: payload.prompt,
    defaultPrompt: payload.defaultPrompt,
    customized: payload.customized,
  }
}

async function jsonPost(body: unknown): Promise<unknown> {
  const response = await fetch(ROLE_PROMPT_ROUTE, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const value: unknown = await response.json()
  if (!response.ok) {
    const root = recordOf(value)
    const error = recordOf(root?.error)
    throw new Error(typeof error?.message === 'string' ? error.message : `提示词请求失败：${response.status}`)
  }
  return value
}

function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

function rolePromptDraftKey(role: RolePromptRole): string {
  return `${ROLE_PROMPT_DRAFT_PREFIX}${role}`
}

export function readRolePromptDraft(role: RolePromptRole): string | null {
  try {
    return typeof localStorage === 'undefined'
      ? null
      : localStorage.getItem(rolePromptDraftKey(role))
  } catch {
    return null
  }
}

export function writeRolePromptDraft(role: RolePromptRole, text: string): string | null {
  try {
    if (typeof localStorage === 'undefined') return '草稿存储不可用'
    localStorage.setItem(rolePromptDraftKey(role), text)
    return null
  } catch (reason) {
    return `草稿保存失败：${errorText(reason)}`
  }
}

export function clearRolePromptDraft(role: RolePromptRole): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(rolePromptDraftKey(role))
  } catch {
    // The prompt is already durable on the Host; a local cleanup failure only keeps a stale draft.
  }
}

export function RolePromptView({ sessionId }: { readonly sessionId: string }): ReactNode {
  const [value, setValue] = useState<RolePromptValue | null>(null)
  const [draft, setDraft] = useState('')
  const [mode, setMode] = useState<RolePromptViewMode>('current')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let active = true
    setValue(null)
    setDraft('')
    setMode('current')
    setLoading(true)
    setBusy(false)
    setError(null)
    setNotice(null)
    void jsonPost({ sessionId }).then((response) => {
      if (!active) return
      const next = rolePromptValueOf(response)
      const stored = readRolePromptDraft(next.role)
      setValue(next)
      setDraft(stored ?? next.prompt)
      setMode(stored !== null && stored !== next.prompt ? 'draft' : 'current')
      setLoading(false)
    }, (reason: unknown) => {
      if (!active) return
      setError(errorText(reason))
      setLoading(false)
    })
    return () => { active = false }
  }, [sessionId, reload])

  const save = (prompt: string | null): void => {
    if (busy || value === null) return
    setBusy(true)
    setError(null)
    setNotice(null)
    void jsonPost({ sessionId, prompt }).then((response) => {
      const next = rolePromptValueOf(response)
      setValue(next)
      setDraft(next.prompt)
      setMode('current')
      clearRolePromptDraft(next.role)
      setNotice('已保存，所有双子会话下一 turn 生效')
    }, (reason: unknown) => {
      setError(errorText(reason))
    }).finally(() => { setBusy(false) })
  }

  if (loading) {
    return <div className="gemini-prompt-view gemini-prompt-state">正在读取提示词…</div>
  }

  if (value === null) {
    return (
      <div className="gemini-prompt-view gemini-prompt-state">
        <div className="gemini-prompt-feedback" role="alert">{error ?? '提示词不可用'}</div>
        <button type="button" className="gemini-prompt-button" onClick={() => { setReload(value => value + 1) }}>
          重试
        </button>
      </div>
    )
  }

  const roleName = value.role === 'pollux' ? 'Pollux' : 'Castor'
  const displayed = mode === 'default'
    ? value.defaultPrompt
    : mode === 'current'
      ? value.prompt
      : draft
  const status = mode === 'draft'
    ? undefined
    : mode === 'default'
      ? '默认'
      : value.customized ? '已自定义' : '默认'
  const feedback = error ?? notice ?? ''
  const canSave = !busy && displayed !== value.prompt

  return (
    <section className="gemini-prompt-view" aria-label={`${roleName} 提示词`}>
      <div className="gemini-prompt-toolbar">
        <div className="gemini-prompt-title">
          <strong>{roleName} 提示词</strong>
          {status === undefined
            ? null
            : <span data-customized={mode === 'current' && value.customized}>{status}</span>}
        </div>
        <span className="gemini-prompt-count">{displayed.length} 字符</span>
      </div>
      <textarea
        className="gemini-prompt-editor"
        aria-label={`${roleName} 提示词正文`}
        value={displayed}
        disabled={busy}
        spellCheck={false}
        onChange={(event) => {
          const next = event.target.value
          setMode('draft')
          setDraft(next)
          setNotice(null)
          setError(writeRolePromptDraft(value.role, next))
        }}
      />
      <div className="gemini-prompt-footer">
        <div className="gemini-prompt-feedback" role={error === null ? 'status' : 'alert'}>{feedback}</div>
        <div className="gemini-prompt-actions" role="group" aria-label="提示词来源">
          <button
            type="button"
            className="gemini-prompt-button"
            aria-pressed={mode === 'default'}
            disabled={busy}
            onClick={() => {
              setMode('default')
              setNotice(null)
            }}
          >
            默认
          </button>
          <button
            type="button"
            className="gemini-prompt-button"
            aria-pressed={mode === 'current'}
            disabled={busy}
            onClick={() => {
              setMode('current')
              setNotice(null)
            }}
          >
            当前
          </button>
          <button
            type="button"
            className="gemini-prompt-button"
            aria-pressed={mode === 'draft'}
            disabled={busy}
            onClick={() => {
              setMode('draft')
              setNotice(null)
            }}
          >
            草稿
          </button>
          <button
            type="button"
            className="gemini-prompt-button gemini-prompt-button-primary"
            disabled={!canSave}
            onClick={() => {
              save(displayed === value.defaultPrompt ? null : displayed)
            }}
          >
            {busy ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </section>
  )
}

function visiblePreset(value: unknown): boolean {
  return value === 'pollux' || value === 'castor'
}

export function installRolePromptView(ctx: RolePromptClientContext): () => void {
  const current = ctx.uiSession.adapter.current
  let disposeView: (() => void) | undefined
  let disposeLedger: (() => void) | undefined
  let stopProjection: (() => void) | undefined
  let subscribedProjection: RolePromptProjection | undefined

  const sync = (): void => {
    const binding = current.getSnapshot()
    const projection = binding.keyedHooks.projection?.('agentPreset')
    if (projection !== subscribedProjection) {
      stopProjection?.()
      stopProjection = undefined
      subscribedProjection = projection
      stopProjection = projection?.subscribe(sync)
    }
    const preset = projection?.getSnapshot()
    const visible = binding.key !== undefined && visiblePreset(preset)
    if (visible && disposeView === undefined) {
      disposeView = ctx.slots.inject('conversation.view', () => ctx.slots.register({
        name: 'conversation.view',
        id: ROLE_PROMPT_VIEW_ID,
        order: 40,
        label: '提示词',
      }, RolePromptView))
    } else if (!visible && disposeView !== undefined) {
      disposeView()
      disposeView = undefined
    }
    if (visible && disposeLedger === undefined) {
      disposeLedger = ctx.slots.inject('conversation.view', () => ctx.slots.register({
        name: 'conversation.view',
        id: LEDGER_VIEW_ID,
        order: 41,
        label: '账本',
      }, LedgerPanel))
    } else if (!visible && disposeLedger !== undefined) {
      disposeLedger()
      disposeLedger = undefined
    }
  }

  const stopCurrent = current.subscribe(sync)
  sync()
  return () => {
    stopCurrent()
    stopProjection?.()
    disposeView?.()
    disposeLedger?.()
  }
}
