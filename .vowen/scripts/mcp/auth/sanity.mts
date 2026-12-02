import type { McpProvider } from '../providers.mts'

export const SANITY_MCP_PROVIDER = {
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
} as const satisfies McpProvider
