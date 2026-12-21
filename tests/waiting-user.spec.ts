import { describe, expect, it } from 'vitest'
import {
  polluxWakeAllowed,
  filterIgnoredSettlements,
  hasBusinessInput,
  partitionWaitingInput,
  polluxTurnSource,
} from '../src/waiting-user.ts'

function message(kind: string, senderSessionId?: string) {
  return { source: { kind, ...senderSessionId === undefined ? {} : { senderSessionId } } }
}

describe('waiting-user input partition', () => {
  it('blocks pollux wakes while a user question is pending', () => {
    expect(polluxWakeAllowed({ activeTask: true, waitingUser: true })).toBe(false)
    expect(polluxWakeAllowed({ activeTask: true, waitingUser: false })).toBe(true)
    expect(polluxWakeAllowed({ activeTask: false, waitingUser: false })).toBe(false)
  })

  it('separates real user input from team traffic', () => {
    const user = message('user')
    const agent = message('agent-message')
    const notify = message('gemini-team-notify')
    const settlement = message('subagent-settled')
    const supervisor = message('gemini-team-supervisor')
    const runtime = message('working-directory')

    const result = partitionWaitingInput([supervisor, agent, notify, runtime, user, settlement])

    expect(result.user).toEqual([user])
    expect(result.deferred).toEqual([supervisor, agent, notify, settlement])
    expect(result.ignored).toEqual([])
    expect(result.immediate).toEqual([runtime])
  })

  it('keeps an internal-only wake as deferred input', () => {
    const agent = message('agent-message')
    const result = partitionWaitingInput([agent])

    expect(result.user).toEqual([])
    expect(result.deferred).toEqual([agent])
    expect(result.ignored).toEqual([])
    expect(result.immediate).toEqual([])
  })

  it('ignores only fixed-team settlement senders', () => {
    const fixed = message('subagent-settled', 'fixed-castor')
    const other = message('subagent-settled', 'other-child')
    const result = partitionWaitingInput([fixed, other], new Set(['fixed-castor']))

    expect(result.ignored).toEqual([fixed])
    expect(result.deferred).toEqual([other])
  })

  it('treats runtime snapshots without business input as an empty step', () => {
    const settlement = message('subagent-settled', 'fixed-castor')
    const runtime = message('runtime-context')
    const filtered = filterIgnoredSettlements([settlement, runtime], [settlement])

    expect(filtered).toEqual([runtime])
    expect(hasBusinessInput(filtered)).toBe(false)
    expect(hasBusinessInput([message('agent-message')])).toBe(true)
  })

  it('classifies Pollux turns from their admitted user input', () => {
    expect(polluxTurnSource([message('gemini-team-notify')])).toBe('notification')
    expect(polluxTurnSource([message('user')])).toBe('user')
    expect(polluxTurnSource([message('gemini-team-notify'), message('user')])).toBe('user')
    expect(polluxTurnSource([message('working-directory')])).toBe('other')
  })
})
