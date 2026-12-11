import type { Context } from '@deepseek-ai/cordis'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { CommandContribution } from '@deepseek-ai/dsh-client-ui-commands/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

const CASTOR_COMPACT_ROUTE = 'api/dsh-gemini-team/castor-compact'

function sessionsOf(ctx: Context): ISessions | undefined {
  return ctx.get('sessions') as unknown as ISessions | undefined
}

function notify(ctx: Context, sessionId: SessionId, level: 'info' | 'error', text: string): void {
  const sessions = sessionsOf(ctx)
  const actx = sessions?.scope(sessionId)
  if (actx === undefined) return
  const conversation = actx.get('conversation')
  conversation?.input.for(actx).notify(level, text)
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function failureOf(value: unknown): string {
  const root = recordOf(value)
  const error = recordOf(root?.error)
  return typeof error?.message === 'string' ? error.message : 'manual compaction failed'
}

async function executeCompact(ctx: Context, sessionId: SessionId): Promise<void> {
  notify(ctx, sessionId, 'info', '正在压缩 Castor 上下文…')
  try {
    const response = await fetch(CASTOR_COMPACT_ROUTE, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    })
    const body: unknown = await response.json()
    if (!response.ok || recordOf(body)?.ok !== true) throw new Error(failureOf(body))
  } catch (error: unknown) {
    notify(
      ctx,
      sessionId,
      'error',
      `manual compaction failed: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

function isCastor(ctx: Context, sessionId: SessionId): boolean {
  const sessions = sessionsOf(ctx)
  if (sessions?.subagentAddress(sessionId) === undefined) return false
  const preset = sessions.binding(sessionId)?.session.projections.faceOf('agentPreset').getSnapshot()
  return preset === 'castor'
}

export function registerSubagentCompactCommand(ctx: Context): () => void {
  return ctx.effect(() => ctx.commandUi.register({
    name: 'compact',
    label: () => '压缩上下文',
    description: () => '压缩 Castor 会话中较早的历史',
    available: session => isCastor(ctx, session.sessionId),
    ui: {
      kind: 'action',
      run: session => {
        void executeCompact(ctx, session.sessionId)
      },
    },
  } satisfies CommandContribution), 'gemini-team: Castor compact command')
}
