import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { MarkdownText, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AgentNetworkLedger, AgentNetworkLedgerEntry, AgentNetworkLedgerItem } from './model.ts'

const STATE_ROUTE = 'api/dsh-gemini-team/state'

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function bodyOf(value: unknown): string | null | undefined {
  return value === null ? null : typeof value === 'string' ? value : undefined
}

function correctionsOf(value: unknown): AgentNetworkLedgerItem['corrections'] {
  if (!Array.isArray(value)) return []
  return value.flatMap(raw => {
    const item = recordOf(raw)
    return item === null || typeof item.at !== 'number' || typeof item.by !== 'string' || typeof item.content !== 'string'
      ? []
      : [{ at: item.at, by: item.by, content: item.content }]
  })
}

export function ledgerOf(rawState: unknown): AgentNetworkLedger | null {
  const root = recordOf(rawState)
  const state = recordOf(root?.ok === true ? root.value : null)
  const ledger = recordOf(state?.ledger)
  if (ledger === null) return null
  const personal = recordOf(ledger.personal)
  const parseItems = (value: unknown): AgentNetworkLedgerItem[] => Array.isArray(value)
    ? value.flatMap(raw => {
      const item = recordOf(raw)
      return item === null || typeof item.channel !== 'string' || typeof item.from !== 'string' || typeof item.to !== 'string'
        ? []
        : [{
          channel: item.channel,
          from: item.from,
          to: item.to,
          ...typeof item.fromName === 'string' ? { fromName: item.fromName } : {},
          ...typeof item.toName === 'string' ? { toName: item.toName } : {},
          ...typeof item.balance === 'number' ? { balance: item.balance } : {},
          body: bodyOf(item.body),
          createdAt: typeof item.createdAt === 'number' ? item.createdAt : null,
          corrections: correctionsOf(item.corrections) ?? [],
          ...typeof item.guidance === 'string' ? { guidance: item.guidance } : {},
        }]
    })
    : []
  const entries = Array.isArray(personal?.entries)
    ? personal.entries.flatMap(raw => {
      const entry = recordOf(raw)
      return entry === null || typeof entry.peer !== 'string' || typeof entry.channel !== 'string' || typeof entry.balance !== 'number'
        ? []
        : [{
          peer: entry.peer,
          ...typeof entry.peerName === 'string' ? { peerName: entry.peerName } : { peerName: null },
          channel: entry.channel,
          balance: entry.balance,
          body: bodyOf(entry.body),
          createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : null,
          corrections: correctionsOf(entry.corrections) ?? [],
          ...typeof entry.guidance === 'string' ? { guidance: entry.guidance } : {},
        }]
    }) satisfies AgentNetworkLedgerEntry[]
    : []
  return {
    initialized: ledger.initialized === true,
    items: parseItems(ledger.items),
    ...personal === null ? { personal: null } : {
      personal: {
        ...typeof personal.role === 'string' ? { role: personal.role } : {},
        ...typeof personal.teamNet === 'number' ? { teamNet: personal.teamNet } : {},
        ...typeof personal.userBalance === 'number' ? { userBalance: personal.userBalance } : {},
        entries,
      },
    },
    ...typeof ledger.text === 'string' ? { text: ledger.text } : {},
  }
}

function ledgerTime(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ''
  return new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

function LedgerTextBody({ body, labels }: { body: string | null | undefined; labels: MarkdownLabels }): ReactNode {
  return body === undefined || body === null
    ? <div className="gemini-ledger-body gemini-ledger-missing">旧账本未保存正文，不猜测、不自动迁移。</div>
    : <div className="gemini-ledger-body"><MarkdownText text={body} labels={labels} omitHtml textInteractionSource /></div>
}

function LedgerCorrectionList({ corrections, labels }: {
  corrections: AgentNetworkLedgerItem['corrections']
  labels: MarkdownLabels
}): ReactNode {
  if (!corrections || corrections.length === 0) return null
  return (
    <div className="gemini-ledger-corrections">
      <div className="gemini-ledger-corrections-title">纠正记录（{corrections.length}）</div>
      {corrections.map((correction, index) => (
        <div className="gemini-ledger-correction" key={`${correction.at}:${index}`}>
          <div className="gemini-ledger-correction-meta">{ledgerTime(correction.at)} · {correction.by}</div>
          <MarkdownText text={correction.content} labels={labels} omitHtml textInteractionSource />
        </div>
      ))}
    </div>
  )
}

function useLedgerLabels(): MarkdownLabels {
  return useMemo<MarkdownLabels>(() => ({
    code: {
      copyLabel: '复制',
      copiedLabel: '已复制',
      toolbarLabels: { codeLabel: '代码', wrapLabel: '自动换行', unwrapLabel: '取消自动换行' },
    },
    footnotes: '脚注',
  }), [])
}

/** Shared read-only rendering for the dual-network summary and standalone ledger tab. */
export function LedgerDetailPanel({
  ledger,
  fallbackText,
  role,
}: {
  ledger: AgentNetworkLedger
  fallbackText: string | null | undefined
  role: string | null
}): ReactNode {
  const labels = useLedgerLabels()
  const allItems = ledger.items ?? []
  const personal = ledger.personal
  const personalEntries: readonly AgentNetworkLedgerEntry[] = personal?.entries ?? []
  const visiblePersonalEntries = role === null ? [] : personalEntries
  return (
    <section className="gemini-ledger-panel" aria-label="账本详情">
      <div className="gemini-ledger-heading">
        <h3>账本</h3>
        <span>{personal
          ? `${personal.role ?? role ?? ''} · 团队净额 ${personal.teamNet ?? 0} · 用户余额 ${personal.userBalance ?? 0}`
          : '全队未结清交互'}</span>
      </div>
      {ledger.initialized === false ? <div className="gemini-ledger-empty">账本尚未初始化。</div> : null}
      {role !== null && personal !== null && personal !== undefined ? (
        <div className="gemini-ledger-personal">
          {visiblePersonalEntries.length === 0 ? <div className="gemini-ledger-empty">当前角色没有未结清交互。</div> : null}
          {visiblePersonalEntries.map((entry, index) => (
            <article className="gemini-ledger-card" key={`${entry.peer}:${entry.channel}:${index}`}>
              <header className="gemini-ledger-card-head">
                <strong>{entry.channel === 'work' ? '工作' : entry.channel === 'question' ? '问答' : '用户'}</strong>
                <span>{entry.peerName ?? entry.peer} · 余额 {entry.balance > 0 ? `+${entry.balance}` : entry.balance}</span>
              </header>
              {entry.channel !== 'user' ? (
                <>
                  <div className="gemini-ledger-meta">
                    {entry.balance > 0 ? '待你回应' : '你在等待'}
                    {entry.createdAt ? ` · ${ledgerTime(entry.createdAt)}` : ''}
                  </div>
                  <LedgerTextBody body={entry.body} labels={labels} />
                  <LedgerCorrectionList corrections={entry.corrections} labels={labels} />
                  {entry.guidance ? <div className="gemini-ledger-guidance">{entry.guidance}</div> : null}
                </>
              ) : (
                <div className="gemini-ledger-guidance">用户通道不保存正文，不计入团队净额。</div>
              )}
            </article>
          ))}
        </div>
      ) : null}
      {ledger.text ? <details className="gemini-ledger-text"><summary>查看个人账本文本</summary><pre>{ledger.text}</pre></details>
        : fallbackText ? <details className="gemini-ledger-text"><summary>查看个人账本文本</summary><pre>{fallbackText}</pre></details> : null}
      <div className="gemini-ledger-all">
        <div className="gemini-ledger-all-title">全队未结清（{allItems.length}）</div>
        {allItems.length === 0 ? <div className="gemini-ledger-empty">全队当前没有未结清交互。</div> : null}
        {allItems.map((item, index) => (
          <article className="gemini-ledger-card" key={`${item.channel}:${item.from}:${item.to}:${index}`}>
            <header className="gemini-ledger-card-head">
              <strong>{item.channel === 'work' ? '工作' : '问答'}</strong>
              <span>{item.fromName ?? item.from} → {item.toName ?? item.to}</span>
            </header>
            <div className="gemini-ledger-meta">
              {item.createdAt ? ledgerTime(item.createdAt) : ''}
              {item.balance !== undefined ? ` · 余额 ${item.balance > 0 ? `+${item.balance}` : item.balance}` : ''}
            </div>
            <LedgerTextBody body={item.body} labels={labels} />
            <LedgerCorrectionList corrections={item.corrections} labels={labels} />
            {item.guidance ? <div className="gemini-ledger-guidance">{item.guidance}</div> : null}
          </article>
        ))}
      </div>
    </section>
  )
}

export interface LedgerPanelState {
  key: string
  ledger: AgentNetworkLedger | null
  error: string | null
  refreshError: string | null
}

export async function readLedger(sessionId: string, role: 'pollux' | 'castor' | null, signal: AbortSignal): Promise<AgentNetworkLedger> {
  const body = role === null ? { sessionId } : { sessionId, personalRole: role }
  const response = await fetch(STATE_ROUTE, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  const raw: unknown = await response.json().catch(() => null)
  const root = recordOf(raw)
  if (!response.ok || root?.ok !== true) {
    const error = recordOf(root?.error)
    throw new Error(typeof error?.message === 'string' ? error.message : '账本读取失败')
  }
  const ledger = ledgerOf(raw)
  if (ledger === null) throw new Error('账本响应格式无效')
  return ledger
}

/** Standalone top-level ledger tab. Prefers its own polling state over the network summary. */
export function LedgerPanel({ sessionId }: { sessionId: string }): ReactNode {
  const [selectedRole, setSelectedRole] = useState<'pollux' | 'castor' | null>(null)
  const [state, setState] = useState<LedgerPanelState>({ key: '', ledger: null, error: null, refreshError: null })
  const [reloadToken, setReloadToken] = useState(0)
  const requestKey = `${sessionId}:${selectedRole ?? 'all'}`

  useEffect(() => {
    setSelectedRole(null)
  }, [sessionId])

  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let controller: AbortController | undefined
    const request = async (background: boolean): Promise<void> => {
      controller?.abort()
      const own = new AbortController()
      controller = own
      if (!background) {
        setState(previous => ({
          key: requestKey,
          ledger: previous.key === requestKey ? previous.ledger : null,
          error: null,
          refreshError: null,
        }))
      }
      try {
        const ledger = await readLedger(sessionId, selectedRole, own.signal)
        if (disposed || controller !== own) return
        setState({ key: requestKey, ledger, error: null, refreshError: null })
      } catch (reason) {
        if (disposed || controller !== own || (reason instanceof DOMException && reason.name === 'AbortError')) return
        const message = reason instanceof Error ? reason.message : '账本读取失败'
        setState(previous => background && previous.key === requestKey && previous.ledger !== null
          ? { ...previous, refreshError: message }
          : { key: requestKey, ledger: null, error: message, refreshError: null })
      } finally {
        if (!disposed && controller === own) {
          timer = setTimeout(() => { void request(true) }, 1200)
        }
      }
    }
    void request(false)
    return () => {
      disposed = true
      controller?.abort()
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [requestKey, reloadToken, selectedRole, sessionId])

  const active = state.key === requestKey ? state : { key: requestKey, ledger: null, error: null, refreshError: null }
  return (
    <div className="gemini-ledger-view" aria-label="账本">
      <div className="gemini-ledger-tabs" role="tablist" aria-label="账本视角">
        {([
          [null, '全队'],
          ['pollux', 'Pollux 视角'],
          ['castor', 'Castor 视角'],
        ] as const).map(([role, label]) => (
          <button
            type="button"
            role="tab"
            key={label}
            aria-selected={selectedRole === role}
            disabled={selectedRole === role}
            onClick={() => setSelectedRole(role)}
          >
            {label}
          </button>
        ))}
      </div>
      {active.error !== null ? (
        <div className="gemini-error" role="alert">
          <div>账本暂时无法读取：{active.error}</div>
          <button type="button" onClick={() => setReloadToken(value => value + 1)}>重试</button>
        </div>
      ) : active.ledger === null ? (
        <div className="gemini-ledger-empty" aria-live="polite">正在读取账本…</div>
      ) : (
        <>
          {active.refreshError === null ? null : (
            <div className="gemini-error" role="status">
              刷新失败，保留上次内容；点击重试
              <button type="button" onClick={() => setReloadToken(value => value + 1)}>重试</button>
            </div>
          )}
          <LedgerDetailPanel ledger={active.ledger} fallbackText={null} role={selectedRole} />
        </>
      )}
    </div>
  )
}
