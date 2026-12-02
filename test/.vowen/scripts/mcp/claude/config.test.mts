import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SPAWN_MTS_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../../.vowen/scripts/ai/spawn.mts', import.meta.url),
  ),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/mcp/claude/config.mts') &&
      specifier === '../../ai/spawn.mjs'
    ) {
      return { shortCircuit: true, url: SPAWN_MTS_URL }
    }
    return nextResolve(specifier, context)
  },
})

const {
  CLAUDE_NATIVE_CALLBACK_ID,
  CLAUDE_NATIVE_HOOK_EVENT,
  CLAUDE_NATIVE_MAX_MESSAGE_BYTES,
  CLAUDE_NATIVE_PROMPT,
  claudeNativeHookArgs,
  claudeNativeHookEnv,
  claudeNativeHookProblem,
} = await import('../../../../../.vowen/scripts/mcp/claude/config.mts')

const { VOWEN_ENV } =
  await import('../../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/env.mts')

test.after(() => {
  hooks.deregister()
})

const baseStdioConfig = {
  cwd: '/tmp/repo',
  input: { channel: 'general', nested: [{ ok: true }] },
  server: { args: ['server.mjs'], command: 'node', kind: 'stdio' as const },
  serverName: 'vowen-slack',
  timeoutMs: 2500,
  toolName: 'post_message',
}

test('claudeNativeHookProblem validates timeout, names, and hook substitution markers', () => {
  assert.equal(claudeNativeHookProblem(baseStdioConfig), undefined)

  for (const timeoutMs of [0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.match(
      claudeNativeHookProblem({ ...baseStdioConfig, timeoutMs }) ?? '',
      /invalid native hook deadline/,
    )
  }

  for (const field of [
    { cwd: '' },
    { serverName: '' },
    { toolName: '' },
    { input: { text: 'hello ${HOME}' } },
    { input: { items: ['ok', { deep: '${SECRET}' }] } },
    { input: { '${KEY}': 'value' } },
  ]) {
    assert.match(
      claudeNativeHookProblem({ ...baseStdioConfig, ...field }) ?? '',
      /invalid native hook request/,
    )
  }
})

test('claudeNativeHookArgs formats stdio and HTTP MCP configs and clamps hook timeout', () => {
  assert.equal(CLAUDE_NATIVE_CALLBACK_ID, 'vowen_native_hook_block')
  assert.equal(CLAUDE_NATIVE_HOOK_EVENT, 'UserPromptSubmit')
  assert.equal(CLAUDE_NATIVE_MAX_MESSAGE_BYTES, 1024 * 1024)
  assert.equal(CLAUDE_NATIVE_PROMPT, 'Run the configured native MCP hook.')

  const stdioArgs = claudeNativeHookArgs({
    ...baseStdioConfig,
    timeoutMs: 500,
  })
  const settingsIndex = stdioArgs.indexOf('--settings')
  assert.notEqual(settingsIndex, -1)
  const settings = JSON.parse(stdioArgs[settingsIndex + 1]!) as {
    hooks: Record<string, Array<{ hooks: Array<Record<string, unknown>> }>>
  }
  assert.deepEqual(settings.hooks[CLAUDE_NATIVE_HOOK_EVENT]?.[0]?.hooks[0], {
    input: baseStdioConfig.input,
    server: 'vowen-slack',
    timeout: 1,
    tool: 'post_message',
    type: 'mcp_tool',
  })

  const mcpConfigIndex = stdioArgs.indexOf('--mcp-config')
  assert.notEqual(mcpConfigIndex, -1)
  assert.deepEqual(JSON.parse(stdioArgs[mcpConfigIndex + 1]!), {
    mcpServers: {
      'vowen-slack': {
        args: ['server.mjs'],
        command: 'node',
        type: 'stdio',
      },
    },
  })

  assert.ok(stdioArgs.includes('--strict-mcp-config'))
  assert.ok(stdioArgs.includes('--setting-sources='))
  assert.ok(stdioArgs.includes('--restricted'))

  const plainHttpArgs = claudeNativeHookArgs({
    ...baseStdioConfig,
    server: { kind: 'http', url: 'https://mcp.example.com/mcp' },
    timeoutMs: 2500,
  })
  const plainMcpIndex = plainHttpArgs.indexOf('--mcp-config')
  assert.deepEqual(JSON.parse(plainHttpArgs[plainMcpIndex + 1]!), {
    mcpServers: {
      'vowen-slack': {
        type: 'http',
        url: 'https://mcp.example.com/mcp',
      },
    },
  })
  const plainSettingsIndex = plainHttpArgs.indexOf('--settings')
  const plainSettings = JSON.parse(plainHttpArgs[plainSettingsIndex + 1]!) as {
    hooks: Record<string, Array<{ hooks: Array<{ timeout: number }> }>>
  }
  assert.equal(
    plainSettings.hooks[CLAUDE_NATIVE_HOOK_EVENT]?.[0]?.hooks[0]?.timeout,
    3,
  )

  const authHttpArgs = claudeNativeHookArgs({
    ...baseStdioConfig,
    server: {
      bearerTokenEnv: 'MCP_BEARER_TOKEN',
      kind: 'http',
      oauth: { callbackPort: 3118, clientId: 'cid-123' },
      url: 'https://mcp.slack.com/mcp',
    },
  })
  const authMcpIndex = authHttpArgs.indexOf('--mcp-config')
  assert.deepEqual(JSON.parse(authHttpArgs[authMcpIndex + 1]!), {
    mcpServers: {
      'vowen-slack': {
        headers: {
          Authorization: 'Bearer {env:MCP_BEARER_TOKEN}',
        },
        oauth: { callbackPort: 3118, clientId: 'cid-123' },
        type: 'http',
        url: 'https://mcp.slack.com/mcp',
      },
    },
  })
})

test('claudeNativeHookEnv strips CLAUDECODE, applies VOWEN_ENV, and sets entrypoint', () => {
  const customEnv = claudeNativeHookEnv({
    ...baseStdioConfig,
    env: { CLAUDECODE: '1', CUSTOM_VAR: 'keep' },
  })
  assert.equal(customEnv['CLAUDECODE'], undefined)
  assert.equal(customEnv['CUSTOM_VAR'], 'keep')
  assert.equal(customEnv['CLAUDE_CODE_ENTRYPOINT'], 'vowen-native-mcp-hook')
  for (const knob of VOWEN_ENV) {
    assert.equal(customEnv[knob.name], knob.value)
  }

  const prevClaudeCode = process.env['CLAUDECODE']
  process.env['CLAUDECODE'] = 'nested'
  try {
    const inheritedEnv = claudeNativeHookEnv(baseStdioConfig)
    assert.equal(inheritedEnv['CLAUDECODE'], undefined)
    assert.equal(
      inheritedEnv['CLAUDE_CODE_ENTRYPOINT'],
      'vowen-native-mcp-hook',
    )
  } finally {
    if (prevClaudeCode === undefined) {
      delete process.env['CLAUDECODE']
    } else {
      process.env['CLAUDECODE'] = prevClaudeCode
    }
  }
})
