import { describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { Interactions } from '../src/interactions.ts'
import { roleInstructions, type Role } from '../src/roles.ts'
import { installTeamTools } from '../src/tools.ts'

function toolsFor(role: Role): ToolDefinition[] {
  const tools: ToolDefinition[] = []
  const agent = {
    ctx: {
      tools: {
        register(tool: ToolDefinition) {
          tools.push(tool)
          return () => undefined
        },
      },
    },
  } as unknown as Agent
  installTeamTools(agent, role, {} as Interactions)
  return tools
}

describe('two-agent tool boundaries', () => {
  it('gives Castor the report tools for Pollux', () => {
    const names = toolsFor('castor').map(tool => tool.name)
    expect(names).toContain('team_handoff')
    expect(names).toContain('report_pollux_msg')
    expect(names).toContain('report_pollux_result')
    expect(names).toContain('report_pollux_failure')
    expect(names).toContain('run_checks')
  })

  it('keeps Pollux on terminal and task-list tools', () => {
    const names = toolsFor('pollux').map(tool => tool.name)
    expect(names).toContain('reply_user')
    expect(names).toContain('waiting_user')
    expect(names).toContain('start_work')
    expect(names).toContain('ask_castor')
    expect(names).not.toContain('report_pollux_result')
  })

  it('keeps both role prompts on the same two-agent boundary', () => {
    expect(roleInstructions.pollux).toContain('Castor')
    expect(roleInstructions.pollux).not.toContain('成员')
    expect(roleInstructions.castor).toContain('report_pollux_result')
    expect(roleInstructions.castor).not.toContain('成员')
  })
})
