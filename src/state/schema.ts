import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { ledgerIssues } from './ledger-rules.ts'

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
  for (const issue of ledgerIssues(ledger)) context.addIssue({ code: 'custom', path: issue.path, message: issue.message })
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
