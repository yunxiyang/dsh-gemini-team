import { describe, expect, it } from 'vitest'
import {
  agentNetworkFromSnapshot,
  applyAgentNetworkState,
  type AgentNetworkForest,
} from '../src/client/agent-network/model.ts'
import { sessionStatusOf } from '../src/client/agent-network/status.ts'

function forest(): AgentNetworkForest {
  return {
    activeTask: true,
    waitingUser: false,
    edges: [],
    nodes: [{
      id: 'pollux',
      label: 'pollux',
      depth: 0,
      family: 0,
      running: false,
      runtimeState: 'idle',
      completed: true,
      current: true,
      tokens: 0,
      percent: null,
      parts: [],
      billed: 0,
      ledgerBalance: 0,
      durationMs: 0,
      steps: 1,
    }],
  }
}

describe('agent network working state', () => {
  it('keeps a running Agent visible while activeTask is false', () => {
    const current = forest()
    current.activeTask = false
    current.nodes[0]!.running = true

    const next = applyAgentNetworkState(current, {
      activeTask: false,
      waitingUser: false,
      entries: [],
      agents: {
        pollux: { sessionId: 'pollux', role: 'pollux', running: true },
      },
    })

    expect(next?.nodes[0]).toMatchObject({ running: true, runtimeState: 'running' })
    expect(sessionStatusOf(false, true)).toBe('working')
  })

  it('does not report working for an idle team activity', () => {
    expect(sessionStatusOf(false, false)).toBe('idle')
    expect(sessionStatusOf(true, false)).toBe('waiting-user')
  })

  it('labels the two Agent roles from preset state', () => {
    const snapshot = agentNetworkFromSnapshot({
      byId: {
        pollux: {
          running: false,
          updatedAt: 0,
          displayTitle: '主会话',
          projectionValues: { agentPreset: 'pollux' },
        },
        castor: {
          running: false,
          updatedAt: 0,
          origin: 'subagent',
          parentId: 'pollux',
          displayTitle: 'Castor',
          projectionValues: { agentPreset: 'castor' },
        },
      },
    }, 'pollux')

    expect(snapshot?.nodes.map(node => node.label)).toEqual(['pollux', 'castor'])
  })
})
