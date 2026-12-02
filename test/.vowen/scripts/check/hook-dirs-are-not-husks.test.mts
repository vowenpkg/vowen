import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface HookHusksMockState {
  debugs: Array<[string, string]>
  errors: string[]
  fails: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.hookDirsAreNotHusks')
const globals = globalThis as Record<PropertyKey, unknown>

const defaultTempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-hook-husks-root-'),
)

const state: HookHusksMockState = {
  debugs: [],
  errors: [],
  fails: [],
  isMain: true,
  repoRoot: defaultTempRoot,
  runMainCalls: [],
}
globals[MOCK_KEY] = state

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/hook-dirs-are-not-husks.mts',
  ),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:husks-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:husks-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:husks-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:husks-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:husks-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:husks-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.hookDirsAreNotHusks')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:husks-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.hookDirsAreNotHusks')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(String(msg)),
              fail: msg => s.fails.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:husks-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.hookDirsAreNotHusks')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:husks-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.hookDirsAreNotHusks')].isMain
          }
        `,
      }
    }
    if (url === 'mock:husks-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.hookDirsAreNotHusks')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { isHusk, main, scanHookDirs } =
  await import('../../../../.vowen/scripts/check/hook-dirs-are-not-husks.mts')

after(() => {
  hook.deregister()
  rmSync(defaultTempRoot, { recursive: true, force: true })
  delete globals[MOCK_KEY]
})

afterEach(() => {
  state.debugs.length = 0
  state.errors.length = 0
  state.fails.length = 0
  process.exitCode = undefined
})

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-hook-husks-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function withArgv<T>(argv: string[], fn: () => T): T {
  const previous = process.argv
  process.argv = ['node', 'hook-dirs-are-not-husks.mts', ...argv]
  try {
    return fn()
  } finally {
    process.argv = previous
  }
}

describe('hook-dirs-are-not-husks', () => {
  it('isHusk checks for index.mts, install.mts, or README.md marker files', t => {
    const dir = makeTempDir(t)
    const emptyHook = path.join(dir, 'empty-hook')
    mkdirSync(path.join(emptyHook, 'node_modules'), { recursive: true })
    assert.equal(isHusk(emptyHook), true)

    for (const marker of ['index.mts', 'install.mts', 'README.md']) {
      const validDir = path.join(dir, `with-${marker}`)
      mkdirSync(validDir, { recursive: true })
      writeFileSync(path.join(validDir, marker), '// ok\n', 'utf8')
      assert.equal(isHusk(validDir), false)
    }
  })

  it('scanHookDirs skips missing roots, non-hook dirs, non-directory entries, and valid hooks while reporting husks', t => {
    const root = makeTempDir(t)
    assert.deepEqual(scanHookDirs(root), [])

    const vowenDir = path.join(root, '.claude', 'hooks', 'vowen')
    const repoDir = path.join(root, '.claude', 'hooks', 'repo')
    mkdirSync(path.join(vowenDir, '_shared'), { recursive: true })
    mkdirSync(path.join(vowenDir, '_dist'), { recursive: true })
    writeFileSync(path.join(vowenDir, 'stray-file.txt'), 'hi', 'utf8')

    mkdirSync(path.join(vowenDir, 'valid-hook'), { recursive: true })
    writeFileSync(path.join(vowenDir, 'valid-hook', 'index.mts'), '', 'utf8')

    mkdirSync(path.join(vowenDir, 'old-husk', 'node_modules'), {
      recursive: true,
    })
    mkdirSync(path.join(repoDir, 'empty-repo-husk'), { recursive: true })

    assert.deepEqual(scanHookDirs(root), [
      {
        dir: path.join('.claude', 'hooks', 'vowen', 'old-husk'),
        contents: ['node_modules'],
      },
      {
        dir: path.join('.claude', 'hooks', 'repo', 'empty-repo-husk'),
        contents: [],
      },
    ])
  })

  it('main registers entrypoint, passes cleanly with/without --quiet, and fails on husk hits', t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')

    const cleanRoot = makeTempDir(t)
    mkdirSync(path.join(cleanRoot, '.claude', 'hooks', 'vowen', 'ok-hook'), {
      recursive: true,
    })
    writeFileSync(
      path.join(cleanRoot, '.claude', 'hooks', 'vowen', 'ok-hook', 'README.md'),
      '# ok\n',
      'utf8',
    )
    state.setRepoRoot?.(cleanRoot)

    withArgv([], () => state.runMainCalls[0]!.fn())
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        '[check-hook-dirs-are-not-husks] no husk hook directories.',
      ],
    ])

    state.debugs.length = 0
    withArgv(['--quiet'], () => main())
    assert.deepEqual(state.debugs, [])

    const huskRoot = makeTempDir(t)
    mkdirSync(
      path.join(
        huskRoot,
        '.claude',
        'hooks',
        'vowen',
        'leftover',
        'node_modules',
      ),
      { recursive: true },
    )
    state.setRepoRoot?.(huskRoot)
    withArgv([], () => main())
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 2)
    assert.match(state.fails[0]!, /husk hook directories/)
    assert.equal(
      state.fails[1],
      `  ${path.join('.claude', 'hooks', 'vowen', 'leftover')} — contains only [node_modules]`,
    )
    assert.equal(state.errors.length, 1)
    assert.match(state.errors[0]!, /These are rename leftovers/)
  })
})
