import assert from 'node:assert/strict'
import test from 'node:test'

import { REFERO_MCP_PROVIDER } from '../../../../../.vowen/scripts/mcp/auth/refero.mts'

test('REFERO_MCP_PROVIDER defines expected hosted OAuth provider metadata', () => {
  assert.deepEqual(REFERO_MCP_PROVIDER, {
    connectOrder: 3,
    serverName: 'vowen-refero',
    url: 'https://api.refero.design/mcp',
    auth: 'oauth',
    setupUrl: 'https://refero.design/mcp',
    allowedAuthorizationHosts: ['refero.design', 'api.refero.design'],
    clients: {
      claude: { kind: 'oauth' },
      codex: { kind: 'oauth' },
      opencode: { kind: 'oauth' },
    },
  })
  assert.equal(new URL(REFERO_MCP_PROVIDER.url).protocol, 'https:')
  assert.equal(new URL(REFERO_MCP_PROVIDER.setupUrl).protocol, 'https:')
})
