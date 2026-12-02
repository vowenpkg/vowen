// Agent-session signals informed by the pinned std-env and @vercel/detect-agent
// sources. Detection is a UI hint, never an authorization check.
// https://github.com/vercel/vercel/tree/main/packages/detect-agent
const active = value =>
  typeof value === 'string' &&
  !['', '0', 'false', 'no'].includes(value.trim().toLowerCase())
export function agentFamily(value) {
  const name = value.trim().toLowerCase()
  for (const [prefix, family] of [
    ['github_copilot', 'copilot'],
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
function detectSpecialAgent(env) {
  if (
    typeof env.TERM_PROGRAM === 'string' &&
    env.TERM_PROGRAM.trim().toLowerCase() === 'kiro' &&
    process.stdout?.isTTY !== true
  ) {
    return { isAgent: true, agent: 'kiro', signal: 'TERM_PROGRAM' }
  }
  if (
    typeof env.PATH === 'string' &&
    /(?:^|[\\/])\.pi[\\/]agent(?:[\\/]|$)/u.test(env.PATH)
  ) {
    return { isAgent: true, agent: 'pi', signal: 'PATH' }
  }
  if (active(env.EDITOR) && env.EDITOR.toLowerCase().includes('devin')) {
    return { isAgent: true, agent: 'devin', signal: 'EDITOR' }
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
    // CURSOR_TRACE_ID can appear outside an agent invocation; require stronger
    // signals to avoid labeling ordinary Cursor integrated-terminal sessions.
    ['cursor', ['CURSOR_AGENT']],
    ['gemini', ['GEMINI_CLI']],
    ['codex', ['CODEX_SANDBOX', 'CODEX_CI', 'CODEX_THREAD_ID']],
    ['antigravity', ['ANTIGRAVITY_AGENT']],
    ['augment-cli', ['AUGMENT_AGENT']],
    ['opencode', ['OPENCODE', 'OPENCODE_CLIENT', 'OPENCODE_TERMINAL']],
    [
      active(env.CLAUDE_CODE_IS_COWORK) ? 'cowork' : 'claude',
      [
        'CLAUDECODE',
        'CLAUDE_CODE',
        'CLAUDE_CODE_ENTRYPOINT',
        'CLAUDE_AGENT_SDK_VERSION',
      ],
    ],
    ['replit', ['REPL_ID']],
    [
      'copilot',
      ['COPILOT_AGENT', 'COPILOT_CLI', 'COPILOT_MODEL', 'COPILOT_ALLOW_ALL'],
    ],
    ['junie', ['JUNIE_DATA', 'JUNIE_SHIM_PATH']],
    ['goose', ['GOOSE_PROVIDER']],
    ['auggie', ['AUGMENT_AGENT']],
  ]
  if (env.CURSOR_EXTENSION_HOST_ROLE === 'agent-exec') {
    return {
      isAgent: true,
      agent: 'cursor',
      signal: 'CURSOR_EXTENSION_HOST_ROLE',
    }
  }
  const special = detectSpecialAgent(env)
  if (special) {
    return special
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
