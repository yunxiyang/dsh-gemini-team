import type { Ledger, LedgerChannel, LedgerEntry, LedgerInteraction, LedgerNode } from './schema.ts'

/** Each team channel permits at most one open interaction in total (both object directions). */
export const singleOpenLedgerChannels: ReadonlySet<LedgerChannel> = new Set<LedgerChannel>(['work', 'question'])
export const teamLedgerChannels: ReadonlySet<LedgerChannel> = new Set<LedgerChannel>(['work', 'question'])

const ledgerRoutes: ReadonlySet<string> = new Set([
  'user:pollux', 'pollux:user', 'pollux:castor', 'castor:pollux',
])

export interface LedgerDirection {
  readonly from: LedgerNode
  readonly to: LedgerNode
}

export interface TeamLedgerContext {
  readonly channel: 'work' | 'question'
  readonly from: LedgerNode
  readonly to: LedgerNode
}

/** The sole definition of which peer-to-peer directions can open on each team channel. */
export function teamLedgerRoute(channel: 'work' | 'question', from: LedgerNode, to: LedgerNode): TeamLedgerContext | null {
  if (channel === 'work') return from === 'pollux' && to === 'castor' ? { channel, from, to } : null
  return ((from === 'pollux' && to === 'castor') || (from === 'castor' && to === 'pollux'))
    ? { channel, from, to }
    : null
}

/** A work obligation is fulfilled/closed by Castor → Pollux; question is closed in the reverse direction. */
export function teamLedgerCloseRoute(channel: 'work' | 'question', from: LedgerNode, to: LedgerNode): TeamLedgerContext | null {
  if (channel === 'work') return from === 'castor' && to === 'pollux' ? { channel, from, to } : null
  return teamLedgerRoute(channel, from, to)
}

export function teamLedgerRouteKey(channel: 'work' | 'question', from: LedgerNode, to: LedgerNode): string {
  return `${channel}:${from}:${to}`
}

/** Work always belongs to Pollux → Castor. Question carries its opening direction explicitly. */
export function openingDirectionOfInteraction(interaction: { channel: 'work' | 'question'; from: LedgerNode; to: LedgerNode }): LedgerDirection | null {
  return teamLedgerRoute(interaction.channel, interaction.from, interaction.to)
}

export function entryKey(entry: Pick<LedgerEntry, 'node' | 'peer' | 'channel'>): string {
  return `${entry.node}:${entry.peer}:${entry.channel}`
}

export function isLedgerRoute(from: LedgerNode, to: LedgerNode): boolean {
  return from !== to && ledgerRoutes.has(`${from}:${to}`)
}

/** An interaction is open exactly when the matching opposite balance pair is open. */
export function hasMatchingLedgerBalance(ledger: Pick<Ledger, 'entries'>, interaction: Pick<LedgerInteraction, 'from' | 'to' | 'channel'>): boolean {
  return ledger.entries.some(entry => entry.node === interaction.to && entry.peer === interaction.from
      && entry.channel === interaction.channel && entry.balance === 1)
    && ledger.entries.some(entry => entry.node === interaction.from && entry.peer === interaction.to
      && entry.channel === interaction.channel && entry.balance === -1)
}

/** Derive the opening pair from a responder-facing entry; entries themselves never contain the direction. */
export function openingPairOfPositiveEntry(entry: Pick<LedgerEntry, 'node' | 'peer' | 'channel'>, sign: 1 | -1): { from: LedgerNode; to: LedgerNode } | null {
  if (entry.channel === 'user') return null
  const from = entry.channel === 'work' ? 'pollux' : sign === 1 ? entry.peer : entry.node
  const to = entry.channel === 'work' ? 'castor' : sign === 1 ? entry.node : entry.peer
  return teamLedgerRoute(entry.channel, from, to) === null ? null : { from, to }
}

export interface LedgerIssue {
  readonly path: ('entries' | 'interactions')[]
  readonly message: string
}

/**
 * Single validation source for both ledger creation/update and strict reads.
 * Interactions are independent facts: validate every positive entry once against its
 * matching reverse negative entry and the interaction that opened it.
 */
export function ledgerIssues(ledger: Pick<Ledger, 'entries' | 'interactions'>): LedgerIssue[] {
  const issues: LedgerIssue[] = []
  const entries = new Map<string, LedgerEntry>()
  const duplicateEntries = new Set<string>()
  for (const entry of ledger.entries) {
    const key = entryKey(entry)
    if (entries.has(key) && !duplicateEntries.has(key)) {
      issues.push({ path: ['entries'], message: `Duplicate ledger entry ${key}` })
      duplicateEntries.add(key)
    }
    if (!entries.has(key)) entries.set(key, entry)
  }

  const interactionsByKey = new Map<string, Ledger['interactions'][number]>()
  for (const interaction of ledger.interactions) {
    const key = teamLedgerRouteKey(interaction.channel, interaction.from, interaction.to)
    if (interactionsByKey.has(key)) {
      issues.push({ path: ['interactions'], message: `Duplicate ledger interaction ${key}` })
    }
    if (!interactionsByKey.has(key)) interactionsByKey.set(key, interaction)
    if (openingDirectionOfInteraction(interaction) === null) {
      issues.push({ path: ['interactions'], message: `Invalid ${interaction.channel} interaction ${key}` })
    }
    if (interaction.body.trim() === '') {
      issues.push({ path: ['interactions'], message: `Interaction ${key} requires a non-empty body` })
    }
    for (const correction of interaction.corrections) {
      if (correction.by !== interaction.from && correction.by !== interaction.to) {
        issues.push({ path: ['interactions'], message: `Correction by ${correction.by} does not belong to ${key}` })
      }
      if (correction.content.trim() === '') {
        issues.push({ path: ['interactions'], message: `Correction for ${key} requires a non-empty content` })
      }
    }
  }

  // Only each positive (responder) entry represents an opening interaction. Its negative
  // counterpart must close the same balanced pair, not act as a second interaction.
  for (const entry of ledger.entries) {
    if (entry.channel === 'user') continue
    const key = entryKey(entry)
    if (Math.abs(entry.balance) > 1) {
      issues.push({ path: ['entries'], message: `Entry ${key} has balance ${entry.balance}` })
    }
    if (entry.balance === 1 && !teamLedgerRoute(entry.channel, entry.peer, entry.node)) {
      issues.push({ path: ['entries'], message: `Entry ${key} has an invalid channel route` })
    }
    if (entry.balance !== 1) continue
    const opening = teamLedgerRoute(entry.channel, entry.peer, entry.node)
    if (opening === null) continue
    const interactionKey = teamLedgerRouteKey(opening.channel, opening.from, opening.to)
    if (!interactionsByKey.has(interactionKey)) {
      issues.push({ path: ['interactions'], message: `Missing open interaction for ${interactionKey}` })
    }
  }
  for (const interaction of ledger.interactions) {
    const key = teamLedgerRouteKey(interaction.channel, interaction.from, interaction.to)
    if (!hasMatchingLedgerBalance(ledger, interaction)) {
      issues.push({ path: ['interactions'], message: `Open interaction ${key} has no matching open balance` })
    }
  }

  // The pair is required for any nonzero team obligation, whether or not a matching
  // interaction was found (this also catches the orphaned negative-half cases).
  for (const entry of ledger.entries) {
    if (entry.channel === 'user' || entry.balance === 0) continue
    const reverse = entries.get(entryKey({ node: entry.peer, peer: entry.node, channel: entry.channel }))
    if (reverse === undefined || reverse.balance !== -entry.balance) {
      issues.push({ path: ['entries'], message: `Entry ${entryKey(entry)} has no matching reverse` })
    }
  }

  for (const channel of singleOpenLedgerChannels) {
    const first = ledger.interactions.find(interaction => interaction.channel === channel)
    const second = first === undefined ? undefined
      : ledger.interactions.find(interaction => interaction.channel === channel && interaction !== first)
    if (first !== undefined && second !== undefined) {
      issues.push({ path: ['interactions'], message: `Multiple open ${channel} interactions: ${teamLedgerRouteKey(second.channel, second.from, second.to)}` })
    }
  }
  return issues
}
