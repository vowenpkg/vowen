import type { McpProvider } from '../providers.mts'

export const README_MCP_PROVIDER = {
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
} as const satisfies McpProvider
