import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GitSyncResult {
  status: number | null
  stdout: Buffer | string
}

interface SharedModulesMockState {
  argv: string[]
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  gitCalls: Array<{ args: string[]; opts: Record<string, unknown> }>
  gitResult: GitSyncResult
  isMain: boolean
  loggerCalls: Array<{ level: string; message?: string }>
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<number>; meta: ScriptMeta }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/shared-modules-are-named-util.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.sharedModulesAreNamedUtil.mocks')

const state: SharedModulesMockState = {
  argv: [],
  debugCalls: [],
  gitCalls: [],
  gitResult: { status: 0, stdout: '' },
  isMain: true,
  loggerCalls: [],
  repoRoot: '/virtual-vowen-root',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.sharedModulesAreNamedUtil.mocks')]
export const REPO_ROOT = state.repoRoot
`)

const GIT_EXEC_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.sharedModulesAreNamedUtil.mocks')]
export function gitSync(args, opts) {
  state.gitCalls.push({ args, opts })
  return state.gitResult
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.sharedModulesAreNamedUtil.mocks')]
export function getScriptArgs() {
  return state.argv
}
export function getScriptLogger() {
  return {
    error(message) { state.loggerCalls.push({ level: 'error', message }) },
    fail(message) { state.loggerCalls.push({ level: 'fail', message }) },
    info(message) { state.loggerCalls.push({ level: 'info', message }) },
    warn(message) { state.loggerCalls.push({ level: 'warn', message }) },
  }
}
`)

const DEBUG_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.sharedModulesAreNamedUtil.mocks')]
export function debugNs(namespaces, ...args) {
  state.debugCalls.push({ namespaces, args })
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.sharedModulesAreNamedUtil.mocks')]
export function isMainModule() {
  return state.isMain
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.sharedModulesAreNamedUtil.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: GIT_EXEC_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: DEBUG_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { repoSharedSpelling, SHARED_MODULE_NAMES, sharedModuleNameFault } =
  await import('../../../../.vowen/scripts/check/shared-modules-are-named-util.mts')

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

afterEach(() => {
  state.argv = []
  state.debugCalls = []
  state.gitCalls = []
  state.gitResult = { status: 0, stdout: '' }
  state.loggerCalls = []
})

describe('shared-modules-are-named-util', () => {
  it('exports canonical shared module spellings', () => {
    assert.deepEqual(SHARED_MODULE_NAMES, ['util', 'utils'])
  })

  describe('sharedModuleNameFault', () => {
    it('returns undefined for non-source files and properly named modules', () => {
      assert.equal(sharedModuleNameFault('README.md'), undefined)
      assert.equal(sharedModuleNameFault('src/tarball/util.mts'), undefined)
      assert.equal(sharedModuleNameFault('tarball.mts'), undefined)
      assert.equal(
        sharedModuleNameFault('unit/cache/cache.test.mts'),
        undefined,
      )
      assert.equal(
        sharedModuleNameFault('unit/cache/cache.spec.mts'),
        undefined,
      )
    })

    it('flags helper/helpers and directory-repeating filenames', () => {
      assert.match(
        sharedModuleNameFault('src/helpers.mts') ?? '',
        /`helpers` names the shape/,
      )
      assert.match(
        sharedModuleNameFault('src/helper.ts') ?? '',
        /`helper` names the shape/,
      )
      assert.match(
        sharedModuleNameFault('src\\tarball\\tarball-helpers.mts') ?? '',
        /`tarball-helpers` names the shape/,
      )
      assert.match(
        sharedModuleNameFault('src/tarball/tarball.mts') ?? '',
        /`tarball` repeats its directory `tarball\/`/,
      )
    })
  })

  describe('repoSharedSpelling', () => {
    it('detects none, single, and mixed shared module spellings', () => {
      assert.deepEqual(repoSharedSpelling(['README.md', 'src/index.mts']), {
        mixed: false,
        spelling: undefined,
      })
      assert.deepEqual(
        repoSharedSpelling(['src/a/util.mts', 'src/b/util.ts']),
        {
          mixed: false,
          spelling: 'util',
        },
      )
      assert.deepEqual(repoSharedSpelling(['src/a/utils.mts']), {
        mixed: false,
        spelling: 'utils',
      })
      assert.deepEqual(
        repoSharedSpelling(['src/a/util.mts', 'src/b/utils.mts']),
        {
          mixed: true,
          spelling: undefined,
        },
      )
    })
  })

  describe('main', () => {
    it('wires runMain with SCRIPT_META and returns 0 when git fails or no shared modules exist', async () => {
      assert.equal(state.runMainCalls.length, 1)
      assert.equal(state.runMainCalls[0]!.meta.json, 'result')

      state.gitResult = { status: 1, stdout: '' }
      const code = await state.runMainCalls[0]!.fn()
      assert.equal(code, 0)
      assert.equal(state.gitCalls.length, 1)
      assert.deepEqual(state.gitCalls[0]!.args, ['ls-files', '-z'])
      assert.equal(state.gitCalls[0]!.opts.cwd, state.repoRoot)
      assert.equal(state.debugCalls.length, 1)
      assert.match(
        String(state.debugCalls[0]!.args[0]),
        /no shared module needs a name yet/,
      )
    })

    it('reports single spelling from Buffer stdout and respects --quiet', async () => {
      state.gitResult = {
        status: 0,
        stdout: Buffer.from('README.md\0src/a/util.mts\0\0src/a/index.mts\0'),
      }
      assert.equal(await state.runMainCalls[0]!.fn(), 0)
      assert.equal(state.debugCalls.length, 1)
      assert.match(
        String(state.debugCalls[0]!.args[0]),
        /shared modules are named `util`\./,
      )

      state.debugCalls = []
      state.argv = ['--quiet']
      assert.equal(await state.runMainCalls[0]!.fn(), 0)
      assert.deepEqual(state.debugCalls, [])
    })

    it('warns on mixed repo spellings even when scoped paths are clean', async () => {
      state.gitResult = {
        status: 0,
        stdout: [
          'src/a/util.mts',
          'src/b/utils.mts',
          'src/bad/helpers.mts',
          'src/clean/index.mts',
        ].join('\0'),
      }
      state.argv = [path.posix.join('src', 'clean', 'index.mts')]

      const code = await state.runMainCalls[0]!.fn()
      assert.equal(code, 0)
      assert.equal(state.loggerCalls.length, 1)
      assert.equal(state.loggerCalls[0]!.level, 'warn')
      assert.match(
        state.loggerCalls[0]!.message ?? '',
        /uses BOTH `util` and `utils`/,
      )
    })

    it('returns 1 and prints faults and guidance when a faulted file is scanned', async () => {
      state.gitResult = {
        status: 0,
        stdout: 'src/tarball/tarball.mts\0src/foo/helpers.mts\0',
      }

      const code = await state.runMainCalls[0]!.fn()
      assert.equal(code, 1)
      assert.deepEqual(
        state.loggerCalls.map(entry => entry.level),
        ['fail', 'error', 'error', 'info', 'info', 'info'],
      )
      assert.match(
        state.loggerCalls[0]!.message ?? '',
        /shared-module naming \(2\)/,
      )
      assert.match(
        state.loggerCalls[1]!.message ?? '',
        /src\/tarball\/tarball\.mts/,
      )
      assert.match(
        state.loggerCalls[2]!.message ?? '',
        /src\/foo\/helpers\.mts/,
      )
      assert.match(
        state.loggerCalls[5]!.message ?? '',
        /No --fix: the replacement name is a judgment call/,
      )
    })
  })
})
