import assert from 'node:assert/strict'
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
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface SpawnCall {
  args: readonly string[]
  cmd: string
  options: unknown
}

interface MockState {
  debugs: Array<[string, string]>
  errors: string[]
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
  spawnCalls: SpawnCall[]
}

const initRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-sar-init-'))
const MOCK_KEY = Symbol.for('vowen.test.submodulesAreRootedInUpstream')
const state: MockState = {
  debugs: [],
  errors: [],
  isMain: true,
  logs: [],
  repoRoot: initRoot,
  runMainCalls: [],
  spawnCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/submodules-are-rooted-in-upstream.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:sar-paths' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:sar-debug' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:sar-cp' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:sar-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:sar-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:sar-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:sar-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { findVowenConfig as realFind, loadVowenConfig as realLoad } from ${JSON.stringify(PATHS_URL)}
          const s = globalThis[Symbol.for('vowen.test.submodulesAreRootedInUpstream')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
          export function findVowenConfig(repoRoot = REPO_ROOT) {
            return realFind(repoRoot)
          }
          export function loadVowenConfig(repoRoot = REPO_ROOT) {
            return realLoad(repoRoot)
          }
        `,
      }
    }
    if (url === 'mock:sar-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.submodulesAreRootedInUpstream')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:sar-cp') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.submodulesAreRootedInUpstream')]
          export function spawnSync(cmd, args, options) {
            s.spawnCalls.push({ cmd, args, options })
            return { status: 0 }
          }
        `,
      }
    }
    if (url === 'mock:sar-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.submodulesAreRootedInUpstream')]
          export function getScriptLogger() {
            return {
              error(msg) { s.errors.push(msg) },
              log(msg) { s.logs.push(msg) },
            }
          }
        `,
      }
    }
    if (url === 'mock:sar-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.submodulesAreRootedInUpstream')].isMain
          }
        `,
      }
    }
    if (url === 'mock:sar-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.submodulesAreRootedInUpstream')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  grandfatheredSubmodulePaths,
  isRootedInUpstream,
  main,
  scanMisrootedSubmodules,
  updateBaseline,
} =
  await import('../../../../.vowen/scripts/check/submodules-are-rooted-in-upstream.mts')

const ORIGINAL_ARGV = [...process.argv]

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sar-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeVowenConfig(repoRoot: string, value: unknown): string {
  const configPath = path.join(repoRoot, '.config', 'repo', 'vowen.json')
  mkdirSync(path.dirname(configPath), { recursive: true })
  writeFileSync(configPath, JSON.stringify(value, null, 2), 'utf8')
  return configPath
}

function writeGitmodules(repoRoot: string, content: string): void {
  writeFileSync(path.join(repoRoot, '.gitmodules'), content, 'utf8')
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initRoot, { recursive: true, force: true })
})

describe('submodules-are-rooted-in-upstream', () => {
  afterEach(() => {
    state.setRepoRoot?.(initRoot)
    state.debugs.length = 0
    state.errors.length = 0
    state.logs.length = 0
    state.spawnCalls.length = 0
    process.argv = [...ORIGINAL_ARGV]
  })

  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')
    assert.equal(state.runMainCalls[0]!.fn(), 0)
  })

  it('validates upstream/<name> paths in isRootedInUpstream', () => {
    assert.equal(isRootedInUpstream('upstream/foo'), true)
    assert.equal(isRootedInUpstream('upstream\\foo'), true)
    assert.equal(isRootedInUpstream('upstream/'), false)
    assert.equal(isRootedInUpstream('upstream/a/b'), false)
    assert.equal(isRootedInUpstream('packages/pkg/upstream/foo'), false)
    assert.equal(isRootedInUpstream('vendor/foo'), false)
  })

  it('reads grandfatheredSubmodulePaths safely across missing/invalid configs', t => {
    const dir = makeTempDir(t)
    assert.deepEqual(grandfatheredSubmodulePaths(dir), [])

    writeVowenConfig(dir, { submoduleRoots: null })
    assert.deepEqual(grandfatheredSubmodulePaths(dir), [])

    writeVowenConfig(dir, { submoduleRoots: 'invalid' })
    assert.deepEqual(grandfatheredSubmodulePaths(dir), [])

    writeVowenConfig(dir, { submoduleRoots: { grandfathered: 'not-array' } })
    assert.deepEqual(grandfatheredSubmodulePaths(dir), [])

    writeVowenConfig(dir, {
      submoduleRoots: { grandfathered: ['vendor/a', 42, 'packages/b'] },
    })
    assert.deepEqual(grandfatheredSubmodulePaths(dir), [
      'vendor/a',
      'packages/b',
    ])

    state.setRepoRoot?.(dir)
    assert.deepEqual(grandfatheredSubmodulePaths(), ['vendor/a', 'packages/b'])
  })

  it('scans .gitmodules for misrooted or missing-path entries', t => {
    const dir = makeTempDir(t)
    assert.deepEqual(scanMisrootedSubmodules(dir), [])

    writeGitmodules(
      dir,
      [
        '[submodule "ok"]',
        '\tpath = upstream/ok',
        '\turl = https://example.com/ok.git',
        '[submodule "nested"]',
        '\tpath = packages/app/upstream/nested',
        '\turl = https://example.com/nested.git',
        '[submodule "no-path"]',
        '\turl = https://example.com/no-path.git',
      ].join('\n'),
    )

    assert.deepEqual(scanMisrootedSubmodules(dir), [
      { name: 'nested', submodulePath: 'packages/app/upstream/nested' },
      { name: 'no-path', submodulePath: '<missing>' },
    ])

    state.setRepoRoot?.(dir)
    assert.equal(scanMisrootedSubmodules().length, 2)
  })

  it('updates baseline in .config/repo/vowen.json when present', t => {
    const dir = makeTempDir(t)
    assert.equal(updateBaseline(dir), undefined)

    const configPath = writeVowenConfig(dir, { keep: true })
    writeGitmodules(
      dir,
      [
        '[submodule "z"]',
        '\tpath = vendor/z',
        '[submodule "a"]',
        '\tpath = packages/a',
        '[submodule "ok"]',
        '\tpath = upstream/ok',
      ].join('\n'),
    )

    const written = updateBaseline(dir)
    assert.deepEqual(written, ['packages/a', 'vendor/z'])
    const saved = JSON.parse(readFileSync(configPath, 'utf8')) as Record<
      string,
      unknown
    >
    assert.equal(saved['keep'], true)
    assert.deepEqual(saved['submoduleRoots'], {
      grandfathered: ['packages/a', 'vendor/z'],
    })
  })

  it('handles --update-baseline with and without vowen.json in main()', t => {
    const missingDir = makeTempDir(t)
    state.setRepoRoot?.(missingDir)
    process.argv = ['node', 'script.mts', '--update-baseline']

    assert.equal(main(), 1)
    assert.equal(state.errors.length, 1)
    assert.match(state.errors[0]!, /no \.config\/repo\/vowen\.json/)
    assert.equal(state.spawnCalls.length, 0)

    state.errors.length = 0
    const dir = makeTempDir(t)
    const configPath = writeVowenConfig(dir, {})
    writeGitmodules(
      dir,
      ['[submodule "bad"]', '\tpath = vendor/bad'].join('\n'),
    )
    state.setRepoRoot?.(dir)

    assert.equal(main(), 0)
    assert.equal(state.spawnCalls.length, 1)
    assert.equal(state.spawnCalls[0]!.cmd, process.execPath)
    assert.equal(state.spawnCalls[0]!.args[1], configPath)
    assert.deepEqual(state.logs, [
      'submodules-are-rooted-in-upstream: baseline updated — 1 grandfathered submodule path(s).',
    ])
  })

  it('reports clean, grandfathered-exempt, and failing findings in main()', t => {
    const cleanDir = makeTempDir(t)
    writeGitmodules(
      cleanDir,
      ['[submodule "ok"]', '\tpath = upstream/ok'].join('\n'),
    )
    state.setRepoRoot?.(cleanDir)
    process.argv = ['node', 'script.mts']

    assert.equal(main(), 0)
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        'every submodule lives at the repo-root upstream/<name> home',
      ],
    ])

    state.debugs.length = 0
    const exemptDir = makeTempDir(t)
    writeVowenConfig(exemptDir, {
      submoduleRoots: { grandfathered: ['vendor/legacy'] },
    })
    writeGitmodules(
      exemptDir,
      ['[submodule "legacy"]', '\tpath = vendor/legacy'].join('\n'),
    )
    state.setRepoRoot?.(exemptDir)

    assert.equal(main(), 0)
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        'no new misrooted submodule; 1 grandfathered path(s) still owe the move to upstream/<name>',
      ],
    ])

    const failDir = makeTempDir(t)
    writeGitmodules(
      failDir,
      ['[submodule "rogue"]', '\tpath = packages/rogue'].join('\n'),
    )
    state.setRepoRoot?.(failDir)

    assert.equal(main(), 1)
    assert.equal(state.errors.length, 3)
    assert.match(state.errors[0]!, /1 submodule\(s\) live outside/)
    assert.match(
      state.errors[2]!,
      /\[submodule "rogue"\] path = packages\/rogue/,
    )
  })
})
