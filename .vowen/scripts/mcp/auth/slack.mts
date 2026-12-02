import type { McpProvider } from '../providers.mts'

export const SLACK_MCP_PROVIDER = {
  connectOrder: 0,
  serverName: 'feet-slack',
  url: 'https://mcp.slack.com/mcp',
  auth: 'oauth',
  localServerName: 'vowen-slack',
  setupUrl: 'https://docs.slack.dev/ai/slack-mcp-server/connect-to-harnesses/',
  allowedAuthorizationHosts: [
    'slack.com',
    'socket.enterprise.slack.com',
    'example-org.slack.com',
  ],
  clients: {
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
  },
} as const satisfies McpProvider
