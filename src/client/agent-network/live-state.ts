import { useEffect, useState } from 'react'
import type { AgentNetworkLiveState } from './model.ts'

const STATE_ROUTE = 'api/dsh-gemini-team/state'

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function liveStateOf(value: unknown): AgentNetworkLiveState | null {
  const root = recordOf(value)
  const state = recordOf(root?.ok === true ? root.value : null)
  const agents = recordOf(state?.agents)
  if (state === null || agents === null || !Array.isArray(state.entries)) return null
  const normalizedAgents: AgentNetworkLiveState['agents'] = {}
  for (const [role, raw] of Object.entries(agents)) {
    const agent = recordOf(raw)
    if (agent === null || typeof agent.sessionId !== 'string' || typeof agent.running !== 'boolean') continue
    normalizedAgents[role] = {
      sessionId: agent.sessionId,
      role: typeof agent.role === 'string' ? agent.role : role,
      running: agent.running,
    }
  }
  const entries: AgentNetworkLiveState['entries'] = []
  for (const raw of state.entries) {
    const entry = recordOf(raw)
    if (entry === null
      || typeof entry.node !== 'string'
      || typeof entry.peer !== 'string'
      || typeof entry.channel !== 'string'
      || typeof entry.balance !== 'number') continue
    entries.push({
      node: entry.node,
      peer: entry.peer,
      channel: entry.channel,
      balance: entry.balance,
    })
  }
  const model = recordOf(state.model)
  const ledger = recordOf(state.ledger)
  const personal = recordOf(ledger?.personal)
  const items = Array.isArray(ledger?.items) ? ledger.items : []
  const personalEntries = Array.isArray(personal?.entries) ? personal.entries : []
  const correctionsOf = (value: unknown) => Array.isArray(value)
    ? value.map(item => recordOf(item)).filter((item): item is Record<string, unknown> => item !== null
      && typeof item.at === 'number' && typeof item.by === 'string' && typeof item.content === 'string')
      .map(item => ({ at: item.at as number, by: item.by as string, content: item.content as string }))
    : []
  const bodyOf = (value: unknown): string | null | undefined => value === null ? null : typeof value === 'string' ? value : undefined
  const parsedLedger: AgentNetworkLiveState['ledger'] = ledger === null ? null : {
    initialized: ledger.initialized === true,
    items: items.flatMap(raw => {
      const item = recordOf(raw)
      return item === null || typeof item.channel !== 'string' || typeof item.from !== 'string' || typeof item.to !== 'string'
        ? [] : [{
          channel: item.channel,
          from: item.from,
          to: item.to,
          ...typeof item.fromName === 'string' ? { fromName: item.fromName } : {},
          ...typeof item.toName === 'string' ? { toName: item.toName } : {},
          ...typeof item.balance === 'number' ? { balance: item.balance } : {},
          body: bodyOf(item.body),
          createdAt: typeof item.createdAt === 'number' ? item.createdAt : null,
          corrections: correctionsOf(item.corrections),
          ...typeof item.guidance === 'string' ? { guidance: item.guidance } : {},
        }]
    }),
    personal: personal === null ? null : {
      ...typeof personal.role === 'string' ? { role: personal.role } : {},
      ...typeof personal.teamNet === 'number' ? { teamNet: personal.teamNet } : {},
      ...typeof personal.userBalance === 'number' ? { userBalance: personal.userBalance } : {},
      entries: personalEntries.flatMap(raw => {
        const entry = recordOf(raw)
        return entry === null || typeof entry.peer !== 'string' || typeof entry.channel !== 'string' || typeof entry.balance !== 'number'
          ? [] : [{
            peer: entry.peer,
            ...typeof entry.peerName === 'string' ? { peerName: entry.peerName } : { peerName: null },
            channel: entry.channel,
            balance: entry.balance,
            body: bodyOf(entry.body),
            createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : null,
            corrections: correctionsOf(entry.corrections),
            ...typeof entry.guidance === 'string' ? { guidance: entry.guidance } : {},
          }]
      }),
    },
    ...typeof ledger.text === 'string' ? { text: ledger.text } : {},
  }
  return {
    activeTask: state.activeTask === true,
    waitingUser: state.waitingUser === true,
    taskList: typeof state.taskList === 'string' ? state.taskList : '',
    entries,
    agents: normalizedAgents,
    model: model === null
      ? null
      : typeof model.castor === 'string' && typeof model.selection === 'string'
        ? { castor: model.castor, selection: model.selection }
        : null,
    ledger: parsedLedger,
    personalLedger: typeof state.personalLedger === 'string' ? state.personalLedger : null,
  }
}

export function useAgentNetworkLiveState(
  sessionId: string | undefined,
  enabled = true,
): AgentNetworkLiveState | null {
  const [state, setState] = useState<AgentNetworkLiveState | null>(null)
  useEffect(() => {
    setState(null)
    if (!enabled || sessionId === undefined || sessionId === '') return undefined
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let controller: AbortController | undefined
    const poll = async (): Promise<void> => {
      controller = new AbortController()
      try {
        const response = await fetch(STATE_ROUTE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId }),
          signal: controller.signal,
        })
        if (response.ok) {
          const next = liveStateOf(await response.json())
          if (!disposed && next !== null) setState(next)
        }
      } catch (error) {
        if (!disposed && !(error instanceof DOMException && error.name === 'AbortError')) {
          // Keep the last observed state through a transient connection failure.
        }
      } finally {
        if (!disposed) timer = setTimeout(() => { void poll() }, 800)
      }
    }
    void poll()
    return () => {
      disposed = true
      controller?.abort()
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [enabled, sessionId])
  return state
}
