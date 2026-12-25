import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolRegistry } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'

/**
 * The complete, fixed set of Gemini tools Pollux may see or call.
 *
 * This list is intentionally static: never derive it from the current visible
 * tools, because MCP/other session-wide registrations must stay hidden from
 * Pollux even when they arrive late.
 */
export const POLLUX_ALLOWED_TOOL_NAMES = [
  'read_task_list',
  'update_task_list',
  'correct_castor',
  'reply_user',
  'waiting_user',
  'wait_team',
  'start_work',
  'ask_castor',
  'reply_castor',
  'team_finish',
  'team_stop',
  'team_status',
  'recall_memory',
] as const

const POLLUX_ALLOWED = new Set<string>(POLLUX_ALLOWED_TOOL_NAMES)

/**
 * Agent-scope root with a fixed Pollux allowlist.
 *
 * get() and getAll() filter the same live NativeToolRegistry registration
 * view, so prompt declarations, ToolStep capture, and execution validation
 * agree. `disable()` leaves the root mounted as a pass-through for an Agent
 * whose role changes away from Pollux; `enable()` restores the allowlist.
 * `dispose()` unloads this scope's root.
 */
export class PolluxToolFilter {
  private readonly native = new NativeToolRegistry('pollux-allowlist-tool-root')
  private active = true
  private disposed = false
  private readonly disposeRoot: () => void

  constructor(private readonly agent: Agent) {
    const root: ToolRegistry = {
      register: tool => this.native.register(tool),
      include: registry => this.native.include(registry),
      get: (name, scope) => (!this.active || POLLUX_ALLOWED.has(name))
        ? this.native.get(name, scope)
        : undefined,
      getAll: scope => {
        const tools = this.native.getAll(scope)
        return this.active ? tools.filter(tool => POLLUX_ALLOWED.has(tool.name)) : tools
      },
    }
    try {
      this.disposeRoot = agent.ctx.tools.setRoot(root)
    } catch (error) {
      throw new Error(
        `Session ${agent.id}: failed to install Pollux's fixed tool whitelist root: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
  }

  /** Whether this root currently enforces the Pollux allowlist. */
  get enabled(): boolean {
    return this.active && !this.disposed
  }

  /** Enable the fixed Pollux allowlist. */
  enable(): void {
    if (this.disposed) throw new Error(
      `Session ${this.agent.id}: cannot enable a disposed Pollux tool whitelist root`,
    )
    this.active = true
  }

  /** Turn off filtering while keeping this scope's root available for role changes away from Pollux. */
  disable(): void {
    if (this.disposed) return
    this.active = false
  }

  /** Unload this scope's root. Repeated calls are safe. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.active = false
    this.disposeRoot()
  }
}

/** Install the fixed Pollux root in the Agent's own scope. */
export function installPolluxToolFilter(agent: Agent): PolluxToolFilter {
  return new PolluxToolFilter(agent)
}

/**
 * Verify that the Agent's root currently reports exactly the fixed Pollux
 * whitelist. Missing or extra tools mean installation or isolation failed.
 */
export function assertPolluxToolFilter(agent: Agent): void {
  const visible = agent.ctx.tools.getAll(agent).map(tool => tool.name)
  const visibleSet = new Set(visible)
  const allowedSet = new Set<string>(POLLUX_ALLOWED_TOOL_NAMES)
  const missing = POLLUX_ALLOWED_TOOL_NAMES.filter(name => !visibleSet.has(name))
  const unexpected = [...new Set(visible)].filter(name => !allowedSet.has(name))
  const wrongOrder = missing.length === 0 && unexpected.length === 0
    && (visible.length !== POLLUX_ALLOWED_TOOL_NAMES.length
      || visible.some((name, index) => name !== POLLUX_ALLOWED_TOOL_NAMES[index]))
  if (missing.length > 0 || unexpected.length > 0 || visible.length !== visibleSet.size || wrongOrder) {
    const details = [
      ...missing.length > 0 ? [`missing ${missing.join(', ')}`] : [],
      ...unexpected.length > 0 ? [`unexpected ${unexpected.join(', ')}`] : [],
      ...visible.length !== visibleSet.size ? ['duplicate tool names'] : [],
      ...wrongOrder ? [`unexpected order ${visible.join(', ')}`] : [],
    ].join('; ')
    throw new Error(`Session ${agent.id}: Pollux tool whitelist is invalid: ${details}`)
  }
}
