import test from 'node:test'
import assert from 'node:assert/strict'
import {
  detectAgent,
  agentFamily,
} from '../../packages/pasta/src/detect-agent.mts'
test('explicit AI_AGENT takes precedence and retains unfamiliar agent names', () => {
  assert.deepEqual(detectAgent({ AI_AGENT: ' new-agent ', CLAUDECODE: '1' }), {
    isAgent: true,
    agent: 'new-agent',
    signal: 'AI_AGENT',
  })
  assert.equal(
    detectAgent({ AI_AGENT: 'claude-code_2-1-169_agent' }).agent,
    'claude',
  )
  assert.equal(agentFamily('github-copilot-cli'), 'copilot')
  assert.equal(agentFamily('github_copilot_vscode_agent'), 'copilot')
  assert.equal(agentFamily('codexsomething'), undefined)
})
test('additional transient session markers identify their agent', () => {
  for (const [key, agent] of Object.entries({
    CURSOR_AGENT: 'cursor',
    GEMINI_CLI: 'gemini',
    CODEX_THREAD_ID: 'codex',
    CODEX_CI: 'codex',
    OPENCODE_CLIENT: 'opencode',
    COPILOT_MODEL: 'copilot',
    COPILOT_AGENT: 'copilot',
    ANTIGRAVITY_AGENT: 'antigravity',
    AUGMENT_AGENT: 'augment-cli',
    JUNIE_DATA: 'junie',
    GOOSE_PROVIDER: 'goose',
    REPL_ID: 'replit',
  })) {
    assert.equal(detectAgent({ [key]: 'active' }).agent, agent)
  }
  assert.equal(
    detectAgent({ CURSOR_EXTENSION_HOST_ROLE: 'agent-exec' }).agent,
    'cursor',
  )
  assert.deepEqual(detectAgent({ CURSOR_TRACE_ID: 'trace' }), {
    isAgent: false,
  })
  assert.equal(detectAgent({ TERM_PROGRAM: 'kiro' }).agent, 'kiro')
  assert.equal(
    detectAgent({ PATH: '/home/user/.pi/agent/bin:/usr/bin' }).agent,
    'pi',
  )
  assert.equal(
    detectAgent({ EDITOR: '/usr/local/bin/devin-editor' }).agent,
    'devin',
  )
  assert.equal(
    detectAgent({ CLAUDE_CODE: '1', CLAUDE_CODE_IS_COWORK: '1' }).agent,
    'cowork',
  )
  assert.equal(detectAgent({ CLAUDE_AGENT_SDK_VERSION: '1.0' }).agent, 'claude')
})
test('persistent paths, credentials and companion variables are not active-agent evidence', () => {
  assert.deepEqual(
    detectAgent({
      CODEX_HOME: '/home/codex',
      CODEX_COMPANION_SESSION_ID: 'session',
      COPILOT_GITHUB_TOKEN: 'secret',
    }),
    { isAgent: false },
  )
})
test('empty and disabled markers do not count, and evidence never contains token values', () => {
  assert.deepEqual(
    detectAgent({
      AI_AGENT: ' ',
      CLAUDECODE: '0',
      CODEX_CI: 'false',
      GEMINI_CLI: 'no',
    }),
    { isAgent: false },
  )
  assert.deepEqual(detectAgent({ CODEX_THREAD_ID: 'private-session-value' }), {
    isAgent: true,
    agent: 'codex',
    signal: 'CODEX_THREAD_ID',
  })
})
