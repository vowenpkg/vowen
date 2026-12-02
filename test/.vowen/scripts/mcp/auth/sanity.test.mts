import assert from 'node:assert/strict'
import test from 'node:test'

import { SANITY_MCP_PROVIDER } from '../../../../../.vowen/scripts/mcp/auth/sanity.mts'

test('SANITY_MCP_PROVIDER defines expected hosted OAuth provider metadata', () => {
  assert.deepEqual(SANITY_MCP_PROVIDER, {
    connectOrder: 2,
    serverName: 'vowen-sanity',
    url: 'https://mcp.sanity.io',
    auth: 'oauth',
    setupUrl: 'https://www.sanity.io/manage',
    allowedAuthorizationHosts: ['mcp.sanity.io', 'sanity.io', 'www.sanity.io'],
    clients: {
      claude: { kind: 'oauth' },
      codex: { kind: 'oauth' },
      opencode: { kind: 'oauth' },
    },
  })
  assert.equal(new URL(SANITY_MCP_PROVIDER.url).protocol, 'https:')
  assert.equal(new URL(SANITY_MCP_PROVIDER.setupUrl).protocol, 'https:')
})
