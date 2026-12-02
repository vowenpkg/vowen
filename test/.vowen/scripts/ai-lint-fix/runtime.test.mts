import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

interface RuntimeMockState {
  discovered: Record<string, string>
}

const MOCK_KEY = Symbol.for('vowen.test.aiLintFixRuntimeMocks')
const mockState: RuntimeMockState = {
  discovered: {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ai-lint-fix-discover') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiLintFixRuntimeMocks')]
          export async function discoverAiAgents() {
            return state.discovered
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/ai-lint-fix/runtime.mts') &&
      specifier === '../ai/discover.mts'
    ) {
      return {
        shortCircuit: true,
        url: 'mock:ai-lint-fix-discover',
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  AI_PROFILE,
  AI_TIER,
  buildArgs,
  discoverAiAgents,
  isSpawnError,
  pickAgent,
  safeDeleteTempDirectory,
  spawn,
  spawnAiAgent,
} = await import('../../../../.vowen/scripts/ai-lint-fix/runtime.mts')

test('AI_TIER, AI_PROFILE, spawn, and spawnAiAgent re-export canonical AI helpers', () => {
  assert.deepEqual(AI_TIER.nano, {
    effort: 'low',
    model: 'accounts/fireworks/models/deepseek-v4-flash',
  })
  assert.deepEqual(AI_TIER.haiku, {
    effort: 'low',
    model: 'claude-haiku-4-5',
  })
  assert.deepEqual(AI_TIER.sonnet, {
    effort: 'medium',
    model: 'claude-sonnet-4-6',
  })
  assert.deepEqual(AI_TIER.opus, {
    effort: 'high',
    model: 'claude-opus-4-8',
  })
  assert.deepEqual(AI_TIER.fable, {
    effort: 'xhigh',
    model: 'claude-fable-5',
  })
  assert.deepEqual(AI_PROFILE.edit, {
    allow: [],
    disallow: ['Agent', 'Bash', 'WebFetch', 'WebSearch', 'Write'],
    permissionMode: 'acceptEdits',
    tools: ['Edit', 'Glob', 'Grep', 'Read'],
  })
  assert.equal(typeof discoverAiAgents, 'function')
  assert.equal(typeof spawn, 'function')
  assert.equal(typeof spawnAiAgent, 'function')
})

test('isSpawnError identifies Error objects with spawn metadata', () => {
  assert.equal(isSpawnError(undefined), false)
  assert.equal(isSpawnError({ code: 'ENOENT' }), false)
  assert.equal(isSpawnError(new Error('plain error')), false)
  assert.equal(
    isSpawnError(Object.assign(new Error('undef code'), { code: undefined })),
    false,
  )
  assert.equal(
    isSpawnError(Object.assign(new Error('num syscall'), { syscall: 123 })),
    false,
  )

  assert.equal(
    isSpawnError(Object.assign(new Error('with code'), { code: 'ENOENT' })),
    true,
  )
  assert.equal(
    isSpawnError(Object.assign(new Error('with errno'), { errno: -2 })),
    true,
  )
  assert.equal(
    isSpawnError(
      Object.assign(new Error('with syscall'), { syscall: 'spawn' }),
    ),
    true,
  )
})

test('pickAgent respects requested agent, fallback priority, and missing-CLI errors', async () => {
  mockState.discovered = {
    codex: '/bin/codex',
    gemini: '/bin/gemini',
  }

  assert.equal(await pickAgent('gemini', '/repo'), 'gemini')
  assert.equal(await pickAgent(undefined, '/repo'), 'codex')
  await assert.rejects(
    pickAgent('claude', '/repo'),
    /Requested AI agent "claude" is not on PATH\./,
  )

  mockState.discovered = {}
  await assert.rejects(
    pickAgent(undefined, '/repo'),
    /No AI agent CLI on PATH for \/repo\./,
  )
})

test('buildArgs delegates to canonical spawn.mts for claude, codex, gemini, and opencode', () => {
  const base = {
    ...AI_PROFILE.edit,
    cwd: '/workspace/repo',
    effort: 'medium' as const,
    model: 'test-model',
    prompt: 'Fix lint',
  }

  assert.deepEqual(buildArgs('claude', base), [
    '--print',
    '--permission-mode',
    'acceptEdits',
    '--add-dir',
    '/workspace/repo',
    '--model',
    'test-model',
    '--effort',
    'medium',
    '--allowedTools',
    'Edit',
    'Glob',
    'Grep',
    'Read',
    '--disallowedTools',
    'Agent',
    'Bash',
    'WebFetch',
    'WebSearch',
    'Write',
  ])

  assert.deepEqual(buildArgs('codex', base), [
    '--sandbox',
    'workspace-write',
    '--ask-for-approval',
    'never',
    'exec',
    '--model',
    'test-model',
    '-c',
    'model_reasoning_effort=medium',
    '--ephemeral',
    '-',
  ])

  assert.deepEqual(buildArgs('codex', { ...base, effort: 'max' }), [
    '--sandbox',
    'workspace-write',
    '--ask-for-approval',
    'never',
    'exec',
    '--model',
    'test-model',
    '-c',
    'model_reasoning_effort=xhigh',
    '--ephemeral',
    '-',
  ])

  assert.deepEqual(buildArgs('gemini', base), [
    '--no-interactive',
    '--workspace',
    '/workspace/repo',
    '--model',
    'test-model',
    '--allowed-tools',
    'Edit,Glob,Grep,Read',
    '--denied-tools',
    'Agent,Bash,WebFetch,WebSearch,Write',
  ])

  assert.deepEqual(buildArgs('opencode', base), [
    'run',
    '--model',
    'test-model',
  ])
})

test('safeDeleteTempDirectory rejects unowned paths and deletes owned temp dirs', async t => {
  await assert.rejects(
    safeDeleteTempDirectory('/repo'),
    /Refusing to delete an unowned temporary directory/,
  )
  await assert.rejects(
    safeDeleteTempDirectory(path.join(os.tmpdir(), 'not-owned-dir')),
    /Refusing to delete an unowned temporary directory/,
  )

  const dir = mkdtempSync(path.join(os.tmpdir(), 'aiah-lint-patch-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  assert.equal(existsSync(dir), true)

  await safeDeleteTempDirectory(dir)
  assert.equal(existsSync(dir), false)
})

test.after(() => {
  hooks.deregister()
})
