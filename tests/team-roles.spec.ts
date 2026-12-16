import { describe, expect, it } from 'vitest'
import { rolePromptOverridesSchema, snapshotSchema, teamRoles } from '../src/state/schema.ts'

describe('two-agent team roles', () => {
  it('contains only Pollux and Castor', () => {
    expect(teamRoles).toEqual(['pollux', 'castor'])
  })

  it('accepts a Pollux snapshot with one Castor binding', () => {
    const parsed = snapshotSchema.safeParse({
      schemaVersion: 1,
      revision: 1,
      rootSessionId: 'pollux',
      sessionId: 'pollux',
      role: 'pollux',
      activeTask: false,
      waitingUser: false,
      castor: { childId: 'castor', messageId: 'ready' },
    })
    expect(parsed.success).toBe(true)
  })

  it('keeps role prompt overrides in the global schema', () => {
    const parsed = rolePromptOverridesSchema.safeParse({
      pollux: 'custom pollux',
      castor: 'custom castor',
    })
    expect(parsed.success).toBe(true)
  })

  it('rejects Castor using the root Session', () => {
    const parsed = snapshotSchema.safeParse({
      schemaVersion: 1,
      revision: 1,
      rootSessionId: 'pollux',
      sessionId: 'pollux',
      role: 'castor',
    })
    expect(parsed.success).toBe(false)
  })
})
