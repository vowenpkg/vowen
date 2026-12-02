import assert from 'node:assert/strict'
import test from 'node:test'

import { MCP_RECOMMEND_TOOL } from '../../../../../.vowen/scripts/mcp/recommendations.mts'
import { INTEGRITY_TOOL } from '../../../../../.vowen/scripts/mcp/vowen/integrity.mts'
import { VOWEN_TOOLS } from '../../../../../.vowen/scripts/mcp/vowen/tools.mts'

test('VOWEN_TOOLS includes imported tools and unique valid schemas', () => {
  assert.equal(VOWEN_TOOLS[0], INTEGRITY_TOOL)
  assert.equal(VOWEN_TOOLS[1], MCP_RECOMMEND_TOOL)
  assert.equal(VOWEN_TOOLS.length, 28)

  const seenNames = new Set<string>()
  for (const tool of VOWEN_TOOLS) {
    assert.equal(typeof tool.name, 'string')
    assert.ok(tool.name.length > 0)
    assert.ok(!seenNames.has(tool.name), `Duplicate tool name: ${tool.name}`)
    seenNames.add(tool.name)

    assert.equal(typeof tool.description, 'string')
    assert.ok(tool.description.length > 0)
    assert.equal(tool.inputSchema.type, 'object')
    assert.equal(typeof tool.inputSchema.properties, 'object')
  }

  assert.deepEqual(
    VOWEN_TOOLS.map(tool => tool.name),
    [
      INTEGRITY_TOOL.name,
      MCP_RECOMMEND_TOOL.name,
      'hook_bypass',
      'file_ownership',
      'who_owns',
      'claim_paths',
      'release_paths',
      'handoff_paths',
      'list_claims',
      'agent_inbox',
      'agent_message',
      'agent_acknowledge',
      'spend_usage',
      'auth_status',
      'check',
      'preflight',
      'prime_roster',
      'coverage_report',
      'lint',
      'run_tests',
      'check_types',
      'format',
      'optimize_svg',
      'check_brand',
      'generate_logo',
      'generate_favicon',
      'fix_mermaid_diagrams',
      'render_icon',
    ],
  )
})

test('VOWEN_TOOLS preserves coordination identity and tool-specific schema constraints', () => {
  const byName = new Map(VOWEN_TOOLS.map(tool => [tool.name, tool]))

  const hookBypass = byName.get('hook_bypass')
  assert.ok(hookBypass)
  assert.deepEqual(hookBypass.annotations, { readOnlyHint: true })
  assert.equal(hookBypass.inputSchema.additionalProperties, false)
  assert.deepEqual(hookBypass.inputSchema.required, ['query'])

  for (const coordName of [
    'who_owns',
    'claim_paths',
    'release_paths',
    'handoff_paths',
    'list_claims',
    'agent_inbox',
    'agent_message',
    'agent_acknowledge',
  ]) {
    const tool = byName.get(coordName)
    assert.ok(tool, `Missing coordination tool: ${coordName}`)
    const props = tool.inputSchema.properties as Record<
      string,
      Record<string, unknown>
    >
    assert.deepEqual(props.harness?.enum, ['claude', 'codex', 'opencode'])
    assert.equal(props.sessionId?.type, 'string')
  }

  const spendUsage = byName.get('spend_usage')
  assert.ok(spendUsage)
  const spendProps = spendUsage.inputSchema.properties as Record<
    string,
    Record<string, unknown>
  >
  assert.deepEqual(spendProps.harness?.enum, ['codex', 'claude', 'unknown'])
  assert.equal(spendProps.windowDays?.default, 30)

  const fixMermaid = byName.get('fix_mermaid_diagrams')
  assert.ok(fixMermaid)
  assert.deepEqual(fixMermaid.inputSchema.required, ['file'])
})
