import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

export const teamRoles = ['pollux', 'castor'] as const
export const teamRoleSchema = z.enum(teamRoles)
export type TeamRole = z.infer<typeof teamRoleSchema>

export const castorHandoffKinds = ['ask', 'reply'] as const
export const ledgerNodes = ['user', 'pollux', 'castor'] as const
export const ledgerChannels = ['work', 'question', 'user'] as const
export const ledgerNodeSchema = z.enum(ledgerNodes)
export const ledgerChannelSchema = z.enum(ledgerChannels)
export type LedgerNode = z.infer<typeof ledgerNodeSchema>
export type LedgerChannel = z.infer<typeof ledgerChannelSchema>

const id = z.string().min(1)
const castorBinding = z.strictObject({
  childId: id,
  messageId: id.optional(),
})
export const rolePromptOverridesSchema = z.strictObject({
  pollux: z.string().optional(),
  castor: z.string().optional(),
})
export type RolePromptOverrides = z.infer<typeof rolePromptOverridesSchema>
const base = z.object({
  schemaVersion: z.literal(1),
  revision: z.int().positive(),
  rootSessionId: id,
  sessionId: id,
})

export const snapshotSchema = z.union([
  base.extend({
    role: z.literal('pollux'),
    activeTask: z.boolean().optional(),
    waitingUser: z.boolean().optional(),
    taskList: z.string().optional(),
    castor: castorBinding.optional(),
  }),
  base.extend({ role: z.literal('castor') }),
]).superRefine((state, context) => {
  if (state.role === 'pollux') {
    if (state.sessionId !== state.rootSessionId) {
      context.addIssue({ code: 'custom', path: ['rootSessionId'], message: 'Pollux must own the root Session' })
    }
    if (state.castor?.childId === state.sessionId) {
      context.addIssue({ code: 'custom', path: ['castor', 'childId'], message: 'Castor must use a different Session' })
    }
    return
  }
  if (state.sessionId === state.rootSessionId) {
    context.addIssue({ code: 'custom', path: ['rootSessionId'], message: 'Castor cannot own the root Session' })
  }
})

export type Snapshot = z.infer<typeof snapshotSchema>
export type PolluxSnapshot = Extract<Snapshot, { role: 'pollux' }>

export const checkpointStateSchema = z.strictObject({
  schemaVersion: z.literal(1),
  anchorTokens: z.number().int().nonnegative(),
  pending: z.boolean(),
  reanchor: z.boolean(),
  interrupted: z.array(z.strictObject({
    name: z.string().min(1),
    arguments: z.unknown(),
  })),
})

export type CheckpointState = z.infer<typeof checkpointStateSchema>

const ledgerEntry = z.strictObject({
  node: ledgerNodeSchema,
  peer: ledgerNodeSchema,
  channel: ledgerChannelSchema,
  balance: z.int(),
})

const ledgerCorrectionSchema = z.strictObject({
  at: z.int().nonnegative(),
  by: ledgerNodeSchema,
  content: z.string(),
})

const ledgerInteractionSchema = z.strictObject({
  channel: z.enum(['work', 'question']),
  from: ledgerNodeSchema,
  to: ledgerNodeSchema,
  body: z.string(),
  createdAt: z.int().nonnegative(),
  corrections: z.array(ledgerCorrectionSchema),
})

export const legacyLedgerSchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: z.int().positive(),
  rootSessionId: id,
  entries: z.array(ledgerEntry),
})

export const ledgerSchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: z.int().positive(),
  balanceRevision: z.int().positive(),
  rootSessionId: id,
  entries: z.array(ledgerEntry),
  interactions: z.array(ledgerInteractionSchema),
}).superRefine((ledger, context) => {
  const keys = new Set<string>()
  for (const entry of ledger.entries) {
    const key = `${entry.node}:${entry.peer}:${entry.channel}`
    if (keys.has(key)) context.addIssue({ code: 'custom', path: ['entries'], message: `Duplicate ledger entry ${key}` })
    keys.add(key)
  }
  const interactionsByKey = new Map<string, typeof ledger.interactions[number]>()
  for (const interaction of ledger.interactions) {
    const key = `${interaction.channel}:${interaction.from}:${interaction.to}`
    if (interactionsByKey.has(key)) {
      context.addIssue({ code: 'custom', path: ['interactions'], message: `Duplicate ledger interaction ${key}` })
    }
    interactionsByKey.set(key, interaction)
    if (interaction.channel === 'work' && !(interaction.from === 'pollux' && interaction.to === 'castor')) {
      context.addIssue({ code: 'custom', path: ['interactions'], message: `Invalid work interaction ${key}` })
    }
    if (interaction.channel === 'question' && !(
      (interaction.from === 'pollux' && interaction.to === 'castor')
      || (interaction.from === 'castor' && interaction.to === 'pollux'))) {
      context.addIssue({ code: 'custom', path: ['interactions'], message: `Invalid question interaction ${key}` })
    }
    if (interaction.body.trim() === '') {
      context.addIssue({ code: 'custom', path: ['interactions'], message: `Interaction ${key} requires a non-empty body` })
    }
    for (const correction of interaction.corrections) {
      if (correction.by !== interaction.from && correction.by !== interaction.to) {
        context.addIssue({ code: 'custom', path: ['interactions'], message: `Correction by ${correction.by} does not belong to ${key}` })
      }
      if (correction.content.trim() === '') {
        context.addIssue({ code: 'custom', path: ['interactions'], message: `Correction for ${key} requires a non-empty content` })
      }
    }
  }
  for (const entry of ledger.entries) {
    if (entry.channel === 'user') continue
    if (Math.abs(entry.balance) > 1) {
      context.addIssue({ code: 'custom', path: ['entries'], message: `Entry ${entry.node}:${entry.peer}:${entry.channel} has balance ${entry.balance}` })
    }
    if (entry.balance !== 0) {
      // The positive entry is the node owed a response (for work, Castor);
      // the interaction itself records the direction of the request.
      const from = entry.channel === 'work' ? 'pollux' : entry.peer
      const to = entry.channel === 'work' ? 'castor' : entry.node
      const key = `${entry.channel}:${from}:${to}`
      if (!interactionsByKey.has(key)) {
        context.addIssue({ code: 'custom', path: ['interactions'], message: `Missing open interaction for ${key}` })
      }
    }
  }
  for (const interaction of ledger.interactions) {
    const key = `${interaction.channel}:${interaction.from}:${interaction.to}`
    const matching = ledger.entries.some(entry => entry.node === interaction.to
      && entry.peer === interaction.from && entry.channel === interaction.channel && entry.balance === 1)
      && ledger.entries.some(entry => entry.node === interaction.from
        && entry.peer === interaction.to && entry.channel === interaction.channel && entry.balance === -1)
    if (!matching) {
      context.addIssue({ code: 'custom', path: ['interactions'], message: `Open interaction ${key} has no matching open balance` })
    }
  }
})

export type Ledger = z.infer<typeof ledgerSchema>
export type LegacyLedger = z.infer<typeof legacyLedgerSchema>
export type StoredLedger = Ledger | LegacyLedger
export type LedgerEntry = z.infer<typeof ledgerEntry>
export type LedgerInteraction = z.infer<typeof ledgerInteractionSchema>
export type LedgerCorrection = z.infer<typeof ledgerCorrectionSchema>

// The authoritative domain boundary accepts the exact old balance-only layout
// so `StateStore.readLedger()` can present its in-memory compatibility view.
// Business reads/writes still parse `ledgerSchema` strictly.
export const storedLedgerSchema = z.union([legacyLedgerSchema, ledgerSchema])

export const geminiTeamDomainSpec = defineDomain({
  name: 'gemini_team',
  version: 1,
  layout: 'per-record',
  global: {
    schema: rolePromptOverridesSchema,
    initial: {},
  },
  tables: {
    sessions: domainTable<SessionId, Snapshot>(snapshotSchema),
    ledgers: domainTable<SessionId, StoredLedger>(storedLedgerSchema),
    checkpoints: domainTable<SessionId, CheckpointState>(checkpointStateSchema),
  },
})
