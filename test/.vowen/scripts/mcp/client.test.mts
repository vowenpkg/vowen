import assert from 'node:assert/strict'
import test from 'node:test'

import { resolveMcpClientIdentity } from '../../../../.vowen/scripts/mcp/client.mts'

test('resolveMcpClientIdentity handles explicit VOWEN_MCP_CLIENT values and validation', () => {
  assert.equal(resolveMcpClientIdentity({}), undefined)
  assert.equal(
    resolveMcpClientIdentity({ VOWEN_MCP_CLIENT: 'claude' }),
    'claude',
  )
  assert.equal(resolveMcpClientIdentity({ VOWEN_MCP_CLIENT: 'codex' }), 'codex')
  assert.equal(
    resolveMcpClientIdentity({ VOWEN_MCP_CLIENT: 'opencode' }),
    'opencode',
  )

  assert.throws(
    () => resolveMcpClientIdentity({ VOWEN_MCP_CLIENT: 'cursor' }),
    /Invalid MCP client identity\. Where: VOWEN_MCP_CLIENT\. Saw "cursor"/u,
  )
})

test('resolveMcpClientIdentity detects clients from harness environment variables', () => {
  assert.equal(resolveMcpClientIdentity({ CODEX_THREAD_ID: 't-1' }), 'codex')
  assert.equal(
    resolveMcpClientIdentity({ CODEX_INTERNAL_ORIGINATOR: 'codex-cli' }),
    'codex',
  )
  assert.equal(resolveMcpClientIdentity({ CLAUDECODE: '1' }), 'claude')
  assert.equal(resolveMcpClientIdentity({ CLAUDECODE: '0' }), undefined)
  assert.equal(
    resolveMcpClientIdentity({ CLAUDE_CODE_ENTRYPOINT: 'cli' }),
    'claude',
  )
  assert.equal(
    resolveMcpClientIdentity({ OPENCODE_CONFIG: '/tmp/opencode.json' }),
    'opencode',
  )
  assert.equal(
    resolveMcpClientIdentity({ OPENCODE_CONFIG_CONTENT: '{}' }),
    'opencode',
  )
  assert.equal(
    resolveMcpClientIdentity({ OPENCODE_CONFIG_DIR: '/tmp/opencode' }),
    'opencode',
  )
})

test('resolveMcpClientIdentity detects clients from normalized clientInfo.name', () => {
  assert.equal(resolveMcpClientIdentity({}, { name: 'Claude Code' }), 'claude')
  assert.equal(resolveMcpClientIdentity({}, { name: 'claude' }), 'claude')
  assert.equal(resolveMcpClientIdentity({}, { name: 'OpenAI Codex' }), 'codex')
  assert.equal(resolveMcpClientIdentity({}, { name: 'codex' }), 'codex')
  assert.equal(
    resolveMcpClientIdentity({}, { name: 'OpenCode CLI' }),
    'opencode',
  )
  assert.equal(resolveMcpClientIdentity({}, { name: 'opencode' }), 'opencode')
  assert.equal(
    resolveMcpClientIdentity({}, { name: 'Other Client' }),
    undefined,
  )
  assert.equal(resolveMcpClientIdentity({}, { name: 42 }), undefined)
  assert.equal(resolveMcpClientIdentity({}, {}), undefined)
})

test('resolveMcpClientIdentity rejects conflicts between explicit and detected or multiple detected clients', () => {
  assert.equal(
    resolveMcpClientIdentity(
      { VOWEN_MCP_CLIENT: 'claude', CLAUDECODE: '1' },
      { name: 'Claude Code' },
    ),
    'claude',
  )

  assert.throws(
    () =>
      resolveMcpClientIdentity({
        VOWEN_MCP_CLIENT: 'claude',
        CODEX_THREAD_ID: 't-1',
      }),
    /MCP client identity conflict/u,
  )

  assert.throws(
    () =>
      resolveMcpClientIdentity(
        { VOWEN_MCP_CLIENT: 'opencode' },
        { name: 'Codex' },
      ),
    /MCP client identity conflict/u,
  )

  assert.throws(
    () =>
      resolveMcpClientIdentity({
        CLAUDECODE: '1',
        CODEX_THREAD_ID: 't-1',
      }),
    /MCP client detection failed/u,
  )

  assert.throws(
    () =>
      resolveMcpClientIdentity(
        { OPENCODE_CONFIG_DIR: '/tmp/oc' },
        { name: 'Claude' },
      ),
    /MCP client detection failed/u,
  )
})
