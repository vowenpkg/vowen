export const AI_DOMAIN = 'ai'

export const AI_PRESETS = Object.freeze({
  claude: Object.freeze({
    description:
      'Claude Code integration: security plugin, snapshot hooks, skills, and MCP',
    domain: AI_DOMAIN,
    hooks: Object.freeze(['prefix-subdir-guard', 'vowen-pack']),
    id: 'ai/claude',
    packages: Object.freeze(['@vowen/claude-security-plugin', '@vowen/mcp']),
    setup: Object.freeze(['setup/ai-clients', 'setup/claude']),
    skills: Object.freeze([
      'auditing-gha',
      'authoring-logos',
      'testing-terminal-interfaces',
    ]),
  }),
  opencode: Object.freeze({
    description: 'OpenCode integration: security plugin and AI client setup',
    domain: AI_DOMAIN,
    hooks: Object.freeze([]),
    id: 'ai/opencode',
    packages: Object.freeze(['@vowen/opencode-security-plugin']),
    setup: Object.freeze(['setup/ai-clients', 'setup/opencode']),
    skills: Object.freeze([]),
  }),
  recommended: Object.freeze({
    description:
      'Default Vowen AI posture: Claude + OpenCode plugins, hooks, skills, and MCP',
    domain: AI_DOMAIN,
    hooks: Object.freeze(['prefix-subdir-guard', 'vowen-pack']),
    id: 'ai/recommended',
    packages: Object.freeze([
      '@vowen/claude-security-plugin',
      '@vowen/mcp',
      '@vowen/opencode-security-plugin',
    ]),
    setup: Object.freeze(['setup/ai-clients']),
    skills: Object.freeze([
      'auditing-gha',
      'authoring-logos',
      'testing-terminal-interfaces',
    ]),
  }),
})

export function listAiPresets() {
  return Object.values(AI_PRESETS)
}

export function getAiPreset(name) {
  return Object.hasOwn(AI_PRESETS, name) ? AI_PRESETS[name] : undefined
}
