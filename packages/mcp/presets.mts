export const MCP_DOMAIN = 'mcp'

export const MCP_PRESETS = Object.freeze({
  recommended: Object.freeze({
    description:
      'Default Vowen MCP server over stdio with catalog and skill tools',
    domain: MCP_DOMAIN,
    id: 'mcp/recommended',
    packages: Object.freeze(['@vowen/mcp']),
    servers: Object.freeze(['vowen-mcp']),
    transport: 'stdio',
  }),
})

export function listMcpPresets() {
  return Object.values(MCP_PRESETS)
}

export function getMcpPreset(name) {
  return Object.hasOwn(MCP_PRESETS, name) ? MCP_PRESETS[name] : undefined
}
