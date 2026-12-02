import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { AI_PROFILE } from '../../../../.vowen/scripts/ai-lint-fix/runtime.mts'

interface ClaudeMockState {
  buildArgsCalls: Array<{ agent: string; options: Record<string, unknown> }>
  buildArgsResult: string[]
  discoverAiAgentsCalls: unknown[]
  discoverAiAgentsResult: Record<string, string>
  pickAgentCalls: Array<{ cwd: string; requested: unknown }>
  pickAgentResult: string
  spawnAiAgentCalls: Array<Record<string, unknown>>
  spawnAiAgentResult: { exitCode: number; stderr: string; stdout: string }
}

const MOCK_KEY = Symbol.for('vowen.test.aiLintFix.claudeMocks')
const mockState: ClaudeMockState = {
  buildArgsCalls: [],
  buildArgsResult: ['--print', '--model', 'claude-haiku-4-5'],
  discoverAiAgentsCalls: [],
  discoverAiAgentsResult: { claude: '/usr/bin/claude' },
  pickAgentCalls: [],
  pickAgentResult: 'claude',
  spawnAiAgentCalls: [],
  spawnAiAgentResult: { exitCode: 0, stderr: '', stdout: 'fixed' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:claude-runtime') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { AI_PROFILE } from ${JSON.stringify(
            new URL(
              '../../../../.vowen/scripts/ai-lint-fix/runtime.mts',
              import.meta.url,
            ).href,
          )}
          const state = globalThis[Symbol.for('vowen.test.aiLintFix.claudeMocks')]
          export async function pickAgent(requested, cwd) {
            state.pickAgentCalls.push({ requested, cwd })
            return state.pickAgentResult
          }
          export function buildArgs(agent, options) {
            state.buildArgsCalls.push({ agent, options })
            return state.buildArgsResult
          }
          export async function spawnAiAgent(options) {
            state.spawnAiAgentCalls.push(options)
            return state.spawnAiAgentResult
          }
          export function discoverAiAgents(...args) {
            state.discoverAiAgentsCalls.push(args)
            return state.discoverAiAgentsResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/ai-lint-fix/claude.mts') &&
      specifier === './runtime.mts'
    ) {
      return { shortCircuit: true, url: 'mock:claude-runtime' }
    }
    return nextResolve(specifier, context)
  },
})

const { AI_FIX_SPAWN_ENV, hasClaudeCli, runClaudeFix } =
  await import('../../../../.vowen/scripts/ai-lint-fix/claude.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.buildArgsCalls = []
  mockState.buildArgsResult = ['--print', '--model', 'claude-haiku-4-5']
  mockState.discoverAiAgentsCalls = []
  mockState.discoverAiAgentsResult = { claude: '/usr/bin/claude' }
  mockState.pickAgentCalls = []
  mockState.pickAgentResult = 'claude'
  mockState.spawnAiAgentCalls = []
  mockState.spawnAiAgentResult = { exitCode: 0, stderr: '', stdout: 'fixed' }
}

test('AI_FIX_SPAWN_ENV clears inherited CODEX_COMPANION_SESSION_ID', () => {
  assert.deepEqual(AI_FIX_SPAWN_ENV, { CODEX_COMPANION_SESSION_ID: '' })
})

test('runClaudeFix builds invocation receipt and forwards options to spawnAiAgent', async () => {
  resetMocks()
  mockState.pickAgentResult = 'codex'
  mockState.buildArgsResult = ['--print', '--model', 'sonnet', '--cwd', '/repo']
  mockState.spawnAiAgentResult = {
    exitCode: 0,
    stderr: 'warn',
    stdout: 'applied edit',
  }

  const result = await runClaudeFix(
    'Fix lint errors',
    '/repo',
    'sonnet',
    'medium',
  )

  assert.deepEqual(result, {
    argv: ['codex', '--print', '--model', 'sonnet', '--cwd', '/repo'],
    exitCode: 0,
    stderr: 'warn',
    stdout: 'applied edit',
  })
  assert.deepEqual(mockState.pickAgentCalls, [
    { cwd: '/repo', requested: undefined },
  ])
  assert.equal(mockState.buildArgsCalls.length, 1)
  assert.equal(mockState.buildArgsCalls[0]?.agent, 'codex')
  assert.deepEqual(mockState.buildArgsCalls[0]?.options, {
    ...AI_PROFILE.edit,
    cwd: '/repo',
    effort: 'medium',
    env: AI_FIX_SPAWN_ENV,
    model: 'sonnet',
    prompt: 'Fix lint errors',
    timeoutMs: 300_000,
  })
  assert.equal(mockState.spawnAiAgentCalls.length, 1)
  assert.deepEqual(
    mockState.spawnAiAgentCalls[0],
    mockState.buildArgsCalls[0]?.options,
  )

  resetMocks()
  mockState.pickAgentResult = 'opencode'
  mockState.buildArgsResult = [
    'run',
    '--model',
    'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
  ]
  const subFloorRes = await runClaudeFix(
    'Fix lint errors',
    '/repo',
    'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
    'low',
    'opencode',
  )
  assert.deepEqual(mockState.pickAgentCalls, [
    { cwd: '/repo', requested: 'opencode' },
  ])
  assert.equal(mockState.spawnAiAgentCalls[0]?.agent, 'opencode')
  assert.equal(subFloorRes.argv[0], 'opencode')
})

test('hasClaudeCli returns true when claude is discovered and false otherwise', async () => {
  resetMocks()
  mockState.discoverAiAgentsResult = {
    claude: '/usr/local/bin/claude',
    codex: '/usr/local/bin/codex',
  }
  assert.equal(await hasClaudeCli('/tmp/repo-a'), true)
  assert.deepEqual(mockState.discoverAiAgentsCalls, [
    [{ repoRoot: '/tmp/repo-a' }],
  ])

  resetMocks()
  mockState.discoverAiAgentsResult = { codex: '/usr/local/bin/codex' }
  assert.equal(await hasClaudeCli('/tmp/repo-b'), false)

  resetMocks()
  mockState.discoverAiAgentsResult = {}
  assert.equal(await hasClaudeCli('/tmp/repo-c'), false)
})
