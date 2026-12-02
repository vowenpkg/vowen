import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { EntryScript } from '../../../../.vowen/scripts/entry-scripts/discovery.mts'

const TARGET_URL = new URL(
  '../../../../.vowen/scripts/check/entry-scripts-are-born-tested.mts',
  import.meta.url,
).href
const TARGET_PATH = fileURLToPath(TARGET_URL)
const PATHS_URL = new URL(
  '../../../../.vowen/scripts/paths.mts',
  import.meta.url,
).href
const SCRIPT_OUTPUT_URL = new URL(
  '../../../../.vowen/scripts/process/script-output.mts',
  import.meta.url,
).href
const IS_MAIN_URL = new URL(
  '../../../../.vowen/scripts/process/is-main-module.mts',
  import.meta.url,
).href
const RUN_MAIN_URL = new URL(
  '../../../../.vowen/scripts/process/main/run.mts',
  import.meta.url,
).href

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-born-tested-suite-'))

interface LogEntry {
  level: 'error' | 'log'
  message: string
}

interface SpawnCall {
  args: readonly string[]
  command: string
  options: unknown
}

interface MockState {
  logs: LogEntry[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
  spawnCalls: SpawnCall[]
}

const MOCK_KEY = Symbol.for('vowen.test.bornTestedMocks')
const mockState: MockState = {
  logs: [],
  repoRoot: tmpRoot,
  runMainCalls: [],
  spawnCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_QUERY = '?born-tested-mock=1'
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realPaths from ${JSON.stringify(PATHS_URL)}
          const state = globalThis[Symbol.for('vowen.test.bornTestedMocks')]
          export const REPO_ROOT = state.repoRoot
          export function findVowenConfig(repoRoot = REPO_ROOT) {
            return realPaths.findVowenConfig(repoRoot)
          }
          export function loadVowenConfig(repoRoot = REPO_ROOT) {
            return realPaths.loadVowenConfig(repoRoot)
          }
        `,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.bornTestedMocks')]
          const logger = {
            error: message => state.logs.push({ level: 'error', message }),
            log: message => state.logs.push({ level: 'log', message }),
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.bornTestedMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'node:child_process?born-tested-mock=1') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.bornTestedMocks')]
          export function spawnSync(command, args, options) {
            state.spawnCalls.push({ command, args, options })
            return { status: 0, stdout: '', stderr: '' }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === 'node:child_process') {
        return {
          shortCircuit: true,
          url: 'node:child_process?born-tested-mock=1',
        }
      }
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === PATHS_URL ||
        resolved.url === SCRIPT_OUTPUT_URL ||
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

const { grandfatheredScripts, main, scanUntested, updateBaseline } =
  await import('../../../../.vowen/scripts/check/entry-scripts-are-born-tested.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { force: true, recursive: true })
})

function writeRepoConfig(repoRoot: string, payload: unknown): string {
  const cfgPath = path.join(repoRoot, '.config', 'repo', 'vowen.json')
  mkdirSync(path.dirname(cfgPath), { recursive: true })
  writeFileSync(cfgPath, JSON.stringify(payload, null, 2), 'utf8')
  return cfgPath
}

describe('entry-scripts-are-born-tested', () => {
  const originalArgv = [...process.argv]
  const originalDebug = process.env['SOCKET_DEBUG']

  afterEach(() => {
    process.argv = [...originalArgv]
    if (originalDebug === undefined) {
      delete process.env['SOCKET_DEBUG']
    } else {
      process.env['SOCKET_DEBUG'] = originalDebug
    }
    mockState.logs.length = 0
    mockState.spawnCalls.length = 0
  })

  it('reads grandfatheredScripts across missing, malformed, and valid configs', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-born-gf-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    assert.deepEqual(grandfatheredScripts(dir), [])

    writeRepoConfig(dir, { bornTested: null })
    assert.deepEqual(grandfatheredScripts(dir), [])

    writeRepoConfig(dir, { bornTested: 'not-an-object' })
    assert.deepEqual(grandfatheredScripts(dir), [])

    writeRepoConfig(dir, { bornTested: { grandfathered: 'not-array' } })
    assert.deepEqual(grandfatheredScripts(dir), [])

    writeRepoConfig(dir, {
      bornTested: {
        grandfathered: ['scripts/repo/a.mts', 42, null, 'scripts/repo/b.mts'],
      },
    })
    assert.deepEqual(grandfatheredScripts(dir), [
      'scripts/repo/a.mts',
      'scripts/repo/b.mts',
    ])
  })

  it('scans untested repo entry scripts and honors bare and check-prefixed tests', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-born-scan-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    mkdirSync(path.join(dir, 'test', 'scripts', 'repo'), { recursive: true })
    writeFileSync(
      path.join(dir, 'test', 'scripts', 'repo', 'tested.test.mts'),
      'export {}\n',
      'utf8',
    )
    writeFileSync(
      path.join(dir, 'test', 'scripts', 'repo', 'check-gate.test.mts'),
      'export {}\n',
      'utf8',
    )
    writeFileSync(
      path.join(dir, 'test', 'scripts', 'repo', 'check-noncheck.test.mts'),
      'export {}\n',
      'utf8',
    )

    const entries: EntryScript[] = [
      { file: '.vowen/scripts/internal.mts', parseable: true, text: '' },
      { file: 'scripts/vowen/synced.mts', parseable: true, text: '' },
      { file: 'scripts/repo/tested.mts', parseable: true, text: '' },
      { file: 'scripts/repo/untested.mts', parseable: true, text: '' },
      { file: 'scripts/repo/check/gate.mts', parseable: true, text: '' },
      { file: 'scripts/repo/noncheck.mts', parseable: true, text: '' },
    ]

    assert.deepEqual(scanUntested(dir, entries), [
      { file: 'scripts/repo/untested.mts', wanted: 'untested.test.mts' },
      { file: 'scripts/repo/noncheck.mts', wanted: 'noncheck.test.mts' },
    ])

    // Default entries discovery over real files in temp dir
    mkdirSync(path.join(dir, 'scripts', 'repo'), { recursive: true })
    writeFileSync(
      path.join(dir, 'scripts', 'repo', 'cli.mts'),
      '#!/usr/bin/env node\nexport const x = 1\n',
      'utf8',
    )
    assert.deepEqual(scanUntested(dir), [
      { file: 'scripts/repo/cli.mts', wanted: 'cli.test.mts' },
    ])
  })

  it('updates baseline in .config/repo/vowen.json or returns undefined when absent', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-born-base-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    assert.equal(updateBaseline(dir), undefined)

    const cfgPath = writeRepoConfig(dir, { keepMe: true })
    mkdirSync(path.join(dir, 'scripts', 'repo'), { recursive: true })
    writeFileSync(
      path.join(dir, 'scripts', 'repo', 'zeta.mts'),
      '#!/usr/bin/env node\n',
      'utf8',
    )
    writeFileSync(
      path.join(dir, 'scripts', 'repo', 'alpha.mts'),
      '#!/usr/bin/env node\n',
      'utf8',
    )

    const written = updateBaseline(dir)
    assert.deepEqual(written, [
      'scripts/repo/alpha.mts',
      'scripts/repo/zeta.mts',
    ])

    const persisted = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
      bornTested: { grandfathered: string[] }
      keepMe: boolean
    }
    assert.equal(persisted.keepMe, true)
    assert.deepEqual(persisted.bornTested.grandfathered, [
      'scripts/repo/alpha.mts',
      'scripts/repo/zeta.mts',
    ])
  })

  it('runs main() in check mode and --update-baseline mode, including entrypoint guard', t => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    // 1. --update-baseline without config -> returns 1 and logs error
    rmSync(path.join(tmpRoot, '.config'), { force: true, recursive: true })
    process.argv = [
      'node',
      'entry-scripts-are-born-tested.mts',
      '--update-baseline',
    ]
    assert.equal(mockState.runMainCalls[0]!.fn(), 1)
    assert.equal(mockState.spawnCalls.length, 0)
    assert.equal(mockState.logs[0]?.level, 'error')
    assert.match(
      mockState.logs[0]?.message ?? '',
      /no \.config\/repo\/vowen\.json/,
    )

    // 2. --update-baseline with config -> writes baseline, invokes formatter, returns 0
    mockState.logs.length = 0
    const cfgPath = writeRepoConfig(tmpRoot, {})
    mkdirSync(path.join(tmpRoot, 'scripts', 'repo'), { recursive: true })
    writeFileSync(
      path.join(tmpRoot, 'scripts', 'repo', 'one.mts'),
      '#!/usr/bin/env node\n',
      'utf8',
    )
    assert.equal(main(), 0)
    assert.equal(mockState.spawnCalls.length, 1)
    assert.equal(mockState.spawnCalls[0]?.args[1], cfgPath)
    assert.equal(mockState.logs[0]?.level, 'log')
    assert.match(
      mockState.logs[0]?.message ?? '',
      /baseline updated — 1 grandfathered script\(s\)\./,
    )

    // 3. Normal check mode with all untested scripts grandfathered -> returns 0 + debugNs
    mockState.logs.length = 0
    process.argv = ['node', 'entry-scripts-are-born-tested.mts']
    process.env['SOCKET_DEBUG'] = 'vowen:check'
    const debugCalls: unknown[][] = []
    t.mock.method(console, 'info', (...args: unknown[]) => {
      debugCalls.push(args)
    })
    assert.equal(main(), 0)
    assert.equal(debugCalls.length, 1)
    assert.match(
      String(debugCalls[0]?.[0]),
      /every new repo entry script is born with a unit test/,
    )

    // 4. Normal check mode with an un-grandfathered untested script -> returns 1
    assert.equal(
      main({
        entries: [{ file: 'scripts/repo/two.mts', parseable: true, text: '' }],
      }),
      1,
    )
    assert.equal(mockState.logs.length, 3)
    assert.match(
      mockState.logs[0]?.message ?? '',
      /1 entry script\(s\) have no/,
    )
    assert.match(
      mockState.logs[2]?.message ?? '',
      /scripts\/repo\/two\.mts \(wanted test\/\*\*\/two\.test\.mts\)/,
    )
  })

  it('answers --help as a CLI entrypoint', () => {
    const res = spawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /entry-scripts-are-born-tested\.mts/)
  })
})
