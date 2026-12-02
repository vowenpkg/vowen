import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const TARGET_URL = new URL(
  '../../../../.vowen/scripts/check/source-module-names-are-domain-nouns.mts',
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

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-smn-suite-'))

interface LogEvent {
  kind: 'error' | 'fail'
  message: string
}

interface MockState {
  events: LogEvent[]
  forceJson: boolean
  repoRoot: string
  runMainCalls: Array<{
    fn: () => unknown
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.sourceModuleNamesMocks')
const mockState: MockState = {
  events: [],
  forceJson: false,
  repoRoot: tmpRoot,
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_QUERY = '?smn-mock=1'
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.sourceModuleNamesMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.sourceModuleNamesMocks')]
          const logger = {
            error: message => state.events.push({ kind: 'error', message }),
            fail: message => state.events.push({ kind: 'fail', message }),
          }
          export function getScriptArgs() {
            return state.scriptArgs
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
          const state = globalThis[Symbol.for('vowen.test.sourceModuleNamesMocks')]
          export function isJsonRequested(argv) {
            return state.forceJson || argv.includes('--json')
          }
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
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

const { collectModuleNameFaults, inspectModuleNames, main } =
  await import('../../../../.vowen/scripts/check/source-module-names-are-domain-nouns.mts')

function initGitRepo(dir: string, files: Record<string, string>): void {
  const initRes = spawnSync('git', ['init'], { cwd: dir, encoding: 'utf8' })
  assert.equal(initRes.status, 0, initRes.stderr)
  const entries = Object.entries(files)
  for (let index = 0, { length } = entries; index < length; index += 1) {
    const [relPath, content] = entries[index]!
    const fullPath = path.join(dir, relPath)
    mkdirSync(path.dirname(fullPath), { recursive: true })
    writeFileSync(fullPath, content, 'utf8')
  }
  const addRes = spawnSync('git', ['add', '.'], { cwd: dir, encoding: 'utf8' })
  assert.equal(addRes.status, 0, addRes.stderr)
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { force: true, recursive: true })
})

describe('source-module-names-are-domain-nouns', () => {
  afterEach(() => {
    mockState.events.length = 0
    mockState.forceJson = false
    mockState.scriptArgs = []
  })

  it('collects faults only for verb-phrase source modules and normalizes paths', () => {
    const faults = collectModuleNameFaults([
      'src/manifest.mts',
      'src/user-profile.mts',
      'src/types.d.mts',
      'test/get-user.mts',
      String.raw`packages\core\src\read-config.mts`,
    ])

    assert.equal(faults.length, 1)
    assert.equal(faults[0]?.path, 'packages/core/src/read-config.mts')
    assert.match(faults[0]?.message ?? '', /verb-phrase/)
    assert.match(faults[0]?.suggestion ?? '', /config\.ts/)
  })

  it('inspects tracked git files, honors path filters, ignores deleted files, and throws on non-git dirs', t => {
    const nonGitDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-smn-nongit-'))
    t.after(() => rmSync(nonGitDir, { force: true, recursive: true }))

    assert.throws(
      () => inspectModuleNames(nonGitDir),
      /Cannot check source module names/,
    )

    const gitDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-smn-git-'))
    t.after(() => rmSync(gitDir, { force: true, recursive: true }))

    initGitRepo(gitDir, {
      'src/fetch-data.mts': 'export const ok = true\n',
      'src/ghost-get.mts': 'export const ghost = true\n',
      'src/manifest.mts': 'export const manifest = {}\n',
    })
    unlinkSync(path.join(gitDir, 'src/ghost-get.mts'))

    const allFaults = inspectModuleNames(gitDir)
    assert.equal(allFaults.length, 1)
    assert.equal(allFaults[0]?.path, 'src/fetch-data.mts')

    const filtered = inspectModuleNames(gitDir, { paths: ['src/manifest.mts'] })
    assert.deepEqual(filtered, [])
  })

  it('runs main() via entrypoint and handles clean, failing text, and failing json modes', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    initGitRepo(tmpRoot, {
      'src/domain.mts': 'export const domain = 1\n',
    })
    mockState.scriptArgs = ['--verbose']

    const cleanResult = mockState.runMainCalls[0]!.fn() as {
      data: { findings: unknown[] }
      exitCode: number
    }
    assert.equal(cleanResult.exitCode, 0)
    assert.deepEqual(cleanResult.data.findings, [])
    assert.equal(mockState.events.length, 0)

    mkdirSync(path.join(tmpRoot, 'src'), { recursive: true })
    writeFileSync(
      path.join(tmpRoot, 'src/build-report.mts'),
      'export const report = 1\n',
      'utf8',
    )
    const addRes = spawnSync('git', ['add', 'src/build-report.mts'], {
      cwd: tmpRoot,
      encoding: 'utf8',
    })
    assert.equal(addRes.status, 0, addRes.stderr)

    mockState.scriptArgs = ['src']
    const failResult = main()
    assert.equal(failResult.exitCode, 1)
    assert.equal(mockState.events[0]?.kind, 'fail')
    assert.match(mockState.events[0]?.message ?? '', /1 invalid filename/)
    assert.equal(mockState.events[1]?.kind, 'error')
    assert.match(
      mockState.events[1]?.message ?? '',
      /Where: src\/build-report\.mts\./,
    )

    mockState.events.length = 0
    mockState.forceJson = true
    const jsonResult = main()
    assert.equal(jsonResult.exitCode, 1)
    assert.equal(mockState.events.length, 0)
  })

  it('answers --help and --describe --json as a CLI entrypoint', () => {
    const helpRes = spawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(helpRes.status, 0, helpRes.stderr)
    assert.match(helpRes.stdout, /source-module-names-are-domain-nouns\.mts/)

    const descRes = spawnSync(
      process.execPath,
      [TARGET_PATH, '--describe', '--json'],
      { encoding: 'utf8' },
    )
    assert.equal(descRes.status, 0, descRes.stderr)
    assert.match(descRes.stdout, /domain names/)
  })
})
