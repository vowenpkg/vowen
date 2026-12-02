import assert from 'node:assert/strict'
import test from 'node:test'

import { LINEAR_MCP_PROVIDER } from '../../../../../.vowen/scripts/mcp/auth/linear.mts'

test('LINEAR_MCP_PROVIDER defines expected hosted OAuth provider metadata', () => {
  assert.deepEqual(LINEAR_MCP_PROVIDER, {
    connectOrder: 5,
    serverName: 'vowen-linear',
    url: 'https://mcp.linear.app/mcp',
    auth: 'oauth',
    setupUrl: 'https://linear.app',
    allowedAuthorizationHosts: ['linear.app', 'mcp.linear.app'],
    clients: {
      claude: { kind: 'oauth' },
      codex: { kind: 'oauth' },
      opencode: { kind: 'oauth' },
    },
  })
  assert.equal(new URL(LINEAR_MCP_PROVIDER.url).protocol, 'https:')
  assert.equal(new URL(LINEAR_MCP_PROVIDER.setupUrl).protocol, 'https:')
})
