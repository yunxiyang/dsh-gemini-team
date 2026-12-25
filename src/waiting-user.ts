import type { PreStepDecision } from '@deepseek-ai/dsh-agent'

const deferredSources = new Set([
  'agent-message',
  'gemini-team-notify',
  'subagent-settled',
  'gemini-team-supervisor',
])

interface SourcedMessage {
  readonly source: {
    readonly kind: string
    readonly senderSessionId?: string | undefined
  }
}

/** Whether the current Pollux turn was started by user input or a team notification. */
export function polluxTurnSource(messages: readonly SourcedMessage[]): 'user' | 'notification' | 'other' {
  const user = messages.some(message => message.source.kind === 'user')
  if (user) return 'user'
  return messages.some(message => message.source.kind === 'gemini-team-notify') ? 'notification' : 'other'
}

export interface WaitingInput<T extends SourcedMessage> {
  readonly user: readonly T[]
  readonly deferred: readonly T[]
  readonly ignored: readonly T[]
  readonly immediate: readonly T[]
}

/** Whether Supervisor may start a normal pollux turn for this team snapshot. */
export function polluxWakeAllowed(state: {
  readonly activeTask?: boolean | undefined
  readonly waitingUser?: boolean | undefined
}): boolean {
  return state.activeTask === true && state.waitingUser !== true
}

/** Separate a waking batch into real user input, held team traffic, and ordinary runtime context. */
export function partitionWaitingInput<T extends SourcedMessage>(
  messages: readonly T[],
  ignoredSettlementSenders: ReadonlySet<string> = new Set(),
): WaitingInput<T> {
  const user: T[] = []
  const deferred: T[] = []
  const ignored: T[] = []
  const immediate: T[] = []
  for (const message of messages) {
    if (message.source.kind === 'user') user.push(message)
    else if (message.source.kind === 'subagent-settled'
      && message.source.senderSessionId !== undefined
      && ignoredSettlementSenders.has(message.source.senderSessionId)) ignored.push(message)
    else if (deferredSources.has(message.source.kind)) deferred.push(message)
    else immediate.push(message)
  }
  return { user, deferred, ignored, immediate }
}

/** Drop ignored lifecycle settlements from the final model-visible step batch. */
export function filterIgnoredSettlements<T extends SourcedMessage>(
  messages: readonly T[],
  ignored: readonly T[],
): T[] {
  const held = new Set(ignored)
  return messages.filter(message => !held.has(message))
}

/** Runtime snapshots alone do not justify spending a model step. */
export function hasBusinessInput(messages: readonly SourcedMessage[]): boolean {
  return messages.some(message =>
    message.source.kind !== 'runtime-context' && message.source.kind !== 'working-directory')
}


/** Roles that may record real user input against the user ledger. */
export type UserInputRole = 'pollux' | 'castor'

export interface PreStepUserInputAdmission {
  readonly role: UserInputRole | undefined
  readonly userInputCount: number
  readonly modelSelection: unknown
  readonly requested: PreStepDecision
  readonly guard: (decision: PreStepDecision) => Promise<PreStepDecision>
  readonly recordAccepted: () => Promise<void>
}

/**
 * Record real Pollux user input only after the host's `next()` and CacheGuard
 * have both admitted the batch. A rejected guard (stop, manual compaction, or
 * deferred compaction) leaves the messages uncharged; successful requeue and
 * re-admission record the same batch once. Non-Pollux roles are never charged.
 */
export async function admitPreStepUserInput(input: PreStepUserInputAdmission): Promise<PreStepDecision> {
  const guarded = input.modelSelection === undefined
    ? input.requested
    : await input.guard(input.requested)
  if (guarded.kind === 'enter' && input.role === 'pollux' && input.userInputCount > 0) {
    await input.recordAccepted()
  }
  return guarded
}
