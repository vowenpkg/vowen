import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { runGit as realRunGit } from '../../../../packages/ai/catalog/hooks/vowen/_shared/git/runner.mts'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface NodeModulesSymlinkMockState {
  debugs: Array<[string, string]>
  isMain: boolean
  logs: Array<{
    level: 'fail' | 'group' | 'groupEnd' | 'log' | 'warn'
    msg?: string
  }>
  repoRoot: string
  runGitOverride?:
    | ((
        args: readonly string[],
        options?: { cwd?: string },
      ) => { status: number | null })
    | undefined
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.nodeModulesSymlinkIsIgnored')
const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-nm-symlink-root-'),
)

const state: NodeModulesSymlinkMockState = {
  debugs: [],
  isMain: true,
  logs: [],
  repoRoot: tempRepoRoot,
  runMainCalls: [],
}
const globals = globalThis as Record<PropertyKey, unknown>
globals[MOCK_KEY] = state
globals[Symbol.for('vowen.test.nodeModulesSymlinkRealRunGit')] = realRunGit

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/node-modules-symlink-is-ignored.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const LOGGER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const GIT_RUNNER_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../packages/ai/catalog/hooks/vowen/_shared/git/runner.mts',
  ),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?nm-symlink-mock=1'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === PATHS_URL ||
        resolved.url === LOGGER_URL ||
        resolved.url === DEBUG_URL ||
        resolved.url === GIT_RUNNER_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.nodeModulesSymlinkIsIgnored')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === `${LOGGER_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.nodeModulesSymlinkIsIgnored')]
          const logger = {
            fail: msg => s.logs.push({ level: 'fail', msg: String(msg) }),
            group: () => s.logs.push({ level: 'group' }),
            groupEnd: () => s.logs.push({ level: 'groupEnd' }),
            log: msg => s.logs.push({ level: 'log', msg: String(msg) }),
            warn: msg => s.logs.push({ level: 'warn', msg: String(msg) }),
          }
          export function getScriptLogger() { return logger }
        `,
      }
    }
    if (url === `${DEBUG_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.nodeModulesSymlinkIsIgnored')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === `${GIT_RUNNER_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.nodeModulesSymlinkIsIgnored')]
          const real = globalThis[Symbol.for('vowen.test.nodeModulesSymlinkRealRunGit')]
          export function runGit(args, options) {
            if (s.runGitOverride) {
              return s.runGitOverride(args, options)
            }
            return real(args, options)
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.nodeModulesSymlinkIsIgnored')].isMain
          }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.nodeModulesSymlinkIsIgnored')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { findNodeModulesSymlinkGaps, main, probeNodeModulesSymlinkIgnored } =
  await import('../../../../.vowen/scripts/check/node-modules-symlink-is-ignored.mts')

after(() => {
  delete globals[MOCK_KEY]
  delete globals[Symbol.for('vowen.test.nodeModulesSymlinkRealRunGit')]
  hooks.deregister()
  rmSync(tempRepoRoot, { force: true, recursive: true })
})

describe('node-modules-symlink-is-ignored', () => {
  const originalArgv = process.argv
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.argv = originalArgv
    process.exitCode = originalExitCode
    state.debugs.length = 0
    state.logs.length = 0
    state.runGitOverride = undefined
    rmSync(path.join(tempRepoRoot, '.gitignore'), { force: true })
    rmSync(path.join(tempRepoRoot, 'template'), {
      force: true,
      recursive: true,
    })
  })

  it('probes git check-ignore on real symlinks for universal, trailing-slash, and root-only patterns', () => {
    assert.deepEqual(probeNodeModulesSymlinkIgnored('**/node_modules\n'), {
      nestedIgnored: true,
      rootIgnored: true,
    })
    assert.deepEqual(probeNodeModulesSymlinkIgnored('node_modules/\n'), {
      nestedIgnored: false,
      rootIgnored: false,
    })
    assert.deepEqual(probeNodeModulesSymlinkIgnored('/node_modules\n'), {
      nestedIgnored: false,
      rootIgnored: true,
    })
  })

  it('returns undefined verdicts when git init fails or check-ignore exits unexpectedly', () => {
    state.runGitOverride = args => {
      if (args[0] === 'init') {
        return { status: 1 }
      }
      return { status: 0 }
    }
    assert.deepEqual(probeNodeModulesSymlinkIgnored('**/node_modules\n'), {
      nestedIgnored: undefined,
      rootIgnored: undefined,
    })

    state.runGitOverride = args => {
      if (args[0] === 'init') {
        return { status: 0 }
      }
      return { status: 128 }
    }
    assert.deepEqual(probeNodeModulesSymlinkIgnored('**/node_modules\n'), {
      nestedIgnored: undefined,
      rootIgnored: undefined,
    })
  })

  it('finds gaps across .gitignore and template/base/universal/.gitignore while skipping absent files', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-nm-gaps-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    assert.deepEqual(findNodeModulesSymlinkGaps(dir), [])

    writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n', 'utf8')
    mkdirSync(path.join(dir, 'template/base/universal'), { recursive: true })
    writeFileSync(
      path.join(dir, 'template/base/universal/.gitignore'),
      '/node_modules\n',
      'utf8',
    )

    assert.deepEqual(findNodeModulesSymlinkGaps(dir), [
      {
        file: '.gitignore',
        scopes: ['node_modules', 'packages/a/node_modules'],
      },
      {
        file: 'template/base/universal/.gitignore',
        scopes: ['packages/a/node_modules'],
      },
    ])
  })

  it('main logs debug on clean unless --quiet, and warns on gaps in report mode', () => {
    writeFileSync(
      path.join(tempRepoRoot, '.gitignore'),
      '**/node_modules\n',
      'utf8',
    )

    process.argv = ['node', 'script.mts']
    main()
    assert.equal(state.debugs.length, 1)
    assert.equal(state.debugs[0]![0], 'vowen:check')

    state.debugs.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    main()
    assert.equal(state.debugs.length, 0)

    writeFileSync(
      path.join(tempRepoRoot, '.gitignore'),
      'node_modules/\n',
      'utf8',
    )
    main()
    assert.equal(state.logs[0]?.level, 'warn')
    assert.match(state.logs[0]?.msg ?? '', /\(report-only\):$/)
    assert.equal(state.logs[1]?.level, 'group')
    assert.equal(state.logs[2]?.level, 'warn')
    assert.match(state.logs[2]?.msg ?? '', /\.gitignore — not ignored:/)
    assert.equal(state.logs[3]?.level, 'groupEnd')
    assert.equal(state.logs[4]?.level, 'log')
    assert.match(state.logs[4]?.msg ?? '', /Fix: replace/)
  })

  it('registers CLI entrypoint with runMain when executed as main module', () => {
    assert.equal(state.runMainCalls.length, 1)
    const [{ fn, meta }] = state.runMainCalls
    assert.match(meta.describe, /node_modules SYMLINK/)
    assert.equal(meta.json, 'result')
    fn()
  })
})
