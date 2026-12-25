import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolsService, defineTool } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import {
  POLLUX_ALLOWED_TOOL_NAMES,
  PolluxToolFilter,
  assertPolluxToolFilter,
  installPolluxToolFilter,
} from '../src/pollux-tools.ts'

const requireFromHere = createRequire(import.meta.url)

// `dsh-scope` is a transitive peer of the installed DSH packages, not a direct
// dependency of this package. Resolve its real rc.1 module from the installed
// DSH package graph for the real-scope fixture.
const scopeModulePath = requireFromHere.resolve('@deepseek-ai/dsh-scope')

async function loadCreateScope(): Promise<(ctx: Context, key: object) => { ctx: Context; dispose(): Promise<void> }> {
  const scope = await import(scopeModulePath)
  return scope.createScope
}

function tool(name: string, description = name): ToolDefinition {
  return defineTool({
    name,
    description,
    parameters: { value: { type: 'string' } },
    output: { schema: { type: 'object', additionalProperties: true, properties: {} }, render: () => [] },
    execute: async () => ({ name }),
  })
}

const POLLUX_NAMES_IN_REGISTRATION_ORDER = [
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

async function fixture() {
  const root = new Context()
  await root.plugin({
    name: 'test-session-projections',
    apply(ctx) {
      ctx.provide('sessionProjections', { register: async () => () => undefined })
    },
  })
  await root.plugin({
    name: 'test-system-prompt',
    apply(ctx) {
      const text = () => ''
      new SystemPrompt(ctx, {
        includeHarnessIdentity: false,
        personaPrefix: { get: text },
        personaSuffix: { get: text },
      } as never)
    },
  })
  await root.plugin({
    name: 'test-tools',
    inject: ['systemPrompt'],
    apply(ctx) {
      new ToolsService(ctx)
    },
  })
  await root.plugin({
    name: 'test-base-root',
    inject: ['tools'],
    apply(ctx) {
      ctx.tools.setRoot(new NativeToolRegistry('base-root'))
    },
  })

  const createScope = await loadCreateScope()
  const polluxKey: { id?: string; kind: string } = { kind: 'pollux-agent' }
  const castorKey: { id?: string; kind: string } = { kind: 'castor-agent' }
  let polluxScope!: { ctx: Context; dispose(): Promise<void> }
  let castorScope!: { ctx: Context; dispose(): Promise<void> }
  await root.plugin({
    name: 'test-agent-scopes',
    inject: ['tools'],
    apply(ctx) {
      polluxScope = createScope(ctx, polluxKey)
      castorScope = createScope(ctx, castorKey)
    },
  })
  const pollux = Object.assign(polluxKey, { id: 'pollux-test', ctx: polluxScope.ctx }) as unknown as Agent
  const castor = Object.assign(castorKey, { id: 'castor-test', ctx: castorScope.ctx }) as unknown as Agent
  return { root, pollux, castor, polluxScope, castorScope }
}

describe('Pollux fixed tool whitelist', () => {
  it('pins exactly 13 explicit Gemini tool names', () => {
    expect([...POLLUX_ALLOWED_TOOL_NAMES].sort()).toEqual([
      'ask_castor', 'correct_castor', 'read_task_list', 'recall_memory', 'reply_castor',
      'reply_user', 'start_work', 'team_finish', 'team_status', 'team_stop',
      'update_task_list', 'wait_team', 'waiting_user',
    ])
    expect(new Set(POLLUX_ALLOWED_TOOL_NAMES).size).toBe(13)
  })

  it('filters Pollux get/getAll, ToolStep capture, and execution while leaving Castor untouched', async () => {
    const { root, pollux, castor } = await fixture()
    try {
      for (const name of POLLUX_NAMES_IN_REGISTRATION_ORDER) pollux.ctx.tools.register(tool(name))
      for (const name of ['mcp__eic_tagn__task_get', 'mcp__omnigraffle__create_shape', 'external_tool', 'late_tool']) {
        pollux.ctx.tools.register(tool(name))
      }
      castor.ctx.tools.register(tool('read_task_list'))
      castor.ctx.tools.register(tool('mcp__eic_tagn__task_get'))
      castor.ctx.tools.register(tool('external_tool'))

      const filter = installPolluxToolFilter(pollux)
      expect(filter).toBeInstanceOf(PolluxToolFilter)
      assertPolluxToolFilter(pollux)

      expect(root.tools.getAll(pollux).map(item => item.name)).toEqual([...POLLUX_NAMES_IN_REGISTRATION_ORDER])
      for (const hidden of ['mcp__eic_tagn__task_get', 'mcp__omnigraffle__create_shape', 'external_tool', 'late_tool']) {
        expect(root.tools.get(hidden, pollux)).toBeUndefined()
        expect(pollux.ctx.tools.get(hidden, pollux)).toBeUndefined()
      }

      const step = ToolStep.capture(root.tools, pollux)
      expect(step.declarations.map(item => item.name)).toEqual([...POLLUX_NAMES_IN_REGISTRATION_ORDER])

      const allowed = await root.tools.execute({
        calls: [{ type: 'tool-call', id: 'allowed-1' as never, name: 'read_task_list', arguments: '{}' }],
        agent: pollux,
        signal: new AbortController().signal,
        toolStep: step,
      })
      expect(allowed.results[0]?.result.isError).toBe(false)

      const hidden = await root.tools.execute({
        calls: [{ type: 'tool-call', id: 'hidden-1' as never, name: 'external_tool', arguments: '{}' }],
        agent: pollux,
        signal: new AbortController().signal,
        toolStep: step,
      })
      expect(hidden.results[0]?.result.isError).toBe(true)
      expect(JSON.stringify(hidden.results[0]?.result.content)).toContain('unknown tool')

      // Castor remains on the original live root with its own registrations.
      expect(root.tools.getAll(castor).map(item => item.name)).toEqual(['read_task_list', 'mcp__eic_tagn__task_get', 'external_tool'])
      expect(root.tools.get('external_tool', castor)).toBeDefined()
      filter.dispose()
    } finally {
      await root.fiber?.dispose?.()
    }
  })

  it('keeps the same final model declaration across dynamic external tool additions and repeated capture', async () => {
    const { root, pollux } = await fixture()
    try {
      for (const name of POLLUX_NAMES_IN_REGISTRATION_ORDER) pollux.ctx.tools.register(tool(name))
      const filter = installPolluxToolFilter(pollux)
      const firstStep = ToolStep.capture(root.tools, pollux)
      const first = await root.systemPrompt.assemble({ scope: pollux, toolStep: firstStep } as never)
      const firstTools = first.tools
      const sortedNames = [...POLLUX_ALLOWED_TOOL_NAMES].sort()
      expect(firstTools.map(item => item.name)).toEqual(sortedNames)
      const firstStepNames = firstStep.declarations.map(item => item.name)

      // Simulate external session-wide/late registrations, dynamic removals,
      // and repeated root/capture/assemble calls.
      const externalA = pollux.ctx.tools.register(tool('mcp__eic_tagn__task_get'))
      const externalB = root.tools.register(tool('root_wide_extra'))
      externalA()
      externalB()
      pollux.ctx.tools.register(tool('mcp__late__tool'))
      filter.enable()
      assertPolluxToolFilter(pollux)

      const secondStep = ToolStep.capture(root.tools, pollux)
      const second = await root.systemPrompt.assemble({ scope: pollux, toolStep: secondStep } as never)
      expect(second.tools).toEqual(firstTools)
      expect(secondStep.declarations.map(item => item.name)).toEqual(firstStepNames)
      expect(secondStep.declarations.map(item => item.name)).toEqual([...POLLUX_NAMES_IN_REGISTRATION_ORDER])
      filter.dispose()
      expect(filter.enabled).toBe(false)
      expect(() => filter.enable()).toThrow(/cannot enable a disposed/)
      const replacement = installPolluxToolFilter(pollux)
      expect(root.tools.getAll(pollux).map(item => item.name)).toEqual([...POLLUX_NAMES_IN_REGISTRATION_ORDER])
      assertPolluxToolFilter(pollux)
      replacement.dispose()
    } finally {
      await root.fiber?.dispose?.()
    }
  })

  it('rejects incomplete or extra tools through the whitelist assertion', async () => {
    const { root, pollux } = await fixture()
    try {
      pollux.ctx.tools.register(tool('read_task_list'))
      const filter = installPolluxToolFilter(pollux)
      expect(() => assertPolluxToolFilter(pollux)).toThrow(/missing/)
      filter.dispose()
    } finally {
      await root.fiber?.dispose?.()
    }
  })

  it('keeps get and getAll aligned with the same ToolDefinition identity', async () => {
    const { root, pollux } = await fixture()
    try {
      const definitions = new Map<string, ToolDefinition>()
      for (const name of POLLUX_NAMES_IN_REGISTRATION_ORDER) {
        definitions.set(name, tool(name))
        pollux.ctx.tools.register(definitions.get(name)!)
      }
      pollux.ctx.tools.register(tool('external_tool'))
      const filter = installPolluxToolFilter(pollux)
      for (const name of POLLUX_NAMES_IN_REGISTRATION_ORDER) {
        expect(root.tools.get(name, pollux)).toBe(definitions.get(name))
        expect(pollux.ctx.tools.get(name, pollux)).toBe(definitions.get(name))
      }
      expect(root.tools.get('external_tool', pollux)).toBeUndefined()
      expect(root.tools.getAll(pollux)).toEqual([...POLLUX_NAMES_IN_REGISTRATION_ORDER].map(name => definitions.get(name)))
      const step = ToolStep.capture(root.tools, pollux)
      for (const definition of step.declarations) expect(definition).toBe(definitions.get(definition.name))
      filter.dispose()
    } finally {
      await root.fiber?.dispose?.()
    }
  })

  it('handles dispose, duplicate install failures, role disable/enable, and failed installation cleanup', async () => {
    const { root, pollux, castor } = await fixture()
    try {
      for (const name of POLLUX_NAMES_IN_REGISTRATION_ORDER) pollux.ctx.tools.register(tool(name))
      castor.ctx.tools.register(tool('castor_tool'))
      const filter = installPolluxToolFilter(pollux)
      expect(() => installPolluxToolFilter(pollux)).toThrow(/failed to install Pollux.*fixed tool whitelist root/)
      filter.disable()
      expect(root.tools.getAll(pollux).some(item => item.name === 'external_tool')).toBe(false)
      const before = root.tools.getAll(pollux).map(item => item.name)
      expect(before).toEqual([...POLLUX_NAMES_IN_REGISTRATION_ORDER])
      expect(root.tools.getAll(castor).map(item => item.name)).toEqual(['castor_tool'])
      filter.dispose()
      filter.dispose()
      expect(filter.enabled).toBe(false)
      expect(() => root.tools.getAll(pollux)).toThrow(/selected tool registry is unavailable/i)
    } finally {
      await root.fiber?.dispose?.()
    }
  })
})

describe('Pollux tool whitelist root lifecycle', () => {
  it('keeps the root available as pass-through after disable and restores whitelist with enable', async () => {
    const { root, pollux } = await fixture()
    try {
      for (const name of POLLUX_NAMES_IN_REGISTRATION_ORDER) pollux.ctx.tools.register(tool(name))
      pollux.ctx.tools.register(tool('external_tool'))
      const filter = installPolluxToolFilter(pollux)
      filter.disable()
      expect(root.tools.getAll(pollux).map(item => item.name)).toContain('external_tool')
      expect(() => assertPolluxToolFilter(pollux)).toThrow(/unexpected/)
      filter.enable()
      expect(root.tools.getAll(pollux).map(item => item.name)).toEqual([...POLLUX_NAMES_IN_REGISTRATION_ORDER])
      expect(() => assertPolluxToolFilter(pollux)).not.toThrow()
      filter.dispose()
    } finally {
      await root.fiber?.dispose?.()
    }
  })

  it('fails visibly when the same scope already has a live root', async () => {
    const { root, pollux } = await fixture()
    try {
      const first = installPolluxToolFilter(pollux)
      expect(() => installPolluxToolFilter(pollux)).toThrow(/failed to install Pollux.*fixed tool whitelist root/)
      first.dispose()
    } finally {
      await root.fiber?.dispose?.()
    }
  })
})
