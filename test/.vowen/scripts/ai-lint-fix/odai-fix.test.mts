import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import {
  RULE_GUIDANCE,
  RULE_MODEL_TIER,
} from '../../../../.vowen/scripts/ai-lint-fix/rule-guidance.mts'

interface OdaiFixMockState {
  mkdtempError?: Error | undefined
  resolveOdaiBinResult: string | undefined
  safeDeleteReject?: Error | undefined
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: unknown
  }>
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: unknown,
  ) => Promise<{ code: number | null; stderr: string; stdout: string }>
  spawnOdaiCalls: Array<{ args: readonly string[]; config: unknown }>
  spawnOdaiResult:
    | { outcome: 'ok'; value: unknown }
    | { outcome: 'skipped'; reason: string }
    | { outcome: 'failed'; reason: string }
  writeFileError?: Error | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.aiLintFix.odaiFixMocks')
const mockState: OdaiFixMockState = {
  resolveOdaiBinResult: '/usr/local/bin/odai',
  spawnCalls: [],
  spawnHandler: async () => ({ code: 0, stderr: '', stdout: '' }),
  spawnOdaiCalls: [],
  spawnOdaiResult: { outcome: 'ok', value: { patch: '' } },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const RUNTIME_URL = new URL(
  '../../../../.vowen/scripts/ai-lint-fix/runtime.mts',
  import.meta.url,
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:odai-fix-odai') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiLintFix.odaiFixMocks')]
          export function resolveOdaiBin() {
            return state.resolveOdaiBinResult
          }
          export async function spawnOdai(args, config) {
            state.spawnOdaiCalls.push({ args, config })
            return state.spawnOdaiResult
          }
        `,
      }
    }
    if (url === 'mock:odai-fix-runtime') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realRuntime from ${JSON.stringify(RUNTIME_URL)}
          const state = globalThis[Symbol.for('vowen.test.aiLintFix.odaiFixMocks')]
          export const isSpawnError = realRuntime.isSpawnError
          export async function safeDeleteTempDirectory(dir) {
            if (state.safeDeleteReject) {
              throw state.safeDeleteReject
            }
            return realRuntime.safeDeleteTempDirectory(dir)
          }
          export function spawn(command, args, options) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:odai-fix-fs-promises') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs/promises'
          const state = globalThis[Symbol.for('vowen.test.aiLintFix.odaiFixMocks')]
          export async function mkdtemp(prefix) {
            if (state.mkdtempError) {
              throw state.mkdtempError
            }
            return realFs.mkdtemp(prefix)
          }
          export async function writeFile(filePath, data) {
            if (state.writeFileError) {
              throw state.writeFileError
            }
            return realFs.writeFile(filePath, data)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/ai-lint-fix/odai-fix.mts')
    ) {
      if (specifier === '../ai/odai.mts') {
        return { shortCircuit: true, url: 'mock:odai-fix-odai' }
      }
      if (specifier === './runtime.mts') {
        return { shortCircuit: true, url: 'mock:odai-fix-runtime' }
      }
      if (specifier === 'node:fs/promises') {
        return { shortCircuit: true, url: 'mock:odai-fix-fs-promises' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  applyPatch,
  bucketRulesFor,
  buildOdaiInstruction,
  HAIKU_BUCKET_RULES,
  runOdaiLintFix,
} = await import('../../../../.vowen/scripts/ai-lint-fix/odai-fix.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.mkdtempError = undefined
  mockState.resolveOdaiBinResult = '/usr/local/bin/odai'
  mockState.safeDeleteReject = undefined
  mockState.spawnCalls = []
  mockState.spawnHandler = async () => ({ code: 0, stderr: '', stdout: '' })
  mockState.spawnOdaiCalls = []
  mockState.spawnOdaiResult = { outcome: 'ok', value: { patch: '' } }
  mockState.writeFileError = undefined
}

test('HAIKU_BUCKET_RULES matches haiku entries in RULE_MODEL_TIER', () => {
  const expected = new Set(
    Object.keys(RULE_MODEL_TIER).filter(r => RULE_MODEL_TIER[r] === 'haiku'),
  )
  assert.deepEqual(HAIKU_BUCKET_RULES, expected)
  assert.ok(HAIKU_BUCKET_RULES.has('vowen/no-placeholders'))
  assert.ok(!HAIKU_BUCKET_RULES.has('vowen/max-file-lines'))
})

test('bucketRulesFor filters and deduplicates haiku-bucket rules', () => {
  assert.deepEqual(bucketRulesFor([]), [])
  assert.deepEqual(
    bucketRulesFor(['vowen/max-file-lines', 'vowen/prefer-async-spawn']),
    [],
  )
  assert.deepEqual(
    bucketRulesFor([
      'vowen/no-placeholders',
      'vowen/max-file-lines',
      'vowen/no-placeholders',
      'vowen/prefer-undefined-over-null',
      'unknown/rule',
    ]),
    ['vowen/no-placeholders', 'vowen/prefer-undefined-over-null'],
  )
})

test('buildOdaiInstruction builds instruction blocks and handles empty or unguided rules', () => {
  assert.equal(buildOdaiInstruction([]), '')

  const msg = buildOdaiInstruction([
    'vowen/no-placeholders',
    'vowen/missing-guidance-id',
  ])
  assert.ok(
    msg.startsWith(
      'Apply these lint fixes to the file, changing nothing else. Return a unified diff.',
    ),
  )
  assert.ok(
    msg.includes('Fix every violation of vowen/no-placeholders in this file.'),
  )
  assert.ok(msg.includes(RULE_GUIDANCE['vowen/no-placeholders']!))
  assert.ok(
    msg.includes(
      'Fix every violation of vowen/missing-guidance-id in this file.\n',
    ),
  )
})

test('applyPatch returns false for empty patch without spawning git', async () => {
  resetMocks()
  assert.equal(await applyPatch('   \n\t ', '/repo'), false)
  assert.equal(mockState.spawnCalls.length, 0)
})

test('applyPatch checks and applies valid diffs and handles trailing newline', async () => {
  resetMocks()
  const patchBody = '--- a/f.ts\n+++ b/f.ts\n@@ -1 +1 @@\n-null\n+undefined'
  const ok = await applyPatch(patchBody, '/repo')
  assert.equal(ok, true)
  assert.equal(mockState.spawnCalls.length, 2)
  assert.equal(mockState.spawnCalls[0]?.command, 'git')
  assert.equal(mockState.spawnCalls[0]?.args[0], 'apply')
  assert.equal(mockState.spawnCalls[0]?.args[1], '--check')
  const patchPath = mockState.spawnCalls[0]?.args[2]
  assert.ok(patchPath && path.basename(patchPath) === 'fix.diff')
  assert.deepEqual(mockState.spawnCalls[1]?.args, ['apply', patchPath])

  resetMocks()
  assert.equal(await applyPatch(`${patchBody}\n`, '/repo'), true)
})

test('applyPatch returns false when git apply --check fails or rejects', async () => {
  resetMocks()
  mockState.spawnHandler = async () => ({
    code: 1,
    stderr: 'patch does not apply',
    stdout: '',
  })
  assert.equal(await applyPatch('diff', '/repo'), false)
  assert.equal(mockState.spawnCalls.length, 1)

  resetMocks()
  mockState.spawnHandler = async () => {
    throw Object.assign(new Error('spawn failed'), { code: 1 })
  }
  assert.equal(await applyPatch('diff', '/repo'), false)
  assert.equal(mockState.spawnCalls.length, 1)

  resetMocks()
  mockState.spawnHandler = async () => {
    throw new Error('non-spawn failure')
  }
  assert.equal(await applyPatch('diff', '/repo'), false)
  assert.equal(mockState.spawnCalls.length, 1)
})

test('applyPatch returns false when git apply fails or rejects after passing check', async () => {
  resetMocks()
  mockState.spawnHandler = async (_cmd, args) =>
    args.includes('--check')
      ? { code: 0, stderr: '', stdout: '' }
      : { code: 1, stderr: 'apply error', stdout: '' }
  assert.equal(await applyPatch('diff', '/repo'), false)
  assert.equal(mockState.spawnCalls.length, 2)

  resetMocks()
  mockState.spawnHandler = async (_cmd, args) => {
    if (args.includes('--check')) {
      return { code: 0, stderr: '', stdout: '' }
    }
    throw new Error('apply rejected')
  }
  assert.equal(await applyPatch('diff', '/repo'), false)
  assert.equal(mockState.spawnCalls.length, 2)
})

test('applyPatch catches fs errors and swallows temp cleanup rejection', async () => {
  resetMocks()
  mockState.mkdtempError = new Error('disk full')
  assert.equal(await applyPatch('diff', '/repo'), false)

  resetMocks()
  mockState.writeFileError = new Error('write failed')
  mockState.safeDeleteReject = new Error('cleanup failed')
  assert.equal(await applyPatch('diff', '/repo'), false)
})

test('runOdaiLintFix covers skip, non-ok, missing diff, bad patch, and fixed paths', async () => {
  resetMocks()
  mockState.resolveOdaiBinResult = undefined
  assert.deepEqual(
    await runOdaiLintFix('a.ts', ['vowen/no-placeholders'], '/repo'),
    { outcome: 'skipped', reason: 'no odai bin resolved' },
  )

  resetMocks()
  assert.deepEqual(
    await runOdaiLintFix('a.ts', ['vowen/max-file-lines'], '/repo'),
    { outcome: 'skipped', reason: 'no haiku-bucket rule in this file' },
  )

  resetMocks()
  mockState.spawnOdaiResult = { outcome: 'skipped', reason: 'no backend' }
  assert.deepEqual(
    await runOdaiLintFix('a.ts', ['vowen/no-placeholders'], '/repo'),
    { outcome: 'skipped', reason: 'no backend' },
  )
  assert.equal(mockState.spawnOdaiCalls.length, 1)
  assert.deepEqual(mockState.spawnOdaiCalls[0]?.config, {
    bin: '/usr/local/bin/odai',
    cwd: '/repo',
    timeoutMs: 120_000,
  })
  assert.equal(mockState.spawnOdaiCalls[0]?.args[0], 'patch')
  assert.equal(mockState.spawnOdaiCalls[0]?.args[1], '--input')
  assert.equal(mockState.spawnOdaiCalls[0]?.args[2], 'a.ts')
  assert.equal(mockState.spawnOdaiCalls[0]?.args[5], '--backend')
  assert.equal(mockState.spawnOdaiCalls[0]?.args[6], 'llama-server')

  resetMocks()
  mockState.spawnOdaiResult = { outcome: 'ok', value: { patch: 123 } }
  assert.deepEqual(
    await runOdaiLintFix('a.ts', ['vowen/no-placeholders'], '/repo'),
    { outcome: 'failed', reason: 'odai patch reply has no diff' },
  )

  resetMocks()
  mockState.spawnOdaiResult = { outcome: 'ok', value: { patch: 'bad' } }
  mockState.spawnHandler = async () => ({ code: 1, stderr: 'bad', stdout: '' })
  assert.deepEqual(
    await runOdaiLintFix('a.ts', ['vowen/no-placeholders'], '/repo'),
    { outcome: 'failed', reason: 'proposed diff did not apply cleanly' },
  )

  resetMocks()
  mockState.spawnOdaiResult = {
    outcome: 'ok',
    value: { patch: '--- a/a.ts\n+++ b/a.ts\n' },
  }
  assert.deepEqual(
    await runOdaiLintFix('a.ts', ['vowen/no-placeholders'], '/repo'),
    { outcome: 'fixed' },
  )
})
