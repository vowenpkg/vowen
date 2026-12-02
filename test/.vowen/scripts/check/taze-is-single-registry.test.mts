import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { TAZE_FAST_NPM_META_HOST } from '../../../../packages/ai/catalog/hooks/vowen/_shared/denied-domains.mts'

interface LoggerCall {
  level: 'error' | 'fail' | 'info' | 'log' | 'warn'
  message: string
}

interface GitSyncReturn {
  status: number | null
  stdout?: string | null
}

interface TazeMockState {
  gitSync: (
    args: readonly string[],
    options?: { cwd?: string },
  ) => GitSyncReturn
  loggerCalls: LoggerCall[]
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/taze-is-single-registry.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.tazeIsSingleRegistry.mocks')

const state: TazeMockState = {
  gitSync: () => ({ status: 0, stdout: '' }),
  loggerCalls: [],
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.tazeIsSingleRegistry.mocks')]
export function getScriptLogger() {
  return {
    error(message) { state.loggerCalls.push({ level: 'error', message }) },
    fail(message) { state.loggerCalls.push({ level: 'fail', message }) },
    info(message) { state.loggerCalls.push({ level: 'info', message }) },
    log(message) { state.loggerCalls.push({ level: 'log', message }) },
    warn(message) { state.loggerCalls.push({ level: 'warn', message }) },
  }
}
`)

const GIT_EXEC_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.tazeIsSingleRegistry.mocks')]
export function gitSync(args, options) {
  return state.gitSync(args, options)
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
export function isMainModule() {
  return true
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.tazeIsSingleRegistry.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: GIT_EXEC_MOCK_URL }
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

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const mod =
  await import('../../../../.vowen/scripts/check/taze-is-single-registry.mts')

describe('taze-is-single-registry', () => {
  beforeEach(() => {
    state.gitSync = () => ({ status: 0, stdout: '' })
    state.loggerCalls = []
  })

  it('trackedFiles returns NUL-split files and handles non-zero status or null stdout', () => {
    state.gitSync = () => ({ status: 1, stdout: 'ignored\0' })
    assert.deepEqual(mod.trackedFiles('/tmp/repo'), [])

    state.gitSync = () => ({ status: 0, stdout: null })
    assert.deepEqual(mod.trackedFiles('/tmp/repo'), [])

    state.gitSync = () => ({ status: 0, stdout: 'src/a.ts\0\0src/b.ts\0' })
    assert.deepEqual(mod.trackedFiles('/tmp/repo'), ['src/a.ts', 'src/b.ts'])
  })

  it('scanForForbiddenHost respects exemptions, unreadable files, and reports hits', () => {
    const contents = new Map<string, string>([
      [
        '.claude/hooks/vowen/_shared/denied-domains.mts',
        TAZE_FAST_NPM_META_HOST,
      ],
      [
        'scripts/vowen/check/taze-is-single-registry.mts',
        TAZE_FAST_NPM_META_HOST,
      ],
      ['taze-is-single-registry.test.mts', TAZE_FAST_NPM_META_HOST],
      ['CHANGELOG.md', TAZE_FAST_NPM_META_HOST],
      ['.claude/hooks/vowen/_dist/hook.js', TAZE_FAST_NPM_META_HOST],
      ['clean.txt', 'registry.npmjs.org'],
      ['bad-one.yml', `allow: ${TAZE_FAST_NPM_META_HOST}`],
    ])

    const hits = mod.scanForForbiddenHost(
      [...contents.keys(), 'missing.txt'],
      file => contents.get(file),
    )
    assert.deepEqual(hits, ['bad-one.yml'])
  })

  it('main passes when no tracked files carry the forbidden host', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-taze-clean-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    writeFileSync(path.join(dir, 'ok.txt'), 'registry.npmjs.org\n')
    state.gitSync = () => ({
      status: 0,
      stdout: 'ok.txt\0deleted-mid-scan.txt\0',
    })

    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
    })
    process.exitCode = undefined

    mod.main({ cwd: dir })
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(state.loggerCalls, [
      {
        level: 'log',
        message: 'taze is single-registry: no forbidden endpoint.',
      },
    ])
  })

  it('main reports singular and plural violations and sets exitCode 1', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-taze-fail-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    mkdirSync(path.join(dir, 'sub'), { recursive: true })
    writeFileSync(
      path.join(dir, 'one.txt'),
      `host=${TAZE_FAST_NPM_META_HOST}\n`,
    )
    writeFileSync(
      path.join(dir, 'sub', 'two.txt'),
      `url=https://${TAZE_FAST_NPM_META_HOST}\n`,
    )

    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
    })

    // Singular violation.
    state.gitSync = () => ({ status: 0, stdout: 'one.txt\0' })
    process.exitCode = undefined
    mod.main({ cwd: dir })
    assert.equal(process.exitCode, 1)
    assert.equal(state.loggerCalls[0]?.level, 'fail')
    assert.match(state.loggerCalls[0]?.message ?? '', /one\.txt/u)
    assert.equal(
      state.loggerCalls[2]?.message,
      '1 taze single-registry violation.',
    )

    // Plural violations.
    state.loggerCalls = []
    state.gitSync = () => ({ status: 0, stdout: 'one.txt\0sub/two.txt\0' })
    process.exitCode = undefined
    mod.main({ cwd: dir })
    assert.equal(process.exitCode, 1)
    assert.equal(
      state.loggerCalls[3]?.message,
      '2 taze single-registry violations.',
    )
  })

  it('main defaults cwd to dot and runMain invokes main callback', t => {
    assert.equal(state.runMainCalls.length, 1)
    const entry = state.runMainCalls[0]!
    assert.match(entry.meta.describe, /configured registry only/u)
    assert.match(entry.meta.help, /taze-is-single-registry\.mts/u)
    assert.equal(entry.meta.json, 'result')

    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
    })
    process.exitCode = undefined

    state.gitSync = () => ({ status: 0, stdout: '' })
    entry.fn()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(state.loggerCalls, [
      {
        level: 'log',
        message: 'taze is single-registry: no forbidden endpoint.',
      },
    ])
  })

  it('CLI responds to --describe', () => {
    const result = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /configured registry only/u)
  })
})
