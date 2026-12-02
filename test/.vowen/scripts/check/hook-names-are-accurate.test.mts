import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-hook-names-suite-'))
const tmpMainRepo = path.join(tmpRoot, 'main-repo')
mkdirSync(tmpMainRepo, { recursive: true })

const MOCK_KEY = Symbol.for('vowen.test.hookNamesMocks')
const mockState = {
  debugCalls: [] as Array<{ args: unknown[]; namespaces: string }>,
  fails: [] as string[],
  repoRoot: tmpMainRepo,
  runMainCalls: [] as Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>,
  setRepoRoot: undefined as ((root: string) => void) | undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:names-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookNamesMocks')]
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = root => { REPO_ROOT = root }
        `,
      }
    }
    if (url === 'mock:names-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:names-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookNamesMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:names-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookNamesMocks')]
          export function getScriptLogger() {
            return { fail: message => state.fails.push(message) }
          }
        `,
      }
    }
    if (url === 'mock:names-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookNamesMocks')]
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
        '/.vowen/scripts/check/hook-names-are-accurate.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:names-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:names-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:names-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:names-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:names-debug' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { declaredType, findMismatches, listHookNames, main, typeMismatch } =
  await import('../../../../.vowen/scripts/check/hook-names-are-accurate.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

function resetDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

function writeHookModule(
  hooksDir: string,
  name: string,
  source: string,
): string {
  const dir = path.join(hooksDir, name)
  mkdirSync(dir, { recursive: true })
  const indexPath = path.join(dir, 'index.mts')
  writeFileSync(indexPath, source, 'utf8')
  return indexPath
}

describe('hook-names-are-accurate', () => {
  beforeEach(() => {
    resetDir(tmpMainRepo)
    mockState.debugCalls.length = 0
    mockState.fails.length = 0
    mockState.setRepoRoot?.(tmpMainRepo)
  })

  it('lists hook directories while skipping _shared, dotfiles, files, and broken symlinks', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-list-hooks-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.deepEqual(listHookNames(path.join(dir, 'missing')), [])

    mkdirSync(path.join(dir, '_shared'))
    mkdirSync(path.join(dir, '.hidden'))
    mkdirSync(path.join(dir, 'alpha-guard'))
    mkdirSync(path.join(dir, 'beta-nudge'))
    writeFileSync(path.join(dir, 'index.cjs'), '', 'utf8')
    symlinkSync(path.join(dir, 'nonexistent-target'), path.join(dir, 'broken'))

    const names = listHookNames(dir).toSorted()
    assert.deepEqual(names, ['alpha-guard', 'beta-nudge'])
  })

  it('reads declared hook type from module exports and handles import failures', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-declared-type-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const guardIndex = writeHookModule(
      dir,
      'good-guard',
      "export const hook = { type: 'guard' }\n",
    )
    const noExportIndex = writeHookModule(
      dir,
      'empty-guard',
      'export const value = 1\n',
    )
    const missingIndex = path.join(dir, 'does-not-exist', 'index.mts')

    assert.equal(await declaredType(guardIndex), 'guard')
    assert.equal(await declaredType(noExportIndex), undefined)
    assert.equal(await declaredType(missingIndex), undefined)
  })

  it('evaluates typeMismatch rules for guard, nudge, and other suffixes', () => {
    assert.equal(typeMismatch('setup-something', undefined), undefined)
    assert.equal(typeMismatch('valid-guard', 'guard'), undefined)
    assert.equal(typeMismatch('valid-nudge', 'nudge'), undefined)
    assert.deepEqual(typeMismatch('missing-guard', undefined), {
      name: 'missing-guard',
      kind: 'no-hook-export',
      declaredType: undefined,
    })
    assert.deepEqual(typeMismatch('missing-nudge', undefined), {
      name: 'missing-nudge',
      kind: 'no-hook-export',
      declaredType: undefined,
    })
    assert.deepEqual(typeMismatch('wrong-guard', 'nudge'), {
      name: 'wrong-guard',
      kind: 'type-mismatch',
      declaredType: 'nudge',
    })
    assert.deepEqual(typeMismatch('wrong-nudge', 'guard'), {
      name: 'wrong-nudge',
      kind: 'type-mismatch',
      declaredType: 'guard',
    })
  })

  it('finds and sorts mismatches across a hooks directory', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-find-mismatches-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    writeHookModule(dir, 'setup-env', 'export const ok = true\n')
    writeHookModule(
      dir,
      'clean-guard',
      "export const hook = { type: 'guard' }\n",
    )
    writeHookModule(
      dir,
      'z-wrong-nudge',
      "export const hook = { type: 'guard' }\n",
    )
    writeHookModule(dir, 'a-missing-guard', 'export const nope = true\n')

    const mismatches = await findMismatches(dir)
    assert.deepEqual(mismatches, [
      {
        name: 'a-missing-guard',
        kind: 'no-hook-export',
        declaredType: undefined,
      },
      {
        name: 'z-wrong-nudge',
        kind: 'type-mismatch',
        declaredType: 'guard',
      },
    ])
  })

  it('runs main() for failing, passing, and --quiet cases plus entrypoint wiring', async t => {
    const previousExitCode = process.exitCode
    const previousArgv = process.argv
    t.after(() => {
      process.exitCode = previousExitCode
      process.argv = previousArgv
    })

    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    // 1. Passing repo with no mismatches emits debugNs.
    const hooksDir = path.join(tmpMainRepo, '.claude', 'hooks', 'vowen')
    writeHookModule(
      hooksDir,
      'ok-guard',
      "export const hook = { type: 'guard' }\n",
    )
    writeHookModule(
      hooksDir,
      'ok-nudge',
      "export const hook = { type: 'nudge' }\n",
    )

    process.exitCode = undefined
    process.argv = ['node', 'hook-names-are-accurate.mts']
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.fails, [])
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.namespaces, 'vowen:check')

    // 2. --quiet suppresses debugNs on success.
    mockState.debugCalls.length = 0
    process.argv = ['node', 'hook-names-are-accurate.mts', '--quiet']
    await main()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.debugCalls.length, 0)

    // 3. Failing repo covering all four mismatch message variants.
    const failRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-names-fail-'))
    t.after(() => rmSync(failRepo, { recursive: true, force: true }))
    const failHooksDir = path.join(failRepo, '.claude', 'hooks', 'vowen')
    writeHookModule(failHooksDir, 'no-export-guard', 'export const a = 1\n')
    writeHookModule(failHooksDir, 'no-export-nudge', 'export const b = 2\n')
    writeHookModule(
      failHooksDir,
      'wrong-type-guard',
      "export const hook = { type: 'nudge' }\n",
    )
    writeHookModule(
      failHooksDir,
      'wrong-type-nudge',
      "export const hook = { type: 'guard' }\n",
    )
    mockState.setRepoRoot?.(failRepo)

    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 5)
    assert.match(mockState.fails[1]!, /no-export-guard.*-guard/)
    assert.match(mockState.fails[2]!, /no-export-nudge.*-nudge/)
    assert.match(mockState.fails[3]!, /wrong-type-guard.*guard/)
    assert.match(mockState.fails[4]!, /wrong-type-nudge.*nudge/)
  })
})
