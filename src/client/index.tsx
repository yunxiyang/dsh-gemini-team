import { useMemo, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { MarkdownText, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { AgentNetworkPanel } from './agent-network/card.tsx'
import { SessionStatusAction } from './agent-network/session-status.tsx'
import { AGENT_NETWORK_STYLE_ID, agentNetworkStyles } from './agent-network/style.ts'
import {
  CacheGuardPromptPanel,
  isCacheGuardPendingQuestion,
} from './cache-guard.tsx'
import {
  parseCastorReportText,
  type CastorReport,
} from './agent-network/castor-report.ts'
import { TeamRecoveryAction } from './team-recovery.tsx'
import { SilentModeToggle } from './silent-mode.tsx'
import { installRolePromptView, type RolePromptClientContext } from './role-prompt.tsx'

export { AgentNetworkCard } from './agent-network/card.tsx'
export type { AgentNetworkCardProps, AgentNetworkPanelProps } from './agent-network/card.tsx'
export type { AgentNetworkForest, AgentNetworkNode } from './agent-network/model.ts'

const TAB_ID = 'gemini-team-agent-network'
const TAB_KIND = 'gemini-team-agent-network'

interface TerminalDisplayData {
  readonly turn: number
  readonly step: number
  readonly time: number
  readonly text: string
}

interface CastorReportData extends CastorReport {
  readonly seq: number
  readonly time: number
}

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'gemini-team-display': TerminalDisplayData
    'castor-report': CastorReportData
  }
}

interface TerminalDisplayState extends TerminalDisplayData {
  readonly seq: number
}

interface UserDisplayEvent {
  readonly type: 'plugin:dsh-gemini-team/user-display'
  readonly seq: number
  readonly time: number
  readonly data: {
    readonly turn: number
    readonly step: number
    readonly text: string
  }
}

function userDisplayEvent(event: unknown): UserDisplayEvent | undefined {
  if (typeof event !== 'object' || event === null) return undefined
  const value = event as { type?: unknown }
  return value.type === 'plugin:dsh-gemini-team/user-display'
    ? event as UserDisplayEvent
    : undefined
}

type SessionProjectionReader = {
  (key: 'contextPressure'): ContextPressureValue | undefined
  (key: 'geminiReplayContext'): number | undefined
  (key: 'agentPreset'): string | null | undefined
}

interface TabProps {
  sessionId?: string | undefined
  useProjection: SessionProjectionReader
}

interface SessionHeaderActionProps {
  sessionId: string
  useProjection: SessionProjectionReader
}

type ContextPressureValue = {
  pressureTokens?: number
  contextWindow?: number
}

interface InputRightProps {
  sessionId: string
  useProjection: SessionProjectionReader
}

interface TerminalDisplayViewProps {
  node: {
    data: TerminalDisplayData
  }
  t?: (key: string, params?: Record<string, unknown>) => string
}

interface CastorReportViewProps {
  node: {
    data: CastorReportData
  }
  t?: (key: string, params?: Record<string, unknown>) => string
}

export const name = 'gemini-team-agent-network'

export const inject = ['sessions', 'slots', 'sidebarRightTabs', 'uiConversation', 'uiSession']

interface ClientContext extends Context {
  slots: {
    inject(
      name: 'sidebar.right.pane.tab' | 'conversation.session.header.actions' | 'conversation.input.right' | 'conversation.composer' | 'conversation.chat.node' | 'conversation.view',
      setup: () => () => void,
    ): () => void
    register(options: { name: 'sidebar.right.pane.tab'; key: string }, component: (props: TabProps) => ReactNode): () => void
    register(
      options: { name: 'conversation.session.header.actions'; id: string; order: number },
      component: (props: SessionHeaderActionProps) => ReactNode,
    ): () => void
    register(
      options: { name: 'conversation.input.right'; id: string; order: number },
      component: (props: InputRightProps) => ReactNode,
    ): () => void
    register<M>(
      options: {
        name: 'conversation.composer'
        priority?: number
        select: (props: {
          readonly sessionId?: string | undefined
          readonly session?: unknown
          readonly pendingInteraction?: unknown
        }) => M | null
      },
      component: (props: {
        readonly matched: M
        readonly inputActions: { setDraft(text: string): void }
      }) => ReactNode,
    ): () => void
    register<Data>(
      options: { name: 'conversation.chat.node'; key: string },
      component: (props: { node: { data: Data }; t?: (key: string, params?: Record<string, unknown>) => string }) => ReactNode,
    ): () => void
    register(
      options: { name: 'conversation.view'; id: string; order: number; label: string | (() => string) },
      component: (props: { sessionId: string }) => ReactNode,
    ): () => void
  }
}

const terminalDisplayDefinition: ConversationNodeDefinition<TerminalDisplayState> = {
  kind: 'gemini-team-display',
  target: 'chat',
  match: (event) => {
    const display = userDisplayEvent(event)
    return display === undefined ? null : { id: String(display.seq), role: 'start' }
  },
  start: (_context, match) => {
    const event = userDisplayEvent(match.event)
    if (event === undefined) throw new Error('gemini-team-display start requires plugin:dsh-gemini-team/user-display')
    return {
      seq: event.seq,
      time: event.time,
      turn: event.data.turn,
      step: event.data.step,
      text: event.data.text,
    }
  },
  update: context => context.state,
  buildViewNode: context => context.state === undefined ? null : {
    key: context.key,
    kind: 'gemini-team-display',
    id: context.id,
    target: 'chat',
    anchorSeq: context.state.seq,
    location: context.start?.location ?? { kind: 'unresolved' },
    visibility: 'visible',
    groupTree: 'turn',
    data: {
      turn: context.state.turn,
      step: context.state.step,
      time: context.state.time,
      text: context.state.text,
    },
  },
}

function useMarkdownLabels(t?: (key: string, params?: Record<string, unknown>) => string): MarkdownLabels {
  return useMemo<MarkdownLabels>(() => ({
    code: {
      copyLabel: t?.('copy') ?? '复制',
      copiedLabel: t?.('copied') ?? '已复制',
      toolbarLabels: {
        codeLabel: t?.('codeBlock.title') ?? '代码',
        wrapLabel: t?.('codeBlock.wrap') ?? '自动换行',
        unwrapLabel: t?.('codeBlock.unwrap') ?? '取消自动换行',
      },
    },
    footnotes: t?.('markdown.footnotes') ?? '脚注',
  }), [t])
}

function TerminalDisplayView({ node, t }: TerminalDisplayViewProps) {
  const labels = useMarkdownLabels(t)
  return (
    <div className="gemini-assistant-display" role="article">
      <MarkdownText text={node.data.text} labels={labels} />
    </div>
  )
}

const castorReportDefinition: ConversationNodeDefinition<CastorReportData> = {
  kind: 'castor-report',
  target: 'chat',
  match: (event) => {
    if (event.type !== 'user/message'
      || (event as { surfaceOp?: unknown }).surfaceOp !== 'append'
      || event.data.source.kind !== 'agent-message') return null
    const content = event.data.content
      .filter(block => block.type === 'text')
      .map(block => block.text)
      .join('')
    return parseCastorReportText(content) === null
      ? null
      : { id: String(event.data.id), role: 'start', exclusive: true }
  },
  start: (_context, match) => {
    const event = match.event
    if (event.type !== 'user/message') throw new Error('castor-report start requires user/message')
    const content = event.data.content
      .filter(block => block.type === 'text')
      .map(block => block.text)
      .join('')
    const report = parseCastorReportText(content)
    if (report === null) throw new Error('castor-report start requires a team report header')
    return {
      seq: event.seq,
      time: event.time,
      ...report,
    }
  },
  update: context => context.state,
  buildViewNode: context => context.state === undefined ? null : {
    key: context.key,
    kind: 'castor-report',
    id: context.id,
    target: 'chat',
    anchorSeq: context.state.seq,
    location: context.start?.location ?? { kind: 'unresolved' },
    visibility: 'visible',
    groupTree: context.start?.location.kind === 'step' && context.start.location.step.step === 1
      ? 'exchange'
      : 'input',
    data: context.state,
  },
}

function CastorReportView({ node, t }: CastorReportViewProps) {
  const labels = useMarkdownLabels(t)
  const title = node.data.kind === 'report-msg'
    ? 'Castor中间报告'
    : node.data.outcome === 'failure' ? 'Castor最终报告 · 未完成' : 'Castor最终报告'
  return (
    <div className="gemini-castor-report" role="article">
      <div className="gemini-castor-report-title">{title}</div>
      <MarkdownText text={node.data.text} labels={labels} />
    </div>
  )
}

function compactTokens(value: number): string {
  if (value < 1_000) return String(value)
  if (value < 1_000_000) {
    return `${Math.round(value / 100) / 10}K`
  }
  return `${Math.round(value / 100_000) / 10}M`
}

function ActualContextMeter({
  useProjection,
}: {
  useProjection: SessionProjectionReader
}): ReactNode {
  const preset = useProjection('agentPreset')
  const pressure = useProjection('contextPressure')
  const replayTokens = useProjection('geminiReplayContext') ?? 0
  const pressureTokens = pressure?.pressureTokens
  const usedTokens = pressureTokens === undefined ? undefined : pressureTokens + replayTokens
  const contextWindow = pressure?.contextWindow

  if (
    preset !== 'pollux'
    ||
    usedTokens === undefined
    || contextWindow === undefined
    || contextWindow <= 0
  ) {
    return null
  }

  const percent = Math.min(
    100,
    Math.round(usedTokens / contextWindow * 100),
  )
  const title = `最近请求实际输入 ${usedTokens.toLocaleString()} / `
    + `上下文窗口 ${contextWindow.toLocaleString()} tokens`

  return (
    <span
      className="gemini-actual-context"
      title={title}
      aria-label={title}
    >
      <strong>{compactTokens(usedTokens)}</strong>
      <span aria-hidden>·</span>
      <strong>{percent}%</strong>
    </span>
  )
}

function isGeminiPreset(preset: string | null | undefined): boolean {
  return preset === 'pollux' || preset === 'castor'
}

function GeminiNetworkTab({
  ctx,
  sessionId,
  useProjection,
}: {
  ctx: ClientContext
  sessionId?: string | undefined
  useProjection: SessionProjectionReader
}): ReactNode {
  const preset = useProjection('agentPreset')
  if (!isGeminiPreset(preset)) return null
  return (
    <div className="gemini-panel">
      <AgentNetworkPanel ctx={ctx} sessionId={sessionId} compact />
    </div>
  )
}

function GeminiSilentMode({
  sessionId,
  useProjection,
}: {
  sessionId: string
  useProjection: SessionProjectionReader
}): ReactNode {
  const preset = useProjection('agentPreset')
  return <SilentModeToggle sessionId={sessionId} enabled={preset === 'pollux'} />
}

function GeminiSessionStatus({
  sessionId,
  useProjection,
}: {
  sessionId: string
  useProjection: SessionProjectionReader
}): ReactNode {
  const preset = useProjection('agentPreset')
  return <SessionStatusAction sessionId={sessionId} enabled={isGeminiPreset(preset)} />
}

function GeminiTeamRecovery({
  sessionId,
  useProjection,
}: {
  sessionId: string
  useProjection: SessionProjectionReader
}): ReactNode {
  const preset = useProjection('agentPreset')
  return <TeamRecoveryAction sessionId={sessionId} enabled={isGeminiPreset(preset)} />
}

function installStyles(): () => void {
  if (typeof document === 'undefined') return () => undefined
  const existing = document.querySelector<HTMLStyleElement>(`style[data-plugin-css="${AGENT_NETWORK_STYLE_ID}"]`)
  if (existing !== null) {
    existing.textContent = agentNetworkStyles
    return () => existing.remove()
  }
  const style = document.createElement('style')
  style.dataset.plugin = 'dsh-gemini-team'
  style.dataset.pluginCss = AGENT_NETWORK_STYLE_ID
  style.textContent = agentNetworkStyles
  document.head.appendChild(style)
  return () => style.remove()
}

export function apply(raw: Context): void {
  const ctx = raw as ClientContext
  ctx.effect(installStyles, 'gemini-team-agent-network: styles')
  ctx.effect(() => installRolePromptView(ctx as unknown as RolePromptClientContext), 'gemini-team-role-prompt: view')
  ctx.effect(() => ctx.uiConversation.events.register(terminalDisplayDefinition), 'gemini-team-terminal-display: node')
  ctx.effect(
    () => ctx.uiConversation.events.register(castorReportDefinition),
    'castor-report: node',
  )
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: TAB_ID,
    kind: TAB_KIND,
    title: () => '双子网络',
    guide: [{
      id: TAB_ID,
      order: 41,
      title: () => '双子网络',
      description: () => '在聊天右侧观察 Pollux、Castor、上下文和运行状态。',
    }],
  }), 'gemini-team-agent-network: tab type')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
    { name: 'sidebar.right.pane.tab', key: TAB_ID },
    (props: TabProps) => (
      <GeminiNetworkTab
        ctx={ctx}
        sessionId={props.sessionId}
        useProjection={props.useProjection}
      />
    ),
  )), 'gemini-team-agent-network: tab body')
  ctx.effect(() => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register(
    { name: 'conversation.session.header.actions', id: 'gemini-team-session-status', order: 15 },
    (props: SessionHeaderActionProps) => (
      <GeminiSessionStatus sessionId={props.sessionId} useProjection={props.useProjection} />
    ),
  )), 'gemini-team-agent-network: session header status')
  ctx.effect(() => ctx.slots.inject('conversation.input.right', () => ctx.slots.register(
    { name: 'conversation.input.right', id: 'gemini-team-silent-mode', order: -20 },
    (props: InputRightProps) => (
      <GeminiSilentMode sessionId={props.sessionId} useProjection={props.useProjection} />
    ),
  )), 'gemini-team-agent-network: silent mode')
  ctx.effect(() => ctx.slots.inject('conversation.input.right', () => ctx.slots.register(
    { name: 'conversation.input.right', id: 'gemini-team-actual-context', order: -10 },
    (props: InputRightProps) => <ActualContextMeter useProjection={props.useProjection} />,
  )), 'gemini-team-agent-network: actual context')
  ctx.effect(() => ctx.slots.inject('conversation.input.right', () => ctx.slots.register(
    { name: 'conversation.input.right', id: 'gemini-team-recovery', order: 15 },
    (props: InputRightProps) => (
      <GeminiTeamRecovery sessionId={props.sessionId} useProjection={props.useProjection} />
    ),
  )), 'gemini-team-agent-network: input recovery')
  ctx.effect(() => ctx.slots.inject('conversation.composer', () => ctx.slots.register({
    name: 'conversation.composer',
    priority: -10,
    select: ({ pendingInteraction }) =>
      isCacheGuardPendingQuestion(pendingInteraction) ? pendingInteraction : null,
  }, props => (
    <CacheGuardPromptPanel pending={props.matched} inputActions={props.inputActions} />
  ))), 'gemini-team-cache-guard: composer')
  ctx.effect(() => ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
    { name: 'conversation.chat.node', key: 'gemini-team-display' },
    TerminalDisplayView,
  )), 'gemini-team-terminal-display: renderer')
  ctx.effect(() => ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
    { name: 'conversation.chat.node', key: 'castor-report' },
    CastorReportView,
  )), 'castor-report: renderer')
}
