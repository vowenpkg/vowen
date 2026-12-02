import assert from 'node:assert/strict'
import test from 'node:test'

import { NOTION_MCP_PROVIDER } from '../../../../../.vowen/scripts/mcp/auth/notion.mts'

test('NOTION_MCP_PROVIDER defines expected hosted OAuth provider metadata', () => {
  assert.deepEqual(NOTION_MCP_PROVIDER, {
    connectOrder: 4,
    serverName: 'vowen-notion',
    url: 'https://mcp.notion.com/mcp',
    auth: 'oauth',
    setupUrl: 'https://mcp.notion.com',
    allowedAuthorizationHosts: ['app.notion.com', 'mcp.notion.com'],
    clients: {
      claude: { kind: 'oauth' },
      codex: { kind: 'oauth' },
      opencode: { kind: 'oauth' },
    },
  })
  assert.equal(new URL(NOTION_MCP_PROVIDER.url).protocol, 'https:')
  assert.equal(new URL(NOTION_MCP_PROVIDER.setupUrl).protocol, 'https:')
})
