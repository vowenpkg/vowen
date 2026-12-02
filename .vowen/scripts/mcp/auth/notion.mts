import type { McpProvider } from '../providers.mts'

export const NOTION_MCP_PROVIDER = {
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
} as const satisfies McpProvider
