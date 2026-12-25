import { teamRoles, type Ledger, type LedgerChannel, type TeamRole } from './state/schema.ts'
import { openingPairOfPositiveEntry } from './state/ledger-rules.ts'

const teamChannels: readonly LedgerChannel[] = ['work', 'question']
export const ledgerRoleNames: Readonly<Record<TeamRole, string>> = { pollux: 'Pollux', castor: 'Castor' }
export const ledgerChannelLabels: Readonly<Record<LedgerChannel, string>> = {
  work: '工作', question: '问答', user: '用户',
}

function isTeamRole(value: string): value is TeamRole {
  return teamRoles.includes(value as TeamRole)
}

function interactionOf(ledger: Ledger, channel: 'work' | 'question', from: string, to: string) {
  return ledger.interactions.find(item => item.channel === channel && item.from === from && item.to === to)
}

function channelDetails(channel: LedgerChannel): string {
  if (channel === 'work') return 'work：Pollux 分派给 Castor；Castor 用 report_pollux_result 或 report_pollux_failure 结清。'
  if (channel === 'question') return 'question：一方提问，对方用 ask_castor/reply_castor 或 team_handoff(ask/reply) 结清。'
  return 'user：用户与 Pollux 的对话；在 Pollux 本轮收尾时自动结清，不保存正文、不计入团队净额。'
}

export function renderPersonalLedger(input: {
  readonly role: TeamRole
  readonly ledger: Ledger | null
}): string {
  const { role, ledger } = input
  const lines = [
    `个人账本（以 ${ledgerRoleNames[role]} / ${role} 为中心）`,
    `当前角色：${role}`,
    '',
  ]
  const entries = (ledger?.entries ?? []).filter(entry => entry.node === role && entry.balance !== 0)
  const teamEntries = entries.filter(entry => entry.channel !== 'user')
  const total = teamEntries.reduce((sum, entry) => sum + entry.balance, 0)
  const waitingForReply = teamEntries.filter(entry => entry.balance < 0 && entry.channel === 'question').length
  const waitingForWork = teamEntries.filter(entry => entry.balance < 0 && entry.channel === 'work').length
  const owesReply = teamEntries.filter(entry => entry.balance > 0 && entry.channel === 'question').length
  const owesWork = teamEntries.filter(entry => entry.balance > 0 && entry.channel === 'work').length
  lines.push(`团队净额：${total}`)
  lines.push(`我待回应：${owesReply} 个问答 · ${owesWork} 项工作；我在等待：${waitingForReply} 个问答 · ${waitingForWork} 项工作`)
  const userEntry = entries.find(entry => entry.channel === 'user')
  if (userEntry) lines.push(`用户通道余额：${userEntry.balance}（不计入团队净额；Pollux 回合结束时逐笔结清，不保存正文）`)
  lines.push('')
  if (teamEntries.length === 0) {
    lines.push('当前没有需要回应的团队通道。')
    return lines.join('\n')
  }
  for (const entry of teamEntries) {
    const channel = entry.channel as 'work' | 'question'
    const opening = openingPairOfPositiveEntry(entry, entry.balance > 0 ? 1 : -1)
    if (opening === null) continue
    const from = opening.from
    const to = opening.to
    const label = ledgerChannelLabels[channel]
    const toward = entry.balance > 0 ? '待你回应' : '你在等待'
    lines.push(`## ${label}（${toward}）`)
    lines.push(`方向：${ledgerRoleNames[from as TeamRole]} → ${ledgerRoleNames[to as TeamRole]}（${from} → ${to}）`)
    lines.push(`余额：${entry.balance}`)
    lines.push(`处理指引：${channelDetails(channel)}`)
    const item = interactionOf(ledger!, channel, from, to)
    if (item) {
      lines.push(`正文（原始内容）：`)
      lines.push(item.body)
      lines.push(`创建时间：${new Date(item.createdAt).toISOString()}`)
      if (item.corrections.length > 0) {
        lines.push(`纠正记录（${item.corrections.length}）：`)
        for (const correction of item.corrections) {
          lines.push(`- [${new Date(correction.at).toISOString()}] ${correction.by}：${correction.content}`)
        }
      }
    } else {
      lines.push('正文：旧格式账本未保存正文，不猜测、不自动迁移；如需清理请按团队恢复流程处理。')
    }
    lines.push('')
  }
  return lines.join('\n').trimEnd()
}

export interface PersonalLedgerViewEntry {
  readonly peer: string
  readonly peerName: string | null
  readonly channel: LedgerChannel
  readonly balance: number
  readonly from: string
  readonly to: string
  readonly status: 'awaiting_response' | 'waiting'
  readonly body: string | null
  readonly createdAt: number | null
  readonly corrections: readonly { at: number; by: string; content: string }[]
  readonly guidance: string
}
export interface LedgerView {
  readonly rootSessionId: string
  readonly sessionId: string
  readonly role: TeamRole
  readonly ledgerRevision: number
  readonly balanceRevision: number
  readonly initialized: boolean
  readonly roles: readonly { readonly role: TeamRole; readonly name: string; readonly sessionId: string | null }[]
  readonly teamTotal: number
  readonly items: readonly LedgerViewItem[]
  readonly personal: { readonly role: TeamRole; readonly name: string; readonly teamNet: number; readonly userBalance: number; readonly owesReply: number; readonly owesWork: number; readonly waitingForReply: number; readonly waitingForWork: number; readonly entries: readonly PersonalLedgerViewEntry[] } | null
  readonly text: string
}
export interface LedgerViewItem {
  readonly channel: 'work' | 'question'
  readonly from: string
  readonly to: string
  readonly fromName: string
  readonly toName: string
  readonly balance: number
  readonly status: 'awaiting_response' | 'waiting'
  readonly body: string | null
  readonly createdAt: number | null
  readonly corrections: readonly { at: number; by: string; content: string }[]
  readonly guidance: string
}

export function ledgerViewOf(input: {
  readonly sessionId: string
  readonly senderRole: TeamRole
  readonly rootSessionId: string
  readonly ledger: Ledger | null
  readonly personalRole: TeamRole | null
  readonly roles: readonly { readonly role: TeamRole; readonly name: string; readonly sessionId: string | null }[]
}): LedgerView {
  const { ledger, personalRole } = input
  const items: LedgerViewItem[] = []
  // One item per open direction, not per reversed balance entry.
  for (const entry of ledger?.entries ?? []) {
    if (entry.channel === 'user' || entry.balance !== 1) continue
    const channel = entry.channel as 'work' | 'question'
    // A positive entry identifies the responder; the opening direction is the
    // canonical reverse of that pair on work/question (see ledger-rules).
    const opening = openingPairOfPositiveEntry(entry, 1)
    if (opening === null) continue
    const { from, to } = opening
    const item = interactionOf(ledger!, channel, from, to)
    items.push({
      channel, from, to, fromName: ledgerRoleNames[from as TeamRole], toName: ledgerRoleNames[to as TeamRole],
      balance: 1, status: 'awaiting_response', body: item?.body ?? null,
      createdAt: item?.createdAt ?? null,
      corrections: item?.corrections ?? [], guidance: channelDetails(channel),
    })
  }
  const activeRole = personalRole ?? input.senderRole
  const allEntries = (ledger?.entries ?? []).filter(entry => entry.node === activeRole && entry.balance !== 0)
  const teamEntries = allEntries.filter(entry => entry.channel !== 'user')
  const personalEntries: PersonalLedgerViewEntry[] = allEntries.map(entry => {
    const isTeam = entry.channel !== 'user'
    const channel = entry.channel as LedgerChannel
    const teamChannel = entry.channel as 'work' | 'question'
    const opening = openingPairOfPositiveEntry(entry, entry.balance > 0 ? 1 : -1) ?? { from: entry.peer, to: entry.node }
    const from = opening.from
    const to = opening.to
    const item = isTeam ? interactionOf(ledger!, teamChannel, from, to) : undefined
    return {
      peer: entry.peer, peerName: isTeamRole(entry.peer) ? ledgerRoleNames[entry.peer] : null,
      channel, balance: entry.balance, from, to,
      status: entry.balance > 0 ? 'awaiting_response' : 'waiting',
      body: item?.body ?? null, createdAt: item?.createdAt ?? null, corrections: item?.corrections ?? [],
      guidance: channelDetails(channel),
    }
  })
  const teamNet = teamEntries.reduce((sum, entry) => sum + entry.balance, 0)
  return {
    rootSessionId: input.rootSessionId, sessionId: input.sessionId, role: input.senderRole,
    ledgerRevision: ledger?.revision ?? 0,
    balanceRevision: ledger?.balanceRevision ?? 0,
    initialized: ledger !== null,
    roles: input.roles,
    teamTotal: (ledger?.entries ?? []).filter(entry => entry.channel !== 'user').reduce((sum, entry) => sum + entry.balance, 0),
    items,
    personal: {
      role: activeRole, name: ledgerRoleNames[activeRole], teamNet,
      userBalance: allEntries.filter(entry => entry.channel === 'user').reduce((sum, entry) => sum + entry.balance, 0),
      owesReply: teamEntries.filter(entry => entry.channel === 'question' && entry.balance > 0).length,
      owesWork: teamEntries.filter(entry => entry.channel === 'work' && entry.balance > 0).length,
      waitingForReply: teamEntries.filter(entry => entry.channel === 'question' && entry.balance < 0).length,
      waitingForWork: teamEntries.filter(entry => entry.channel === 'work' && entry.balance < 0).length,
      entries: personalEntries,
    },
    text: renderPersonalLedger({ role: activeRole, ledger }),
  }
}
