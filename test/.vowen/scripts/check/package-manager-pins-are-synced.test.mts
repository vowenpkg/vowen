import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface PinsSyncedMockState {
  debugCalls: Array<{ args: unknown[]; namespace: string }>
  logs: Array<{ level: string; message?: string | undefined }>
  repoRoot: string
  runMainCalls: Array<{ fn: () => number; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.packageManagerPinsAreSynced')
const initialRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-pm-pins-init-'),
)
const state: PinsSyncedMockState = {
  debugCalls: [],
  logs: [],
  repoRoot: initialRepoRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/package-manager-pins-are-synced.mts'),
).href
const SYNC_PINS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'sync/package-manager-pins.mts'),
).href
const LOGGER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?pm-pins-synced-mock=1'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === `${LOGGER_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.packageManagerPinsAreSynced')]
          const logger = {
            error: message => s.logs.push({ level: 'error', message }),
            fail: message => s.logs.push({ level: 'fail', message }),
            group: () => s.logs.push({ level: 'group' }),
            groupEnd: () => s.logs.push({ level: 'groupEnd' }),
            log: message => s.logs.push({ level: 'log', message }),
            warn: message => s.logs.push({ level: 'warn', message }),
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
          const s = globalThis[Symbol.for('vowen.test.packageManagerPinsAreSynced')]
          export function debugNs(namespace, ...args) {
            s.debugCalls.push({ namespace, args })
          }
        `,
      }
    }
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import path from 'node:path'
          const s = globalThis[Symbol.for('vowen.test.packageManagerPinsAreSynced')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
          export function resolvePnpmLockPath(repoRoot) {
            return path.join(repoRoot, 'pnpm-lock.yaml')
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.packageManagerPinsAreSynced')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../sync-package-manager-pins.mts') {
        return { shortCircuit: true, url: SYNC_PINS_URL }
      }
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === LOGGER_URL ||
        resolved.url === DEBUG_URL ||
        resolved.url === PATHS_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const { findManagerLockDrift, findPinDrift, main } =
  await import('../../../../.vowen/scripts/check/package-manager-pins-are-synced.mts')

const originalArgv = process.argv
const originalExitCode = process.exitCode

function makeTempRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pm-pins-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeJson(filePath: string, data: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

function writeTools(
  repoRoot: string,
  { npmVersion = '11.3.0', pnpmVersion = '11.8.0' } = {},
): void {
  writeJson(path.join(repoRoot, '.vowen/scripts/setup/external-tools.json'), {
    tools: {
      npm: { version: npmVersion },
      pnpm: { version: pnpmVersion },
    },
  })
}

afterEach(() => {
  state.debugCalls.length = 0
  state.logs.length = 0
  process.argv = originalArgv
  process.exitCode = originalExitCode
})

after(() => {
  hooks.deregister()
  rmSync(initialRepoRoot, { recursive: true, force: true })
})

describe('package-manager-pins-are-synced', () => {
  it('findPinDrift returns empty when package.json pins match external-tools.json', t => {
    const repoRoot = makeTempRepo(t)
    writeTools(repoRoot, { npmVersion: '11.3.0', pnpmVersion: '11.8.0' })
    writeJson(path.join(repoRoot, 'package.json'), {
      devEngines: {
        packageManager: {
          name: 'pnpm',
          onFail: 'error',
          version: '>=11.0.0 <12.0.0',
        },
      },
      engines: {
        npm: '>=11.3.0',
        pnpm: '>=11.5.0',
      },
    })

    assert.deepEqual(findPinDrift(repoRoot), [])
  })

  it('findPinDrift handles missing or non-matching engines.pnpm floor', t => {
    const repoRoot = makeTempRepo(t)
    writeTools(repoRoot, { npmVersion: '11.3.0', pnpmVersion: '11.8.0' })

    writeJson(path.join(repoRoot, 'package.json'), {
      engines: null,
    })
    const driftNullEngines = findPinDrift(repoRoot)
    assert.ok(
      driftNullEngines.some(
        d => d.field === 'engines.pnpm' && d.expected === '>=11.8.0',
      ),
    )

    writeJson(path.join(repoRoot, 'package.json'), {
      engines: { pnpm: 123 },
    })
    const driftNumericPnpm = findPinDrift(repoRoot)
    assert.ok(
      driftNumericPnpm.some(
        d => d.field === 'engines.pnpm' && d.expected === '>=11.8.0',
      ),
    )

    writeJson(path.join(repoRoot, 'package.json'), {
      engines: { pnpm: '^11.8.0' },
    })
    const driftCaretPnpm = findPinDrift(repoRoot)
    assert.ok(
      driftCaretPnpm.some(
        d => d.field === 'engines.pnpm' && d.expected === '>=11.8.0',
      ),
    )
  })

  it('findManagerLockDrift detects absent, matching, and mismatched pnpm manager locks', t => {
    const repoRoot = makeTempRepo(t)
    writeTools(repoRoot, { pnpmVersion: '11.8.0' })

    assert.equal(findManagerLockDrift(repoRoot), undefined)

    writeFileSync(
      path.join(repoRoot, 'pnpm-lock.yaml'),
      [
        "lockfileVersion: '9.0'",
        'importers:',
        '  .:',
        '    packageManagerDependencies:',
        '      pnpm:',
        '        specifier: 11.8.0',
        '        version: 11.8.0',
        '',
      ].join('\n'),
      'utf8',
    )
    assert.equal(findManagerLockDrift(repoRoot), undefined)

    writeFileSync(
      path.join(repoRoot, 'pnpm-lock.yaml'),
      [
        "lockfileVersion: '9.0'",
        'importers:',
        '  .:',
        '    packageManagerDependencies:',
        '      pnpm:',
        '        specifier: 11.7.0',
        '        version: 11.7.0',
        '',
      ].join('\n'),
      'utf8',
    )
    assert.deepEqual(findManagerLockDrift(repoRoot), {
      actual: '11.7.0',
      expected: '11.8.0',
    })
  })

  it('main fails with exitCode 1 when pnpm manager lock disagrees with external-tools.json', t => {
    const repoRoot = makeTempRepo(t)
    state.setRepoRoot!(repoRoot)
    writeTools(repoRoot, { pnpmVersion: '11.8.0' })
    writeFileSync(
      path.join(repoRoot, 'pnpm-lock.yaml'),
      [
        "lockfileVersion: '9.0'",
        'importers:',
        '  .:',
        '    packageManagerDependencies:',
        '      pnpm:',
        '        specifier: 11.7.0',
        '        version: 11.7.0',
        '',
      ].join('\n'),
      'utf8',
    )

    assert.equal(main(), 1)
    assert.equal(process.exitCode, 1)
    assert.equal(state.logs[0]!.level, 'fail')
    assert.match(
      state.logs[0]!.message!,
      /selected 11\.7\.0; external-tools\.json requires 11\.8\.0/,
    )
    assert.equal(state.logs[1]!.level, 'error')
    assert.match(state.logs[1]!.message!, /update:pnpm/)
  })

  it('main warns and returns 0 when pins are behind external-tools.json', t => {
    const repoRoot = makeTempRepo(t)
    state.setRepoRoot!(repoRoot)
    writeTools(repoRoot, { npmVersion: '11.4.0', pnpmVersion: '11.8.0' })
    writeJson(path.join(repoRoot, 'package.json'), {
      devEngines: {
        packageManager: {
          name: 'pnpm',
          onFail: 'error',
          version: '>=11.0.0 <12.0.0',
        },
      },
      engines: {
        npm: '>=11.3.0',
        pnpm: '>=11.8.0',
      },
      packageManager: 'pnpm@11.7.0',
    })

    assert.equal(main(), 0)
    assert.equal(process.exitCode, originalExitCode)
    assert.equal(state.logs[0]!.level, 'warn')
    assert.match(state.logs[0]!.message!, /trail external-tools\.json/)
    assert.ok(state.logs.some(l => l.level === 'group'))
    assert.ok(state.logs.some(l => l.level === 'groupEnd'))
    assert.ok(
      state.logs.some(
        l => l.level === 'warn' && l.message?.includes('engines.npm'),
      ),
    )
    assert.ok(
      state.logs.some(
        l =>
          l.level === 'log' && l.message?.includes('package-manager-pins.mts'),
      ),
    )
  })

  it('main fails and returns 1 when pins have drifted ahead of external-tools.json', t => {
    const repoRoot = makeTempRepo(t)
    state.setRepoRoot!(repoRoot)
    writeTools(repoRoot, { npmVersion: '11.3.0', pnpmVersion: '11.8.0' })
    writeJson(path.join(repoRoot, 'package.json'), {
      devEngines: {
        packageManager: {
          name: 'pnpm',
          onFail: 'error',
          version: '>=11.0.0 <12.0.0',
        },
      },
      engines: {
        npm: '>=11.9.0',
        pnpm: '>=11.8.0',
      },
    })

    assert.equal(main(), 1)
    assert.equal(process.exitCode, 1)
    assert.equal(state.logs[0]!.level, 'fail')
    assert.match(state.logs[0]!.message!, /drifted from external-tools\.json/)
    assert.ok(state.logs.some(l => l.level === 'group'))
    assert.ok(state.logs.some(l => l.level === 'groupEnd'))
    assert.ok(
      state.logs.some(
        l => l.level === 'fail' && l.message?.includes('engines.npm'),
      ),
    )
    assert.equal(state.logs.at(-1)!.level, 'error')
  })

  it('main logs debugNs on clean unless --quiet is set', t => {
    const repoRoot = makeTempRepo(t)
    state.setRepoRoot!(repoRoot)
    writeTools(repoRoot, { npmVersion: '11.3.0', pnpmVersion: '11.8.0' })
    writeJson(path.join(repoRoot, 'package.json'), {
      devEngines: {
        packageManager: {
          name: 'pnpm',
          onFail: 'error',
          version: '>=11.0.0 <12.0.0',
        },
      },
      engines: {
        npm: '>=11.3.0',
        pnpm: '>=11.8.0',
      },
    })

    process.argv = ['node', 'script.mts']
    assert.equal(main(), 0)
    assert.equal(state.debugCalls.length, 1)
    assert.equal(state.debugCalls[0]!.namespace, 'vowen:check')

    state.debugCalls.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    assert.equal(main(), 0)
    assert.equal(state.debugCalls.length, 0)
  })

  it('registers CLI entrypoint with runMain when executed as main module', t => {
    const repoRoot = makeTempRepo(t)
    state.setRepoRoot!(repoRoot)
    writeTools(repoRoot, { npmVersion: '11.3.0', pnpmVersion: '11.8.0' })
    writeJson(path.join(repoRoot, 'package.json'), {
      devEngines: {
        packageManager: {
          name: 'pnpm',
          onFail: 'error',
          version: '>=11.0.0 <12.0.0',
        },
      },
      engines: {
        npm: '>=11.3.0',
        pnpm: '>=11.8.0',
      },
    })

    assert.equal(state.runMainCalls.length, 1)
    const [{ fn, meta }] = state.runMainCalls
    assert.match(meta.describe, /package-manager pins/)
    assert.match(meta.help, /--quiet/)
    assert.equal(meta.json, 'result')

    process.argv = ['node', 'script.mts', '--quiet']
    assert.equal(fn(), 0)
  })
})
