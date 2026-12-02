import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'

const tmpRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-hook-main-guarded-suite-'),
)
const tmpMainRepo = path.join(tmpRoot, 'main-repo')
const tmpHookTestsDir = path.join(tmpRoot, 'hook-tests')
mkdirSync(tmpMainRepo, { recursive: true })
mkdirSync(tmpHookTestsDir, { recursive: true })

const MOCK_KEY = Symbol.for('vowen.test.hookMainGuardedMocks')
const mockState = {
  debugCalls: [] as Array<{ args: unknown[]; namespaces: string }>,
  errors: [] as string[],
  groupCalls: [] as string[],
  groupEndCount: 0,
  hookTestDirs: [tmpHookTestsDir],
  ownsRelocatedTests: true,
  repoRoot: tmpMainRepo,
  runMainCalls: [] as Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>,
  updatePaths: undefined as (() => void) | undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:guarded-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookMainGuardedMocks')]
          export const HOOK_TEST_DIRS = state.hookTestDirs
          export let OWNS_RELOCATED_TESTS = state.ownsRelocatedTests
          export let REPO_ROOT = state.repoRoot
          state.updatePaths = () => {
            OWNS_RELOCATED_TESTS = state.ownsRelocatedTests
            REPO_ROOT = state.repoRoot
          }
        `,
      }
    }
    if (url === 'mock:guarded-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:guarded-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookMainGuardedMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:guarded-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookMainGuardedMocks')]
          export function getScriptLogger() {
            return {
              error: message => state.errors.push(message),
              group: (label = '') => state.groupCalls.push(label),
              groupEnd: () => { state.groupEndCount += 1 },
            }
          }
        `,
      }
    }
    if (url === 'mock:guarded-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookMainGuardedMocks')]
          export function debugNs(namespaces, ...args) {
            state.debugCalls.push({ namespaces, args })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/hook-main-is-entrypoint-guarded.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:guarded-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:guarded-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:guarded-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:guarded-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:guarded-debug' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { aTestImportsModule, main, scanHookMains, unguardedInvocation } =
  await import('../../../../.vowen/scripts/check/hook-main-is-entrypoint-guarded.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

function resetTempDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

function writeHook(
  baseDir: string,
  name: string,
  indexSource?: string,
): string {
  const hookDir = path.join(baseDir, name)
  mkdirSync(hookDir, { recursive: true })
  if (indexSource !== undefined) {
    writeFileSync(path.join(hookDir, 'index.mts'), indexSource, 'utf8')
  }
  return hookDir
}

describe('hook-main-is-entrypoint-guarded', () => {
  beforeEach(() => {
    resetTempDir(tmpMainRepo)
    resetTempDir(tmpHookTestsDir)
    mockState.debugCalls.length = 0
    mockState.errors.length = 0
    mockState.groupCalls.length = 0
    mockState.groupEndCount = 0
    mockState.ownsRelocatedTests = true
    mockState.repoRoot = tmpMainRepo
    mockState.updatePaths?.()
  })

  it('detects unguarded column-0 main() and guard invocations', () => {
    assert.equal(unguardedInvocation('void main()\n'), 'void main()')
    assert.equal(unguardedInvocation('await main()\n'), 'await main(')
    assert.equal(
      unguardedInvocation('main().catch(console.error)\n'),
      'main().catch(',
    )
    assert.equal(unguardedInvocation('main()\n'), 'main()')
    assert.equal(
      unguardedInvocation('await withBashGuard(handler)\n'),
      'await withBashGuard(',
    )
    assert.equal(
      unguardedInvocation('await withEditGuard(handler)\n'),
      'await withEditGuard(',
    )
    assert.equal(
      unguardedInvocation(
        'if (isHookEntrypoint(import.meta.url)) {\n  void main()\n}\n',
      ),
      undefined,
    )
    assert.equal(unguardedInvocation('export const x = 1\n'), undefined)
  })

  it('detects single-string, split-import, and local test imports', t => {
    const hookDir = path.join(tmpRoot, 'local-hook')
    t.after(() => rmSync(hookDir, { recursive: true, force: true }))
    mkdirSync(path.join(hookDir, 'test'), { recursive: true })

    assert.equal(aTestImportsModule('missing-hook'), false)

    writeFileSync(
      path.join(tmpHookTestsDir, 'single-hook.test.mts'),
      "import { helper } from '../../../.claude/hooks/vowen/single-hook/index.mts'\n",
      'utf8',
    )
    assert.equal(aTestImportsModule('single-hook'), true)

    writeFileSync(
      path.join(tmpHookTestsDir, 'split-hook.test.mts'),
      "const mod = await import(path.join(dir, 'split-hook', 'index.mts'))\n",
      'utf8',
    )
    assert.equal(aTestImportsModule('split-hook'), true)

    writeFileSync(
      path.join(tmpHookTestsDir, 'spawn-only.test.mts'),
      "import { spawnSync } from 'node:child_process'\n",
      'utf8',
    )
    assert.equal(aTestImportsModule('spawn-only'), false)

    // Unreadable directory named *.test.mts is skipped without throwing, and
    // non-importing local test returns false.
    mkdirSync(path.join(hookDir, 'test', 'unreadable.test.mts'), {
      recursive: true,
    })
    writeFileSync(
      path.join(hookDir, 'test', 'noop.test.mts'),
      "import assert from 'node:assert/strict'\n",
      'utf8',
    )
    assert.equal(aTestImportsModule('local-hook', hookDir), false)

    writeFileSync(
      path.join(hookDir, 'test', 'imports.test.mts'),
      "import { run } from '../index.mts'\n",
      'utf8',
    )
    assert.equal(aTestImportsModule('local-hook', hookDir), true)
  })

  it('scans packages/check/repo and .claude/hooks trees respecting ownership and exemptions', t => {
    const repo = mkdtempSync(path.join(os.tmpdir(), 'vowen-scan-hooks-'))
    t.after(() => rmSync(repo, { recursive: true, force: true }))

    assert.deepEqual(scanHookMains(repo, { ownsRelocatedTests: false }), {
      hits: [],
      scanned: 0,
    })

    // Catalog layout: packages/ai/catalog/hooks/vowen exists, .claude/hooks/repo missing.
    const catalogHooks = path.join(
      repo,
      'packages',
      'ai',
      'catalog',
      'hooks',
      'vowen',
    )
    writeHook(catalogHooks, '_shared', 'void main()\n')
    writeHook(catalogHooks, 'doc-only-hook')
    writeHook(catalogHooks, 'untested-hook', 'void main()\n')
    writeHook(
      catalogHooks,
      'guarded-hook',
      'if (isHookEntrypoint(import.meta.url)) {\n  void main()\n}\n',
    )
    writeHook(catalogHooks, 'unguarded-hook', 'void main()\n')

    writeFileSync(
      path.join(tmpHookTestsDir, 'guarded-hook.test.mts'),
      "import { x } from '../guarded-hook/index.mts'\n",
      'utf8',
    )
    writeFileSync(
      path.join(tmpHookTestsDir, 'unguarded-hook.test.mts'),
      "import { x } from '../unguarded-hook/index.mts'\n",
      'utf8',
    )

    const catalogScan = scanHookMains(repo, { ownsRelocatedTests: true })
    assert.equal(catalogScan.scanned, 2)
    assert.deepEqual(catalogScan.hits, [
      {
        file: path.join(
          'packages',
          'ai',
          'catalog',
          'hooks',
          'vowen',
          'unguarded-hook',
          'index.mts',
        ),
        invocation: 'void main()',
      },
    ])

    // Non-catalog layout: .claude/hooks/vowen + .claude/hooks/repo.
    const fallbackRepo = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-scan-fallback-'),
    )
    t.after(() => rmSync(fallbackRepo, { recursive: true, force: true }))
    writeHook(
      path.join(fallbackRepo, '.claude', 'hooks', 'vowen'),
      'guarded-hook',
      'export function helper() {}\n',
    )
    writeHook(
      path.join(fallbackRepo, '.claude', 'hooks', 'repo'),
      'unguarded-hook',
      'await withEditGuard(fn)\n',
    )

    const fallbackScan = scanHookMains(fallbackRepo, {
      ownsRelocatedTests: true,
    })
    assert.equal(fallbackScan.scanned, 2)
    assert.deepEqual(fallbackScan.hits, [
      {
        file: path.join(
          '.claude',
          'hooks',
          'repo',
          'unguarded-hook',
          'index.mts',
        ),
        invocation: 'await withEditGuard(',
      },
    ])
  })

  it('handles main() failures, vacuous scans, quiet flag, and entrypoint wiring', t => {
    const previousExitCode = process.exitCode
    const previousArgv = process.argv
    t.after(() => {
      process.exitCode = previousExitCode
      process.argv = previousArgv
    })

    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    // 1. Vacuous scan when OWNS_RELOCATED_TESTS is true and scanned === 0.
    process.exitCode = undefined
    process.argv = ['node', 'hook-main-is-entrypoint-guarded.mts']
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 1)
    assert.match(mockState.errors[0]!, /scanned 0 hooks/)

    // 2. Unguarded hit reports error with grouped remediation instructions.
    mockState.errors.length = 0
    writeHook(
      path.join(tmpMainRepo, '.claude', 'hooks', 'vowen'),
      'bad-hook',
      'main()\n',
    )
    writeFileSync(
      path.join(tmpHookTestsDir, 'bad-hook.test.mts'),
      "import { x } from '../bad-hook/index.mts'\n",
      'utf8',
    )
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.groupCalls.length, 2)
    assert.equal(mockState.groupEndCount, 2)
    assert.match(mockState.errors[1]!, /bad-hook\/index\.mts/)

    // 3. Clean scan emits debugNs unless --quiet is passed.
    mockState.errors.length = 0
    writeHook(
      path.join(tmpMainRepo, '.claude', 'hooks', 'vowen'),
      'bad-hook',
      'if (isHookEntrypoint(import.meta.url)) {\n  void main()\n}\n',
    )
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.namespaces, 'vowen:check')

    // 4. Member mode (OWNS_RELOCATED_TESTS = false) with --quiet suppresses debugNs.
    mockState.debugCalls.length = 0
    mockState.ownsRelocatedTests = false
    mockState.updatePaths?.()
    process.argv = ['node', 'hook-main-is-entrypoint-guarded.mts', '--quiet']
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.debugCalls.length, 0)
  })
})
