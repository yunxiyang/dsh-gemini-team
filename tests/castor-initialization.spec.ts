import { SessionId } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import {
  castorInitializationMessageIdOf,
  isCastorInitializationMessage,
  readyMessage,
  TeamService,
} from '../src/team.ts'

const rootId = SessionId('pollux-root')

function message(texts: readonly string[], source: {
  readonly kind: string
  readonly senderSessionId?: string
} = { kind: 'agent-message', senderSessionId: rootId }) {
  return {
    id: 'initialization-message',
    content: texts.map(text => ({ type: 'text' as const, text })),
    source,
  }
}

describe('Castor initialization message', () => {
  it('recognizes the DSH relay prefix and current handshake as separate text blocks', () => {
    expect(isCastorInitializationMessage(message([
      'Agent lead sent a message: ',
      readyMessage,
    ]), rootId)).toBe(true)
  })

  it('recognizes the legacy handshake already present in persisted Child logs', () => {
    expect(isCastorInitializationMessage(message([
      'Agent lead sent a message: ',
      'Castor 会话已就绪。接收 Pollux 的工作并直接执行。',
    ]), rootId)).toBe(true)
  })

  it('rejects the same text from another sender', () => {
    expect(isCastorInitializationMessage(message([
      'Agent lead sent a message: ',
      readyMessage,
    ], {
      kind: 'agent-message',
      senderSessionId: 'other-root',
    }), rootId)).toBe(false)
  })

  it('finds the persisted initialization message id', () => {
    expect(castorInitializationMessageIdOf({
      type: 'agent/inbox/spliced',
      data: {
        target: 'next-turn',
        inserted: [message([
          'Agent lead sent a message: ',
          readyMessage,
        ])],
      },
    }, rootId)).toBe('initialization-message')
  })

  it('repairs a persisted Castor binding that has no initialization message id', async () => {
    const childId = SessionId('castor-child')
    const root = {
      id: rootId,
      session: {},
    } as never
    let rootState: {
      schemaVersion: 1
      revision: number
      rootSessionId: SessionId
      sessionId: SessionId
      role: 'pollux'
      activeTask: boolean
      waitingUser: boolean
      castor: { childId: SessionId; messageId?: string }
    } = {
      schemaVersion: 1,
      revision: 2,
      rootSessionId: rootId,
      sessionId: rootId,
      role: 'pollux',
      activeTask: false,
      waitingUser: false,
      castor: { childId },
    }
    const observation = {
      header: { parentSession: rootId },
      projections: { values: { agentPreset: 'castor' } },
      events: [{
        type: 'agent/inbox/spliced',
        seq: 6,
        time: 1,
        data: {
          target: 'next-turn',
          inserted: [message([
            'Agent lead sent a message: ',
            'Castor 会话已就绪。接收 Pollux 的工作并直接执行。',
          ])],
        },
      }],
      [Symbol.dispose]: () => undefined,
    }
    const store = {
      read: () => rootState,
      readStored: async (id: SessionId) => id === childId
        ? { role: 'castor', rootSessionId: rootId }
        : null,
      withTeamLock: async (
        _rootId: SessionId,
        use: (tx: {
          update(
            subject: unknown,
            update: (current: typeof rootState) => typeof rootState,
          ): Promise<typeof rootState>
        }) => Promise<unknown>,
      ) => use({
        update: async (_subject, update) => {
          rootState = update(rootState)
          return rootState
        },
      }),
    }
    const ctx = {
      subagents: {
        rootOf: () => root,
        listDescendants: async () => [{
          id: childId,
          kind: 'child',
          mode: 'continuable',
          parentId: rootId,
          path: 'castor',
          name: 'castor',
        }],
      },
      sessionPersistence: { stat: async () => ({}) },
      sessionQuery: { observeSession: async () => observation },
    }

    await new TeamService(ctx as never, store as never).ensureTeam(
      root,
      new AbortController().signal,
    )

    expect(rootState.castor.messageId).toBe('initialization-message')
  })
})
