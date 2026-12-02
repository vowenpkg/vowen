import assert from 'node:assert/strict'
import test from 'node:test'

import {
  resolveToolName,
  TOOL_NAMES,
  toClaudeCodeArgs,
} from '../../../../../../.vowen/scripts/gen/_shared/opencode/tool.mts'

test('resolveToolName maps built-in OpenCode tools and vowen MCP tools', () => {
  for (const [openCodeName, claudeName] of Object.entries(TOOL_NAMES)) {
    assert.equal(resolveToolName(openCodeName), claudeName)
  }

  assert.equal(
    resolveToolName('vowen-security_scan-Pkg1'),
    'mcp__vowen-security__scan-Pkg1',
  )
  assert.equal(resolveToolName('unknown'), undefined)
  assert.equal(resolveToolName('other-server_tool'), undefined)
  assert.equal(resolveToolName('vowen-_tool'), undefined)
  assert.equal(resolveToolName('vowen-app_'), undefined)
  assert.equal(resolveToolName('vowen-app_bad_name'), undefined)
})

test('toClaudeCodeArgs normalizes keys and tool-specific argument aliases', () => {
  assert.equal(toClaudeCodeArgs('read', null), undefined)
  assert.equal(toClaudeCodeArgs('read', undefined), undefined)
  assert.equal(toClaudeCodeArgs('read', 'text'), undefined)
  assert.equal(toClaudeCodeArgs('read', 42), undefined)

  assert.deepEqual(
    toClaudeCodeArgs('read', { lineLimit: 20, path: 'src/index.ts' }),
    {
      file_path: 'src/index.ts',
      line_limit: 20,
      path: 'src/index.ts',
    },
  )
  assert.deepEqual(toClaudeCodeArgs('edit', { path: 'a.ts' }), {
    file_path: 'a.ts',
    path: 'a.ts',
  })
  assert.deepEqual(toClaudeCodeArgs('write', { content: 'hi' }), {
    content: 'hi',
  })

  assert.deepEqual(
    toClaudeCodeArgs('bash', { commandText: 'ls', workdir: '/tmp' }),
    {
      command_text: 'ls',
      cwd: '/tmp',
      workdir: '/tmp',
    },
  )
  assert.deepEqual(toClaudeCodeArgs('shell', { workdir: '/work' }), {
    cwd: '/work',
    workdir: '/work',
  })

  assert.deepEqual(toClaudeCodeArgs('patch', { patch: '*** Begin Patch' }), {
    input: '*** Begin Patch',
    patch: '*** Begin Patch',
  })
  assert.deepEqual(toClaudeCodeArgs('execute', { code: 'echo hi' }), {
    code: 'echo hi',
    command: 'echo hi',
  })
  assert.deepEqual(toClaudeCodeArgs('glob', { pattern: '*.mts' }), {
    pattern: '*.mts',
  })
})
