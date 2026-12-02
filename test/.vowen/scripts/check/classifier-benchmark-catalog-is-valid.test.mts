import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

import { validateExternalClaim as realValidateExternalClaim } from '../../../../.vowen/scripts/ai/eval/validate.mts'
import type { ExternalClassifierClaim } from '../../../../.vowen/scripts/ai/eval/types.mts'

interface MockState {
  errors: string[]
  forceValidateError: boolean
  realValidateExternalClaim: typeof realValidateExternalClaim
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
}

const STATE_SYMBOL = Symbol.for(
  'vowen.test.classifierBenchmarkCatalogIsValid.state',
)
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-classifier-benchmark-'),
)

const state: MockState = {
  errors: [],
  forceValidateError: false,
  realValidateExternalClaim,
  repoRoot: tempRepoRoot,
  runMainCalls: [],
}
globals[STATE_SYMBOL] = state

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.classifierBenchmarkCatalogIsValid.state')
export const REPO_ROOT = globalThis[sym].repoRoot
`)}`

const validateMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.classifierBenchmarkCatalogIsValid.state')
export function validateExternalClaim(claim) {
  const s = globalThis[sym]
  if (s.forceValidateError) {
    throw new Error('forced provenance failure')
  }
  return s.realValidateExternalClaim(claim)
}
`)}`

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.classifierBenchmarkCatalogIsValid.state')
export function getScriptLogger() {
  return {
    error(m) { globalThis[sym].errors.push(String(m)) },
  }
}
`)}`

const isMainMockUrl = `data:text/javascript,${encodeURIComponent(`
export function isMainModule() { return true }
`)}`

const runMainMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.classifierBenchmarkCatalogIsValid.state')
export function runMain(fn, meta) {
  globalThis[sym].runMainCalls.push({ fn, meta })
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/classifier-benchmark-catalog-is-valid.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: pathsMockUrl }
      }
      if (specifier === '../ai/eval/validate.mts') {
        return { shortCircuit: true, url: validateMockUrl }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: scriptOutputMockUrl }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: isMainMockUrl }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: runMainMockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { classifierClaimCatalogErrors, main, unsupportedBenchmarkClaims } =
  await import('../../../../.vowen/scripts/check/classifier-benchmark-catalog-is-valid.mts')

after(() => {
  hook.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete globals[STATE_SYMBOL]
})

function writeRepoDoc(relPath: string, content: string): void {
  const abs = path.join(tempRepoRoot, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

function resetTempRepoRoot(): void {
  rmSync(tempRepoRoot, { recursive: true, force: true })
  mkdirSync(tempRepoRoot, { recursive: true })
}

function makeClaim(
  overrides: Partial<ExternalClassifierClaim> = {},
): ExternalClassifierClaim {
  return {
    status: 'external-unverified',
    url: 'https://example.com/benchmark',
    capturedAt: '2026-09-17',
    scope: 'classification test',
    models: ['Jev classifier'],
    missingEvidence: ['raw runs'],
    ...overrides,
  }
}

test('unsupportedBenchmarkClaims detects banned summary claims case-insensitively', () => {
  assert.deepEqual(unsupportedBenchmarkClaims('clean benchmark doc'), [])
  assert.deepEqual(
    unsupportedBenchmarkClaims(
      'Achieves 4.7X speedup and 98.6 PERCENT / 98.6%',
    ),
    ['4.7x', '98.6 percent', '98.6%'],
  )
})

test('classifierClaimCatalogErrors reports duplicates, schema errors, and provenance errors', t => {
  assert.deepEqual(classifierClaimCatalogErrors([makeClaim()]), [])

  const dup = makeClaim({ url: 'https://example.com/dup' })
  const invalidSchema = {
    ...makeClaim({ url: 'http://insecure.example.com' }),
  } as ExternalClassifierClaim
  assert.deepEqual(classifierClaimCatalogErrors([dup, dup, invalidSchema]), [
    'duplicate source https://example.com/dup',
    'schema rejected http://insecure.example.com',
  ])

  t.after(() => {
    state.forceValidateError = false
  })
  state.forceValidateError = true
  assert.deepEqual(classifierClaimCatalogErrors([makeClaim()]), [
    'provenance rejected https://example.com/benchmark',
  ])
})

test('main validates external catalog and benchmark documentation via runMain and direct calls', async () => {
  assert.equal(state.runMainCalls.length, 1)
  assert.equal(state.runMainCalls[0]?.meta.json, 'result')

  // Clean when docs do not exist yet (invoked via captured runMain entrypoint)
  resetTempRepoRoot()
  state.errors = []
  assert.equal(await state.runMainCalls[0]!.fn(), 0)
  assert.deepEqual(state.errors, [])

  // Clean when docs exist without unsupported claims
  writeRepoDoc(
    'docs/vowen/ai-balancer.md',
    '# AI Balancer\nVerified receipts.\n',
  )
  writeRepoDoc(
    'template/base/universal/docs/vowen/ai-balancer.md',
    '# Template\nClean.\n',
  )
  state.errors = []
  assert.equal(await main(), 0)
  assert.deepEqual(state.errors, [])

  // Fails when a doc contains an unsupported claim
  writeRepoDoc('docs/vowen/ai-balancer.md', '# AI Balancer\n4.7x faster!\n')
  state.errors = []
  assert.equal(await main(), 1)
  assert.equal(state.errors.length, 1)
  assert.match(
    state.errors[0]!,
    /Classifier benchmark catalog invalid\. Saw: unsupported summary claim 4\.7x/,
  )
})
