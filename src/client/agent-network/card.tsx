import type { CSSProperties, ReactNode } from 'react'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { IconWorkspaceTreeOutlineRegular, MarkdownText, StateDot, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AgentNetworkForest, AgentNetworkLiveState, AgentNetworkLedger, AgentNetworkLedgerEntry, AgentNetworkLedgerItem, AgentNetworkNode } from './model.ts'
import { agentNetworkFromSnapshot, applyAgentNetworkState, compactDuration, compactNumber, initialsOf } from './model.ts'
import { useAgentNetworkLiveState } from './live-state.ts'
import { CastorModelPicker } from './castor-model.tsx'
import { parsePolluxTaskList } from './task-list.ts'

const CARD_H = 116
const COMPACT_H = 92
const LEVEL_GAP = 64
const NARROW = 620
const TASK_LIST_GAP = 10
const TASK_LIST_FALLBACK_HEIGHT = 220
const TASK_LIST_COMPACT_FALLBACK_HEIGHT = 170

function hasTaskList(content: string | undefined): boolean {
  return parsePolluxTaskList(content).length > 0
}

function PolluxTaskList({
  content,
  compact = false,
  onHeightChange,
  onEmpty,
}: {
  content: string | undefined
  compact?: boolean
  onHeightChange: (height: number) => void
  onEmpty: () => void
}): ReactNode {
  const listRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const list = listRef.current
    if (list === null) {
      onEmpty()
      return undefined
    }
    const update = (): void => onHeightChange(list.getBoundingClientRect().height)
    update()
    if (typeof ResizeObserver !== 'function') return undefined
    const observer = new ResizeObserver(update)
    observer.observe(list)
    return () => observer.disconnect()
  }, [content, compact, onHeightChange, onEmpty])

  const tasks = content?.trim()
  if (!tasks) return null
  const items = parsePolluxTaskList(tasks)
  if (items.length === 0) return null
  return (
    <section ref={listRef} className={'gemini-pollux-tasks' + (compact ? ' gemini-pollux-tasks-compact' : '')} aria-label="Pollux 任务列表">
      <div className="gemini-pollux-tasks-title">
        <IconWorkspaceTreeOutlineRegular size={13} />
        <span>Pollux 任务列表</span>
        <span className="gemini-pollux-tasks-count">{items.length}</span>
      </div>
      <div className="gemini-pollux-tasks-body">
        {items.map((task, index) => (
          <div
            className={'gemini-pollux-task' + (task.active ? ' gemini-pollux-task-active' : '')}
            aria-current={task.active ? 'true' : undefined}
            key={`${index}:${task.title}`}
          >
            <div className="gemini-pollux-task-title">{task.title}</div>
            {task.note === undefined ? null : <div className="gemini-pollux-task-note">{task.note}</div>}
          </div>
        ))}
      </div>
    </section>
  )
}

interface SnapshotFace {
  getSnapshot(): unknown
  subscribe(listener: () => void): () => void
  refreshSubagents?(id: string): Promise<unknown>
}

export interface AgentNetworkCardProps {
  forest: AgentNetworkForest | null
  model?: AgentNetworkLiveState['model'] | undefined
  castorSessionId?: string | undefined
  sessionId?: string | undefined
  selectedId?: string | null | undefined
  onOpen?: ((id: string) => void) | undefined
  compact?: boolean
  framed?: boolean
  showLegend?: boolean
  emptyText?: string
  ledger?: AgentNetworkLedger | null | undefined
  personalLedger?: string | null | undefined
}

export interface AgentNetworkPanelProps {
  ctx: {
    get(name: string): unknown
  }
  sessionId?: string | undefined
  compact?: boolean
}

interface Point {
  node: AgentNetworkNode
  x: number
  y: number
}

interface NetworkLayout {
  points: Point[]
  height: number
  cardW: number
  cardH: number
  narrow: boolean
}

function readableError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function useSessionsSnapshot(ctx: AgentNetworkPanelProps['ctx']): { face: SnapshotFace | null; snapshot: unknown } {
  const face = useMemo(() => {
    const sessions = ctx.get('sessions')
    if (sessions === null || typeof sessions !== 'object') return null
    const list = (sessions as { list?: unknown }).list
    if (list === null || typeof list !== 'object') return null
    const candidate = list as Partial<SnapshotFace>
    return typeof candidate.getSnapshot === 'function' && typeof candidate.subscribe === 'function'
      ? candidate as SnapshotFace
      : null
  }, [ctx])
  const subscribe = useMemo(
    () => face === null ? () => () => undefined : face.subscribe.bind(face),
    [face],
  )
  const getSnapshot = useMemo(
    () => face === null ? () => null : face.getSnapshot.bind(face),
    [face],
  )
  const snapshot = useSyncExternalStore(subscribe, getSnapshot)
  return { face, snapshot }
}

export function AgentNetworkPanel({ ctx, sessionId, compact = false }: AgentNetworkPanelProps): ReactNode {
  const { face, snapshot } = useSessionsSnapshot(ctx)
  const live = useAgentNetworkLiveState(sessionId)
  const result = useMemo(() => {
    try {
      return { forest: sessionId === undefined ? null : agentNetworkFromSnapshot(snapshot, sessionId), error: null }
    } catch (reason) {
      return { forest: null, error: readableError(reason) }
    }
  }, [sessionId, snapshot])
  const forest = useMemo(() => applyAgentNetworkState(result.forest, live), [live, result.forest])

  useEffect(() => {
    if (face?.refreshSubagents === undefined || sessionId === undefined || sessionId === '') return
    void face.refreshSubagents(sessionId).catch(() => undefined)
  }, [face, sessionId])

  if (result.error !== null) {
    return <div className="gemini-error" role="alert">{result.error}</div>
  }
  return (
    <AgentNetworkCard
      forest={forest}
      model={live?.model ?? null}
      castorSessionId={live?.agents.castor?.sessionId}
      sessionId={sessionId}
      compact={compact}
      framed={false}
      ledger={live?.ledger ?? null}
      personalLedger={live?.personalLedger ?? null}
      onOpen={(id) => openSession(ctx, id)}
    />
  )
}

function openSession(ctx: AgentNetworkPanelProps['ctx'], id: string): void {
  const workspace = ctx.get('uiWorkspace')
  if (workspace !== null && typeof workspace === 'object') {
    const open = (workspace as { openSession?: unknown }).openSession
    if (typeof open === 'function') {
      open.call(workspace, id)
    }
  }
}

function hueOf(node: AgentNetworkNode): string {
  const palette = ['#5b7cfa', '#df6b78', '#e09a42', '#43a47a', '#9a6ad6', '#4ca3b8']
  return palette[Math.max(0, node.family) % palette.length] ?? palette[0]!
}

function stateColorOf(node: AgentNetworkNode): string {
  switch (node.runtimeState) {
    case 'running': return '#4f7cff'
    case 'waiting': return '#8d68d8'
    default: return '#8790a3'
  }
}

function ledgerLabelOf(value: number): string {
  return value > 0 ? `+${value}` : String(value)
}

function pathBetween(a: Point, b: Point): string {
  const mid = (a.y + b.y) / 2
  return `M ${a.x} ${a.y} C ${a.x} ${mid}, ${b.x} ${mid}, ${b.x} ${b.y}`
}

function narrowPathBetween(
  from: Point,
  to: Point,
  points: Point[],
  width: number,
  cardW: number,
  cardH: number,
  edgeIndex: number,
): string {
  const startY = from.y + cardH
  const endY = to.y
  const blocked = points.some(point => {
    if (point.node.id === from.node.id || point.node.id === to.node.id) return false
    const left = point.x - cardW / 2
    const right = point.x + cardW / 2
    return from.x >= left && from.x <= right && point.y < endY && point.y + cardH > startY
  })
  if (!blocked) return `M ${from.x} ${startY} L ${to.x} ${endY}`

  const right = edgeIndex % 2 === 0
  const laneX = right ? width - 6 : 6
  const direction = right ? 1 : -1
  const fromAnchorX = from.x + direction * cardW / 2
  const toAnchorX = to.x + direction * cardW / 2
  const fromAnchorY = from.y + cardH * 0.6
  const toAnchorY = to.y + cardH * 0.4
  const radius = Math.max(1, Math.min(8, Math.abs(laneX - fromAnchorX) / 2, Math.abs(toAnchorY - fromAnchorY) / 2))
  const turnX = laneX - direction * radius
  return [
    `M ${fromAnchorX} ${fromAnchorY}`,
    `H ${turnX}`,
    `Q ${laneX} ${fromAnchorY} ${laneX} ${fromAnchorY + radius}`,
    `V ${toAnchorY - radius}`,
    `Q ${laneX} ${toAnchorY} ${turnX} ${toAnchorY}`,
    `H ${toAnchorX}`,
  ].join(' ')
}

function layoutForest(forest: AgentNetworkForest, width: number, compact: boolean, taskBoxHeight = 0): NetworkLayout {
  const cardH = compact ? COMPACT_H : CARD_H
  const narrow = width < NARROW || forest.nodes.length > 7
  const topOffset = taskBoxHeight > 0 ? 18 + taskBoxHeight + TASK_LIST_GAP : 18
  if (narrow) {
    const cardW = Math.max(210, Math.min(330, width - 28))
    const points = forest.nodes.map((node, index) => ({
      node,
      x: width / 2,
      y: topOffset + index * (cardH + 22),
    }))
    return { points, height: Math.max(cardH + 36, topOffset + points.length * (cardH + 22)), cardW, cardH, narrow }
  }
  const groups = new Map<number, AgentNetworkNode[]>()
  for (const node of forest.nodes) {
    const group = groups.get(node.depth) ?? []
    group.push(node)
    groups.set(node.depth, group)
  }
  const maxCount = Math.max(...[...groups.values()].map(group => group.length), 1)
  const gap = 16
  const cardW = Math.max(190, Math.min(270, (width - 32 - (maxCount - 1) * gap) / maxCount))
  const points: Point[] = []
  for (const [depth, group] of [...groups.entries()].sort(([left], [right]) => left - right)) {
    group.forEach((node, index) => {
      const groupWidth = group.length * cardW + (group.length - 1) * gap
      points.push({
        node,
        x: width / 2 - groupWidth / 2 + cardW / 2 + index * (cardW + gap),
        y: topOffset + depth * (cardH + LEVEL_GAP),
      })
    })
  }
  return {
    points,
    height: Math.max(cardH + 36, topOffset + (groups.size - 1) * (cardH + LEVEL_GAP) + cardH),
    cardW,
    cardH,
    narrow,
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

function LedgerDetailPanel({
  ledger,
  fallbackText,
  role,
}: {
  ledger: AgentNetworkLedger
  fallbackText: string | null | undefined
  role: string | null
}): ReactNode {
  const labels = useMemo<MarkdownLabels>(() => ({
    code: {
      copyLabel: '复制',
      copiedLabel: '已复制',
      toolbarLabels: { codeLabel: '代码', wrapLabel: '自动换行', unwrapLabel: '取消自动换行' },
    },
    footnotes: '脚注',
  }), [])
  const allItems = ledger.items ?? []
  const personal = ledger.personal
  const personalEntries: readonly AgentNetworkLedgerEntry[] = personal?.entries ?? []
  const teamEntries = personalEntries.filter(entry => entry.channel !== 'user')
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
      {role !== null && personal !== null ? (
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

function LedgerSection({ forest, ledger, fallbackText }: {
  forest: AgentNetworkForest
  ledger: AgentNetworkLedger | null | undefined
  fallbackText: string | null | undefined
}): ReactNode {
  const [selectedRole, setSelectedRole] = useState<string | null>(null)
  const currentRoles = useMemo(() => forest.nodes
    .map(node => ({ id: node.id, role: node.label === 'pollux' || node.label === 'castor' ? node.label : null }))
    .filter((item): item is { id: string; role: string } => item.role !== null), [forest.nodes])
  if (ledger === null || ledger === undefined) return null
  const currentRole = currentRoles.find(item => item.role === selectedRole)?.role ?? currentRoles[0]?.role ?? null
  const roleLedger: AgentNetworkLedger = currentRole !== null && ledger.personal !== null && ledger.personal !== undefined
    && ledger.personal.role !== currentRole
    ? {
        ...ledger,
        personal: {
          role: currentRole,
          teamNet: (ledger.items ?? []).reduce((sum, item) => {
            if (item.from !== currentRole && item.to !== currentRole) return sum
            return sum + (item.to === currentRole ? 1 : -1)
          }, 0),
          userBalance: 0,
          entries: (ledger.items ?? []).filter(item => item.from === currentRole || item.to === currentRole).map(item => ({
            peer: item.from === currentRole ? item.to : item.from,
            peerName: item.from === currentRole ? (item.toName ?? null) : (item.fromName ?? null),
            channel: item.channel,
            balance: item.to === currentRole ? 1 : -1,
            body: item.body ?? null,
            createdAt: item.createdAt ?? null,
            corrections: item.corrections ?? [],
            ...item.guidance === undefined ? {} : { guidance: item.guidance },
          })),
        },
      }
    : ledger
  return (
    <div className="gemini-ledger-section">
      <div className="gemini-ledger-tabs" role="tablist" aria-label="账本视角">
        {currentRoles.map(item => (
          <button
            type="button"
            role="tab"
            aria-selected={currentRole === item.role}
            key={item.id}
            disabled={currentRole === item.role}
            onClick={() => setSelectedRole(item.role)}
          >
            {item.role === 'pollux' ? 'Pollux 视角' : 'Castor 视角'}
          </button>
        ))}
      </div>
      <LedgerDetailPanel
        ledger={roleLedger}
        fallbackText={fallbackText}
        role={currentRole}
      />
    </div>
  )
}

export function AgentNetworkCard({
  forest,
  model,
  castorSessionId,
  sessionId,
  selectedId,
  onOpen,
  compact = false,
  framed = true,
  showLegend = true,
  emptyText = '还没有子 Agent',
  ledger = null,
  personalLedger = null,
}: AgentNetworkCardProps): ReactNode {
  const stageRef = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  const [hovered, setHovered] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [taskListHeight, setTaskListHeight] = useState(0)

  useEffect(() => {
    const stage = stageRef.current
    if (stage === null) return undefined
    const update = (): void => setWidth(stage.clientWidth)
    update()
    if (typeof ResizeObserver !== 'function') return undefined
    const observer = new ResizeObserver(update)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [])

  const updateTaskListHeight = useMemo(
    () => (height: number) => setTaskListHeight(previous => previous === height ? previous : height),
    [],
  )
  const clearTaskListHeight = useMemo(
    () => () => setTaskListHeight(previous => previous === 0 ? previous : 0),
    [],
  )
  const hasTasks = forest !== null && hasTaskList(forest.taskList)
  const reservedTaskHeight = hasTasks
    ? taskListHeight > 0
      ? taskListHeight
      : compact ? TASK_LIST_COMPACT_FALLBACK_HEIGHT : TASK_LIST_FALLBACK_HEIGHT
    : 0
  const layout = useMemo(
    () => forest === null || width <= 0 ? null : layoutForest(forest, width, compact, reservedTaskHeight),
    [compact, forest, reservedTaskHeight, width],
  )
  const rootPoint = layout?.points.find(point => point.node.id === forest?.nodes[0]?.id)
  const rootWidth = rootPoint === undefined || layout === null
    ? 0
    : Math.max(layout.cardW, Math.min(width - 16, 330))
  const rootStyle: CSSProperties | undefined = rootPoint === undefined || layout === null || !hasTasks
    ? undefined
    : {
        left: Math.max(8, Math.min(width - rootWidth - 8, rootPoint.x - rootWidth / 2)),
        top: Math.max(8, rootPoint.y - reservedTaskHeight - TASK_LIST_GAP),
        width: rootWidth,
      }
  const focus = hovered ?? selectedId ?? null
  const nodeById = useMemo(() => new Map((forest?.nodes ?? []).map(node => [node.id, node])), [forest])
  const linked = useMemo(() => {
    const ids = new Set<string>()
    if (focus === null) return ids
    ids.add(focus)
    for (const edge of forest?.edges ?? []) {
      if (edge.from === focus) ids.add(edge.to)
      if (edge.to === focus) ids.add(edge.from)
    }
    return ids
  }, [focus, forest])
  const running = forest?.nodes.filter(node => node.running).length ?? 0
  const totalTokens = forest?.nodes.reduce((sum, node) => sum + node.tokens, 0) ?? 0
  const networkState = running > 0
    ? 'running'
    : forest?.nodes.some(node => node.runtimeState === 'waiting')
      ? 'waiting'
      : 'idle'

  return (
    <section
      className={'gemini-card gemini-network-' + networkState + (framed ? '' : ' gemini-card-unframed')}
      aria-label="双子网络"
      data-gemini-network-card
      data-gemini-agent-state={networkState}
    >
      <div className="gemini-card-title">
        <span className="gemini-card-title-text">
          <IconWorkspaceTreeOutlineRegular size={14} />
          双子网络
        </span>
        <span className="gemini-card-sub">当前 Agent 与子 Agent 的实时上下文 · 点击节点打开会话</span>
      </div>
      <CastorModelPicker
        model={model ?? null}
        castorSessionId={castorSessionId}
        currentSessionId={sessionId}
      />
      <div className="gemini-chips">
        <span className="gemini-chip">{forest?.nodes.length ?? 0} 个 Agent</span>
        <span className={'gemini-chip' + (running > 0 ? ' gemini-chip-on' : '')}>{running} 个运行中</span>
        {totalTokens > 0 ? <span className="gemini-chip">上下文合计 {compactNumber(totalTokens)}</span> : null}
        {forest?.waitingUser === true
          ? <span className="gemini-chip gemini-chip-waiting-user">waiting user</span>
          : running > 0
            ? <span className="gemini-chip gemini-chip-working">working</span>
            : null}
        {forest !== null && forest.nodes.length > 7 ? (
          <button
            type="button"
            className="gemini-chip gemini-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded(value => !value)}
          >
            {expanded ? '收起' : '展开全部'}
          </button>
        ) : null}
      </div>
      {showLegend ? (
        <div className="gemini-legend">
          <span><i style={{ background: 'var(--color-indigo-500)' }} />系统提示词</span>
          <span><i style={{ background: 'var(--color-amber-500)' }} />工具定义</span>
          <span><i style={{ background: 'var(--color-green-500)' }} />用户消息</span>
          <span><i style={{ background: 'var(--color-purple-500)' }} />注入内容</span>
          <span><i style={{ background: 'var(--color-orange-500)' }} />技能注入</span>
          <span><i style={{ background: 'var(--color-blue-500)' }} />助手消息</span>
          <span><i style={{ background: 'var(--color-teal-500)' }} />工具结果</span>
          <span><i className="gemini-free" />空闲窗口</span>
          <span><i className="gemini-edge" />运行中</span>
        </div>
      ) : null}
      <div ref={stageRef} className={'gemini-stage' + (expanded ? ' gemini-stage-all' : '')}>
        {forest === null || layout === null ? (
          <div className="gemini-empty">{sessionId === undefined ? '打开一个团队会话' : emptyText}</div>
        ) : (
          <div className={'gemini-canvas' + (focus !== null ? ' gemini-focus' : '')} style={{ width, height: layout.height }}>
            <svg className="gemini-links" width={width} height={layout.height} viewBox={`0 0 ${width} ${layout.height}`}>
              {forest.edges.map((edge, edgeIndex) => {
                const from = layout.points.find(point => point.node.id === edge.from)
                const to = layout.points.find(point => point.node.id === edge.to)
                if (from === undefined || to === undefined) return null
                const on = focus !== null && (edge.from === focus || edge.to === focus)
                const path = layout.narrow
                  ? narrowPathBetween(from, to, layout.points, width, layout.cardW, layout.cardH, edgeIndex)
                  : pathBetween(
                    { ...from, y: from.y + layout.cardH },
                    { ...to, y: to.y },
                  )
                return (
                  <g key={`${edge.from}-${edge.to}`} className={on ? 'gemini-link-on' : undefined}>
                    <path
                      d={path}
                      className={'gemini-link' + (edge.running ? ' gemini-link-live' : '')}
                      stroke={hueOf(to.node)}
                    />
                  </g>
                )
              })}
            </svg>
            {layout.points.map(({ node, x, y }) => (
              <AgentNodeCard
                key={node.id}
                node={node}
                x={x}
                y={y}
                width={layout.cardW}
                compact={compact}
                hovered={hovered === node.id}
                connected={linked.has(node.id)}
                onHover={setHovered}
                onOpen={onOpen}
              />
            ))}
            {rootStyle === undefined ? null : (
              <div className="gemini-pollux-tasks-anchor" style={rootStyle}>
                {hasTasks ? (
                  <PolluxTaskList
                    content={forest.taskList}
                    compact={compact}
                    onHeightChange={updateTaskListHeight}
                    onEmpty={clearTaskListHeight}
                  />
                ) : null}
              </div>
            )}
          </div>
        )}
      </div>
      {forest === null ? null : (
        <LedgerSection
          forest={forest}
          ledger={ledger}
          fallbackText={personalLedger}
        />
      )}
    </section>
  )
}

function AgentNodeCard({
  node,
  x,
  y,
  width,
  compact,
  hovered,
  connected,
  onHover,
  onOpen,
}: {
  node: AgentNetworkNode
  x: number
  y: number
  width: number
  compact: boolean
  hovered: boolean
  connected: boolean
  onHover: (id: string | null) => void
  onOpen?: ((id: string) => void) | undefined
}): ReactNode {
  const hue = hueOf(node)
  const stateColor = stateColorOf(node)
  const total = node.parts.reduce((sum, part) => sum + part.value, 0)
  const percent = node.percent ?? null
  const meta = [compactDuration(node.durationMs), node.steps > 0 ? `${node.steps} 步` : ''].filter(Boolean).join(' · ')
  return (
    <div
      className={'gemini-node'
        + ` gemini-node-${node.runtimeState}`
        + (compact ? ' gemini-node-compact' : '')
        + (node.current ? ' gemini-node-current' : '')
        + (hovered ? ' gemini-node-hover' : '')
        + (connected ? ' gemini-node-connected' : '')}
      style={{
        left: x - width / 2,
        top: y,
        width,
        height: compact ? COMPACT_H : CARD_H,
        '--gemini-hue': hue,
        '--gemini-state-color': stateColor,
      } as CSSProperties}
      role="button"
      tabIndex={0}
      aria-label={`${node.label}${node.current ? '，当前会话' : ''}`}
      onClick={() => { if (!node.current) onOpen?.(node.id) }}
      onKeyDown={(event) => {
        if ((event.key === 'Enter' || event.key === ' ') && !node.current) {
          event.preventDefault()
          onOpen?.(node.id)
        }
      }}
      onMouseEnter={() => onHover(node.id)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(node.id)}
      onBlur={() => onHover(null)}
    >
      <div className="gemini-node-head">
        <span className="gemini-avatar" style={{ background: `color-mix(in srgb, ${hue} 16%, transparent)`, color: hue }}>
          {initialsOf(node.label)}
        </span>
        {node.running || node.completed ? <StateDot state={node.running ? 'ongoing' : 'done'} size={10} /> : null}
        <span className="gemini-node-label" title={node.label}>{node.label}</span>
        {node.current ? <span className="gemini-self">当前</span> : null}
      </div>
      <div className="gemini-node-metric">
        <span>{node.tokens > 0 ? compactNumber(node.tokens) : '—'}</span>
        {node.billed > 0 ? <span className="gemini-node-billed">{compactNumber(node.billed)} billed</span> : null}
        <span className="gemini-node-ledger">账本 {ledgerLabelOf(node.ledgerBalance)}</span>
      </div>
      <div className="gemini-bar" aria-label="上下文构成">
        {total > 0 ? node.parts.map(part => (
          <i key={part.key} style={{ background: part.color, width: `${percent === null ? 0 : (part.value / total) * percent}%` }} />
        )) : percent !== null ? <i className="gemini-bar-fill" style={{ width: `${percent}%` }} /> : null}
      </div>
      <div className="gemini-node-meta">
        <span>{meta || '尚无运行记录'}</span>
        {percent !== null ? <strong>{percent}%</strong> : null}
      </div>
    </div>
  )
}
