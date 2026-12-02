import type { McpProvider } from '../providers.mts'

export const REFERO_MCP_PROVIDER = {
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
} as const satisfies McpProvider
