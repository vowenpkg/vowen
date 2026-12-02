import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface StrayArtifactsMockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  fails: string[]
  groupEnds: number
  groups: number
  infos: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<void> | void; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
  spawnImpl: (
    command: string,
    args: readonly string[],
    options: unknown,
  ) => Promise<{ stdout?: string | undefined } | undefined>
  substeps: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.strayArtifactsAreAbsent')
const state: StrayArtifactsMockState = {
  debugCalls: [],
  fails: [],
  groupEnds: 0,
  groups: 0,
  infos: [],
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
  spawnImpl: async () => ({ stdout: '' }),
  substeps: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/stray-artifacts-are-absent.mts'),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:stray-artifacts-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:stray-artifacts-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:stray-artifacts-debug' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:stray-artifacts-child-process' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:stray-artifacts-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:stray-artifacts-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:stray-artifacts-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.strayArtifactsAreAbsent')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:stray-artifacts-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.strayArtifactsAreAbsent')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(msg),
              group: () => { s.groups += 1 },
              groupEnd: () => { s.groupEnds += 1 },
              info: msg => s.infos.push(msg),
              substep: msg => s.substeps.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:stray-artifacts-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.strayArtifactsAreAbsent')]
          export function debugNs(ns, ...args) {
            s.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:stray-artifacts-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.strayArtifactsAreAbsent')]
          export function spawn(command, args, options) {
            return s.spawnImpl(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:stray-artifacts-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.strayArtifactsAreAbsent')].isMain
          }
        `,
      }
    }
    if (url === 'mock:stray-artifacts-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.strayArtifactsAreAbsent')]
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
  SCRATCH_DIR_SEGMENTS,
  STRAY_BASENAME_PATTERNS,
  findStrayArtifacts,
  isInScratchDir,
  isStrayArtifact,
  isTestFixture,
  worktreePaths,
} =
  await import('../../../../.vowen/scripts/check/stray-artifacts-are-absent.mts')

const savedArgv = [...process.argv]

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-stray-artifacts-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

afterEach(() => {
  state.debugCalls = []
  state.fails = []
  state.groupEnds = 0
  state.groups = 0
  state.infos = []
  state.spawnImpl = async () => ({ stdout: '' })
  state.substeps = []
  process.argv = [...savedArgv]
  process.exitCode = undefined
})

describe('stray-artifacts-are-absent', () => {
  it('registers entrypoint with runMain and handles unavailable git, clean checkout, and stray artifacts', async t => {
    const repo = makeTempDir(t)
    state.setRepoRoot!(repo)
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')

    const runEntrypoint = state.runMainCalls[0]!.fn

    // 1. Git unavailable without --quiet -> logs info and stays exitCode undefined.
    process.argv = ['node', 'stray-artifacts-are-absent.mts']
    state.spawnImpl = async () => {
      throw new Error('git not installed')
    }
    await runEntrypoint()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(state.infos, [
      'stray-artifacts-are-absent: no git; nothing to check.',
    ])

    // 2. Git unavailable with --quiet -> suppresses info.
    state.infos = []
    process.argv = ['node', 'stray-artifacts-are-absent.mts', '--quiet']
    await runEntrypoint()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(state.infos, [])

    // 3. Clean checkout without --quiet -> calls debugNs.
    process.argv = ['node', 'stray-artifacts-are-absent.mts']
    state.spawnImpl = async () => ({ stdout: 'src/index.mts\nREADME.md\n' })
    await runEntrypoint()
    assert.equal(process.exitCode, undefined)
    assert.equal(state.debugCalls.length, 1)
    assert.equal(state.debugCalls[0]?.ns, 'vowen:check')

    // 4. Clean checkout with --quiet -> suppresses debugNs.
    state.debugCalls = []
    process.argv = ['node', 'stray-artifacts-are-absent.mts', '--quiet']
    await runEntrypoint()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(state.debugCalls, [])

    // 5. Stray artifacts present -> prints failure group and sets exitCode = 1.
    process.argv = ['node', 'stray-artifacts-are-absent.mts']
    state.spawnImpl = async (_cmd, args) => {
      if (args.includes('--others')) {
        return { stdout: 'b-trace.zip\nactionrunner-snapshot.yml\n' }
      }
      return { stdout: 'src/index.mts\n' }
    }
    await runEntrypoint()
    assert.equal(process.exitCode, 1)
    assert.match(state.fails[0] ?? '', /2 stray artifact\(s\) in the checkout:/)
    assert.equal(state.groups, 1)
    assert.equal(state.groupEnds, 1)
    assert.deepEqual(state.substeps, [
      'actionrunner-snapshot.yml',
      'b-trace.zip',
    ])
    assert.match(state.fails[1] ?? '', /^What:/)
    assert.match(state.fails[2] ?? '', /^Fix:/)
  })

  it('exposes SCRATCH_DIR_SEGMENTS and STRAY_BASENAME_PATTERNS', () => {
    assert.equal(SCRATCH_DIR_SEGMENTS.includes('coverage'), true)
    assert.equal(STRAY_BASENAME_PATTERNS.length, 8)
  })

  it('isInScratchDir detects scratch directory segments only in directory prefixes', () => {
    assert.equal(isInScratchDir('coverage/app-snapshot.json'), true)
    assert.equal(isInScratchDir('pkg\\node_modules\\dump.cpuprofile'), true)
    assert.equal(isInScratchDir('.cache/isolate-0x1.log'), true)
    assert.equal(isInScratchDir('coverage-isolated/core.123'), true)
    assert.equal(isInScratchDir('upstream/foo.stackdump'), true)
    assert.equal(isInScratchDir('coverage'), false)
    assert.equal(isInScratchDir('src/app-snapshot.json'), false)
  })

  it('isTestFixture exempts test/ and */fixtures/ paths', () => {
    assert.equal(isTestFixture('test/fixtures/page-snapshot.yml'), true)
    assert.equal(isTestFixture('packages/core/fixtures/trace.json'), true)
    assert.equal(isTestFixture('src/fixtures-helper/a-snapshot.yml'), false)
    assert.equal(isTestFixture('src/page-snapshot.yml'), false)
  })

  it('isStrayArtifact and findStrayArtifacts match scratch patterns, deduplicate, and sort', () => {
    assert.equal(isStrayArtifact('coverage/a-snapshot.json'), false)
    assert.equal(isStrayArtifact('test/a-snapshot.json'), false)
    assert.equal(isStrayArtifact('src/config.yml'), false)

    const paths = [
      '',
      'src/ok.mts',
      'coverage/ignored.cpuprofile',
      'test/ignored-snapshot.yml',
      'z-snapshot.yaml',
      'a-trace.json',
      'a-trace.json',
      'snapshot-42.txt',
      'dump.heapsnapshot',
      'prof.cpuprofile',
      'isolate-0x123-v8.log',
      'core.9999',
      'crash.stackdump',
    ]

    assert.deepEqual(findStrayArtifacts(paths), [
      'a-trace.json',
      'core.9999',
      'crash.stackdump',
      'dump.heapsnapshot',
      'isolate-0x123-v8.log',
      'prof.cpuprofile',
      'snapshot-42.txt',
      'z-snapshot.yaml',
    ])
  })

  it('worktreePaths combines tracked and untracked files, handles missing untracked/stdout, and returns undefined on git error', async t => {
    const repo = makeTempDir(t)
    const calls: Array<{ args: readonly string[]; command: string }> = []

    state.spawnImpl = async (command, args) => {
      calls.push({ args, command })
      if (args.includes('--others')) {
        return { stdout: 'untracked-a\r\nuntracked-b\r\n' }
      }
      return { stdout: 'tracked-a\ntracked-b\n\n' }
    }
    assert.deepEqual(await worktreePaths(repo), [
      'tracked-a',
      'tracked-b',
      'untracked-a',
      'untracked-b',
    ])
    assert.deepEqual(calls, [
      { args: ['ls-files'], command: 'git' },
      { args: ['ls-files', '--others', '--exclude-standard'], command: 'git' },
    ])

    // Missing stdout on tracked and failed untracked call falls back to empty array.
    state.spawnImpl = async (_command, args) => {
      if (args.includes('--others')) {
        throw new Error('untracked failed')
      }
      return undefined
    }
    assert.deepEqual(await worktreePaths(repo), [])

    // Failed tracked call returns undefined.
    state.spawnImpl = async () => {
      throw new Error('git unavailable')
    }
    assert.equal(await worktreePaths(repo), undefined)
  })
})
