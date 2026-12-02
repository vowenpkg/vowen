import type { McpProvider } from '../providers.mts'

export const LINEAR_MCP_PROVIDER = {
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
} as const satisfies McpProvider
