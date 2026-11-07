// Agent-session signals informed by @vercel/detect-agent 1.2.7 and Vowen's
// imported agent context. Detection is a UI hint, never an authorization check.
// https://github.com/vercel/vercel/tree/main/packages/detect-agent
const active = value =>
  typeof value === 'string' &&
  !['', '0', 'false', 'no'].includes(value.trim().toLowerCase())
export function agentFamily(value) {
  const name = value.trim().toLowerCase()
  for (const [prefix, family] of [
    ['github-copilot', 'copilot'],
    ['copilot', 'copilot'],
    ['claude', 'claude'],
    ['codex', 'codex'],
    ['cursor', 'cursor'],
    ['gemini', 'gemini'],
    ['opencode', 'opencode'],
  ]) {
    if (
      name === prefix ||
      name.startsWith(prefix + '-') ||
      name.startsWith(prefix + '_')
    ) {
      return family
    }
  }
  return undefined
}
export function detectAgent(env = process.env) {
  // Unknown names still mean an agent is present. Do not silently open a wizard.
  if (active(env.AI_AGENT)) {
    const name = env.AI_AGENT.trim()
    return {
      isAgent: true,
      agent: agentFamily(name) || name,
      signal: 'AI_AGENT',
    }
  }
  const signals = [
    ['cursor', ['CURSOR_TRACE_ID', 'CURSOR_AGENT']],
    ['gemini', ['GEMINI_CLI']],
    ['codex', ['CODEX_SANDBOX', 'CODEX_CI', 'CODEX_THREAD_ID']],
    ['antigravity', ['ANTIGRAVITY_AGENT']],
    ['augment-cli', ['AUGMENT_AGENT']],
    ['opencode', ['OPENCODE', 'OPENCODE_CLIENT', 'OPENCODE_TERMINAL']],
    [
      active(env.CLAUDE_CODE_IS_COWORK) ? 'cowork' : 'claude',
      ['CLAUDECODE', 'CLAUDE_CODE', 'CLAUDE_CODE_ENTRYPOINT'],
    ],
    ['replit', ['REPL_ID']],
    ['copilot', ['COPILOT_MODEL', 'COPILOT_ALLOW_ALL']],
  ]
  if (env.CURSOR_EXTENSION_HOST_ROLE === 'agent-exec') {
    return {
      isAgent: true,
      agent: 'cursor',
      signal: 'CURSOR_EXTENSION_HOST_ROLE',
    }
  }
  for (const [agent, keys] of signals) {
    const signal = keys.find(key => active(env[key]))
    if (signal) {
      return { isAgent: true, agent, signal }
    }
  }
  // Persistent install paths, companion sessions, and credentials are not
  // evidence that the current command was invoked by an agent.
  return { isAgent: false }
}
