import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const AGENT_ENV_KEYS = [
  'AI_AGENT',
  'CURSOR_AGENT',
  'GEMINI_CLI',
  'CODEX_SANDBOX',
  'CODEX_CI',
  'CODEX_THREAD_ID',
  'ANTIGRAVITY_AGENT',
  'AUGMENT_AGENT',
  'OPENCODE',
  'OPENCODE_CLIENT',
  'OPENCODE_TERMINAL',
  'CLAUDECODE',
  'CLAUDE_CODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_AGENT_SDK_VERSION',
  'CLAUDE_CODE_IS_COWORK',
  'REPL_ID',
  'COPILOT_AGENT',
  'COPILOT_CLI',
  'COPILOT_MODEL',
  'COPILOT_ALLOW_ALL',
  'JUNIE_DATA',
  'JUNIE_SHIM_PATH',
  'GOOSE_PROVIDER',
  'CURSOR_EXTENSION_HOST_ROLE',
  'TERM_PROGRAM',
  'EDITOR',
  'PATH',
] as const

function cleanEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of AGENT_ENV_KEYS) {
    if (key === 'PATH') {
      env.PATH = '/usr/bin:/bin'
    } else {
      delete env[key]
    }
  }
  return { ...env, ...extra }
}

const agentsModuleUrl = pathToFileURL(
  new URL('../../../../.vowen/scripts/env/agents.mts', import.meta.url)
    .pathname,
).href

test('getAgent and isAgent detect and cache an active agent', () => {
  const program = `
    import assert from 'node:assert/strict'
    const mod = await import(${JSON.stringify(agentsModuleUrl)})
    assert.deepEqual(mod.getAgent(), { name: 'codex' })
    assert.equal(mod.isAgent(), true)
    delete process.env.AI_AGENT
    assert.deepEqual(mod.getAgent(), { name: 'codex' })
    assert.equal(mod.isAgent(), true)
  `
  const result = spawnSync(
    process.execPath,
    ['--experimental-strip-types', '--input-type=module', '--eval', program],
    {
      encoding: 'utf8',
      env: cleanEnv({ AI_AGENT: 'codex' }),
    },
  )
  assert.equal(result.status, 0, result.stderr + result.stdout)
})

test('getAgent and isAgent return empty info and false when no agent is present', () => {
  const program = `
    import assert from 'node:assert/strict'
    const mod = await import(${JSON.stringify(agentsModuleUrl)})
    assert.deepEqual(mod.getAgent(), {})
    assert.equal(mod.isAgent(), false)
    process.env.AI_AGENT = 'codex'
    assert.deepEqual(mod.getAgent(), {})
    assert.equal(mod.isAgent(), false)
  `
  const result = spawnSync(
    process.execPath,
    ['--experimental-strip-types', '--input-type=module', '--eval', program],
    {
      encoding: 'utf8',
      env: cleanEnv(),
    },
  )
  assert.equal(result.status, 0, result.stderr + result.stdout)
})
