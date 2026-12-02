import assert from 'node:assert/strict'
import test from 'node:test'

import { SLACK_MCP_PROVIDER } from '../../../../../.vowen/scripts/mcp/auth/slack.mts'

test('SLACK_MCP_PROVIDER exposes expected Slack MCP configuration and OAuth clients', () => {
  assert.equal(SLACK_MCP_PROVIDER.connectOrder, 0)
  assert.equal(SLACK_MCP_PROVIDER.serverName, 'feet-slack')
  assert.equal(SLACK_MCP_PROVIDER.url, 'https://mcp.slack.com/mcp')
  assert.equal(SLACK_MCP_PROVIDER.auth, 'oauth')
  assert.equal(SLACK_MCP_PROVIDER.localServerName, 'vowen-slack')
  assert.equal(
    SLACK_MCP_PROVIDER.setupUrl,
    'https://docs.slack.dev/ai/slack-mcp-server/connect-to-harnesses/',
  )
  assert.deepEqual(SLACK_MCP_PROVIDER.allowedAuthorizationHosts, [
    'slack.com',
    'socket.enterprise.slack.com',
    'example-org.slack.com',
  ])
  assert.deepEqual(SLACK_MCP_PROVIDER.clients, {
    claude: {
      kind: 'oauth',
      clientId: '1601185624273.8899143856786',
      callbackPort: 3118,
    },
    codex: {
      kind: 'oauth',
      clientId: '1292389187026.12337285527779',
      callbackPort: 3118,
    },
    opencode: {
      kind: 'oauth',
      clientId: '1601185624273.8899143856786',
    },
  })
})
