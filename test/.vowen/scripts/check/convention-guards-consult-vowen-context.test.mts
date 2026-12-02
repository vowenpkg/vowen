import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-convention-guards-'))
const tmpRepo = path.join(tmpRoot, 'repo')
const tmpHooksDir = path.join(tmpRepo, '.claude', 'hooks', 'vowen')
mkdirSync(tmpHooksDir, { recursive: true })

const MOCK_KEY = Symbol.for('vowen.test.conventionGuardsMocks')
const mockState = {
  repoRoot: tmpRepo,
  runMainCalls: [] as Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>,
  stderr: [] as string[],
  stdout: [] as string[],
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:convention-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.conventionGuardsMocks')].repoRoot`,
      }
    }
    if (url === 'mock:convention-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:convention-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.conventionGuardsMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:convention-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.conventionGuardsMocks')]
          export function getScriptLogger() {
            return {
              write: msg => state.stdout.push(String(msg)),
            }
          }
          export function writeScriptStderr(msg) {
            state.stderr.push(String(msg))
            return true
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/convention-guards-consult-vowen-context.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:convention-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:convention-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:convention-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:convention-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  CONVENTION_GUARDS,
  findDiscrepancies,
  guardConsultsDetector,
  listConsultingGuards,
  main,
} =
  await import('../../../../.vowen/scripts/check/convention-guards-consult-vowen-context.mts')

function writeGuard(hooksDir: string, name: string, source: string): void {
  const dir = path.join(hooksDir, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'index.mts'), source, 'utf8')
}

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

describe('convention-guards-consult-vowen-context', () => {
  beforeEach(() => {
    mockState.stdout = []
    mockState.stderr = []
    rmSync(tmpHooksDir, { recursive: true, force: true })
    mkdirSync(tmpHooksDir, { recursive: true })
  })

  it('registers SCRIPT_META with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    const call = mockState.runMainCalls[0]!
    assert.equal(call.meta.json, 'result')
    assert.match(call.meta.describe, /isVowenTarget/)
    assert.match(call.meta.help, /convention-guards-consult-vowen-context/)
  })

  it('detects whether a guard imports isVowenTarget', () => {
    const dir = mkdtempSync(path.join(tmpRoot, 'guard-detect-'))
    assert.equal(guardConsultsDetector(dir, 'missing-guard'), false)

    writeGuard(
      dir,
      'consulting-guard',
      `import { isVowenTarget } from '../_shared/vowen-context.mts'\n`,
    )
    assert.equal(guardConsultsDetector(dir, 'consulting-guard'), true)

    writeGuard(
      dir,
      'comment-only-guard',
      `// Intentionally does NOT import isVowenTarget.\nimport { readInput } from '../_shared/io.mts'\n`,
    )
    assert.equal(guardConsultsDetector(dir, 'comment-only-guard'), false)
  })

  it('lists consulting guards, skipping underscore dirs and non-directory files', () => {
    assert.deepEqual(
      listConsultingGuards(path.join(tmpRoot, 'nonexistent-hooks')),
      [],
    )

    const dir = mkdtempSync(path.join(tmpRoot, 'list-guards-'))
    writeFileSync(path.join(dir, 'README.md'), 'not a directory', 'utf8')
    writeGuard(
      dir,
      '_shared',
      `import { isVowenTarget } from './vowen-context.mts'\n`,
    )
    writeGuard(
      dir,
      'zeta-guard',
      `import {\n  foo,\n  isVowenTarget,\n} from '../_shared/vowen-context.mts'\n`,
    )
    writeGuard(
      dir,
      'alpha-guard',
      `import { isVowenTarget } from '../_shared/vowen-context.mts'\n`,
    )
    writeGuard(
      dir,
      'safety-guard',
      `import { block } from '../_shared/io.mts'\n`,
    )

    assert.deepEqual(listConsultingGuards(dir), ['alpha-guard', 'zeta-guard'])
  })

  it('reports missing and unregistered convention guards in findDiscrepancies', () => {
    assert.deepEqual(findDiscrepancies(CONVENTION_GUARDS), [])

    const subset = CONVENTION_GUARDS.slice(1)
    const missing = findDiscrepancies(subset)
    assert.equal(missing.length, 1)
    assert.equal(missing[0]?.name, CONVENTION_GUARDS[0])
    assert.match(missing[0]!.problem, /does NOT import isVowenTarget/)

    const withExtra = [...CONVENTION_GUARDS, 'unregistered-guard']
    const extra = findDiscrepancies(withExtra)
    assert.equal(extra.length, 1)
    assert.equal(extra[0]?.name, 'unregistered-guard')
    assert.match(extra[0]!.problem, /is NOT in CONVENTION_GUARDS/)
  })

  it('handles bundle-only repos, passing repos, and discrepancy failures in main()', () => {
    const prevExitCode = process.exitCode
    try {
      // 1. Bundle-only member (no hook source dirs).
      process.exitCode = undefined
      mockState.runMainCalls[0]!.fn()
      assert.equal(process.exitCode, undefined)
      assert.equal(mockState.stdout.length, 1)
      assert.match(mockState.stdout[0]!, /bundle-only/)

      // 2. All CONVENTION_GUARDS consult isVowenTarget -> OK.
      mockState.stdout = []
      for (const name of CONVENTION_GUARDS) {
        writeGuard(
          tmpHooksDir,
          name,
          `import { isVowenTarget } from '../_shared/vowen-context.mts'\n`,
        )
      }
      main()
      assert.equal(process.exitCode, undefined)
      assert.equal(mockState.stdout.length, 1)
      assert.match(mockState.stdout[0]!, /OK: \d+ convention guard\(s\)/)

      // 3. Discrepancy -> prints stderr report and sets exitCode = 1.
      writeGuard(
        tmpHooksDir,
        'rogue-guard',
        `import { isVowenTarget } from '../_shared/vowen-context.mts'\n`,
      )
      main()
      assert.equal(process.exitCode, 1)
      const errText = mockState.stderr.join('')
      assert.match(errText, /1 discrepancy\(ies\)/)
      assert.match(errText, /rogue-guard: imports isVowenTarget/)
    } finally {
      process.exitCode = prevExitCode
    }
  })
})
