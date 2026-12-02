import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface RootEntriesMockState {
  fails: string[]
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<void> | void; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
  spawnImpl: (
    command: string,
    args: readonly string[],
    options: unknown,
  ) => Promise<{ stdout?: string | undefined }>
}

const MOCK_KEY = Symbol.for('vowen.test.rootHasNoRogueEntries')
const state: RootEntriesMockState = {
  fails: [],
  isMain: true,
  logs: [],
  repoRoot: '',
  runMainCalls: [],
  spawnImpl: async () => ({ stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/root-has-no-rogue-entries.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:root-entries-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:root-entries-output' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:root-entries-child-process' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:root-entries-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:root-entries-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:root-entries-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.rootHasNoRogueEntries')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:root-entries-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.rootHasNoRogueEntries')]
          export function getScriptLogger() {
            return {
              log: msg => s.logs.push(msg),
              fail: msg => s.fails.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:root-entries-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.rootHasNoRogueEntries')]
          export function spawn(command, args, options) {
            return s.spawnImpl(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:root-entries-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.rootHasNoRogueEntries')].isMain
          }
        `,
      }
    }
    if (url === 'mock:root-entries-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.rootHasNoRogueEntries')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  ROOT_ALLOWLIST_PATH,
  SANCTIONED_ROOT_NAMES,
  SANCTIONED_ROOT_PATTERNS,
  collectRogueRootEntries,
  main,
  repoAllowlist,
  trackedTopLevelNames,
} =
  await import('../../../../.vowen/scripts/check/root-has-no-rogue-entries.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-root-entries-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeAllowlist(repoRoot: string, raw: string): void {
  const target = path.join(repoRoot, ROOT_ALLOWLIST_PATH)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, raw, 'utf8')
}

afterEach(() => {
  state.fails = []
  state.logs = []
  state.spawnImpl = async () => ({ stdout: '' })
  process.exitCode = undefined
})

describe('root-has-no-rogue-entries', () => {
  it('registers entrypoint with runMain when loaded as main module', async t => {
    const repo = makeTempDir(t)
    state.setRepoRoot!(repo)
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')
    state.spawnImpl = async () => ({ stdout: 'package.json\n' })
    await state.runMainCalls[0]?.fn()
    assert.equal(process.exitCode, 0)
  })

  it('exposes sanctioned names and patterns', () => {
    assert.equal(SANCTIONED_ROOT_NAMES.has('package.json'), true)
    assert.equal(SANCTIONED_ROOT_NAMES.has('.env'), false)
    assert.equal(
      SANCTIONED_ROOT_PATTERNS.some(re => re.test('LICENSE-MIT')),
      true,
    )
    assert.equal(
      SANCTIONED_ROOT_PATTERNS.some(re => re.test('tsconfig.dts.json')),
      true,
    )
  })

  it('repoAllowlist handles missing, invalid, non-object, and reasoned entries', t => {
    const missing = makeTempDir(t)
    assert.deepEqual([...repoAllowlist(missing)], [])

    const invalidJson = makeTempDir(t)
    writeAllowlist(invalidJson, '{not-json')
    assert.deepEqual([...repoAllowlist(invalidJson)], [])

    const noAllowObj = makeTempDir(t)
    writeAllowlist(noAllowObj, JSON.stringify({ allow: 'bad' }))
    assert.deepEqual([...repoAllowlist(noAllowObj)], [])

    const nullAllow = makeTempDir(t)
    writeAllowlist(nullAllow, JSON.stringify({ allow: null }))
    assert.deepEqual([...repoAllowlist(nullAllow)], [])

    const valid = makeTempDir(t)
    writeAllowlist(
      valid,
      JSON.stringify({
        allow: {
          'custom-a': 'needed by tool',
          'empty-reason': '',
          'non-string': 42,
        },
      }),
    )
    assert.deepEqual([...repoAllowlist(valid)], ['custom-a'])
  })

  it('collectRogueRootEntries filters sanctioned, pattern-matched, and allowlisted entries and sorts rogues', () => {
    const allowlist = new Set(['custom.lock'])
    const rogue = collectRogueRootEntries(
      [
        'package.json',
        'LICENSE.md',
        'LICENCE',
        'tsconfig.json',
        'tsconfig.build.json',
        'custom.lock',
        'zeta.txt',
        'alpha.txt',
      ],
      allowlist,
    )
    assert.deepEqual(rogue, ['alpha.txt', 'zeta.txt'])
  })

  it('trackedTopLevelNames parses git output, handles missing stdout, and returns undefined on error', async t => {
    const repo = makeTempDir(t)
    let capturedCall:
      | { command: string; args: readonly string[]; options: unknown }
      | undefined
    state.spawnImpl = async (command, args, options) => {
      capturedCall = { command, args, options }
      return { stdout: 'package.json\r\n\r\nREADME.md\n' }
    }
    assert.deepEqual(await trackedTopLevelNames(repo), [
      'package.json',
      'README.md',
    ])
    assert.equal(capturedCall?.command, 'git')
    assert.deepEqual(capturedCall?.args, ['ls-tree', '--name-only', 'HEAD'])

    state.spawnImpl = async () => ({ stdout: undefined })
    assert.deepEqual(await trackedTopLevelNames(repo), [])

    state.spawnImpl = async () => {
      throw new Error('git unavailable')
    }
    assert.equal(await trackedTopLevelNames(repo), undefined)
  })

  it('main handles unavailable git, clean repo (default and --quiet), and rogue entries', async t => {
    const repo = makeTempDir(t)
    state.setRepoRoot!(repo)

    // Git unavailable -> fails open with exitCode 0 and no output.
    state.spawnImpl = async () => {
      throw new Error('no git')
    }
    await main()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(state.logs, [])
    assert.deepEqual(state.fails, [])

    // Clean repo without --quiet -> logs success line.
    const origArgv = process.argv
    t.after(() => {
      process.argv = origArgv
    })
    process.argv = ['node', 'root-has-no-rogue-entries.mts']
    state.spawnImpl = async () => ({ stdout: 'package.json\nLICENSE\n' })
    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(state.logs.length, 1)
    assert.match(state.logs[0] ?? '', /every tracked root entry is sanctioned/)

    // Clean repo with --quiet -> suppresses success line.
    state.logs = []
    process.argv = ['node', 'root-has-no-rogue-entries.mts', '--quiet']
    await main()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(state.logs, [])

    // Rogue entries -> logs failure details and sets exitCode 1.
    process.argv = ['node', 'root-has-no-rogue-entries.mts']
    writeAllowlist(
      repo,
      JSON.stringify({ allow: { 'allowed-file': 'documented reason' } }),
    )
    state.spawnImpl = async () => ({
      stdout: 'package.json\nallowed-file\nrogue-b\nrogue-a\n',
    })
    await main()
    assert.equal(process.exitCode, 1)
    assert.match(state.fails[0] ?? '', /2 rogue tracked root entr\(ies\):/)
    assert.match(state.fails[1] ?? '', /rogue-a/)
    assert.match(state.fails[2] ?? '', /rogue-b/)
    assert.match(state.fails[3] ?? '', /What:/)
  })
})
