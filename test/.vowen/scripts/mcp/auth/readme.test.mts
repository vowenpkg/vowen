import assert from 'node:assert/strict'
import test from 'node:test'

import { README_MCP_PROVIDER } from '../../../../../.vowen/scripts/mcp/auth/readme.mts'

test('README_MCP_PROVIDER defines expected hosted API-key provider metadata', () => {
  assert.deepEqual(README_MCP_PROVIDER, {
    connectOrder: 1,
    serverName: 'vowen-readme',
    url: 'https://docs.readme.com/mcp',
    auth: 'api-key',
    apiKeyEnv: 'README_API_KEY',
    setupUrl: 'https://dash.readme.com',
    allowedAuthorizationHosts: ['dash.readme.com'],
    clients: {
      claude: { kind: 'api-key-env' },
      codex: { kind: 'api-key-env' },
      opencode: { kind: 'api-key-env' },
    },
  })
  assert.equal(new URL(README_MCP_PROVIDER.url).protocol, 'https:')
  assert.equal(new URL(README_MCP_PROVIDER.setupUrl).protocol, 'https:')
})
