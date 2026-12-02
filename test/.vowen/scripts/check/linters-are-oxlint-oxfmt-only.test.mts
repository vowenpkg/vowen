import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface OxlintOnlyMockState {
  debugs: Array<[string, string]>
  errors: string[]
  gitStdout: unknown
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.lintersAreOxlintOxfmtOnly')
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-oxlint-only-root-'),
)

const state: OxlintOnlyMockState = {
  debugs: [],
  errors: [],
  gitStdout: '',
  isMain: true,
  repoRoot: tempRepoRoot,
  runMainCalls: [],
}
globals[MOCK_KEY] = state

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/linters-are-oxlint-oxfmt-only.mts',
  ),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:oxlint-only-git' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:oxlint-only-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:oxlint-only-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:oxlint-only-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:oxlint-only-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:oxlint-only-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:oxlint-only-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.lintersAreOxlintOxfmtOnly')]
          export function gitSync() { return { stdout: s.gitStdout } }
        `,
      }
    }
    if (url === 'mock:oxlint-only-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.lintersAreOxlintOxfmtOnly')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === 'mock:oxlint-only-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.lintersAreOxlintOxfmtOnly')]
          export function getScriptLogger() {
            return { error: msg => s.errors.push(String(msg)) }
          }
        `,
      }
    }
    if (url === 'mock:oxlint-only-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.lintersAreOxlintOxfmtOnly')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:oxlint-only-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.lintersAreOxlintOxfmtOnly')].isMain
          }
        `,
      }
    }
    if (url === 'mock:oxlint-only-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.lintersAreOxlintOxfmtOnly')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { main, trackedFiles } =
  await import('../../../../.vowen/scripts/check/linters-are-oxlint-oxfmt-only.mts')

after(() => {
  hook.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete globals[MOCK_KEY]
})

beforeEach(() => {
  state.debugs = []
  state.errors = []
  state.gitStdout = ''
  rmSync(tempRepoRoot, { recursive: true, force: true })
  mkdirSync(tempRepoRoot, { recursive: true })
})

function writeRepoFile(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

describe('trackedFiles', () => {
  it('splits git ls-files stdout lines and returns [] for non-string stdout', () => {
    state.gitStdout = 'a.mts\r\nb.mts\n\n'
    assert.deepEqual(trackedFiles(), ['a.mts', 'b.mts'])

    state.gitStdout = undefined
    assert.deepEqual(trackedFiles(), [])
  })
})

describe('main', () => {
  it('passes and emits debugNs when only clean, vendored, fixture, or missing package.json files are tracked', t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    const prevExit = process.exitCode
    t.after(() => {
      process.exitCode = prevExit
    })

    writeRepoFile(
      tempRepoRoot,
      'package.json',
      JSON.stringify({ devDependencies: { oxlint: '^1.0.0' } }),
    )
    state.gitStdout = [
      'vendor/biome.json',
      'test/fixtures/eslint/package.json',
      'deleted/package.json',
      'package.json',
      'src/index.ts',
    ].join('\n')

    process.exitCode = undefined
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(state.errors, [])
    assert.equal(state.debugs.length, 1)
  })

  it('logs failures and sets exitCode = 1 for tracked foreign configs and blocked deps', t => {
    const prevExit = process.exitCode
    t.after(() => {
      process.exitCode = prevExit
    })

    writeRepoFile(
      tempRepoRoot,
      'packages/app/package.json',
      JSON.stringify({ devDependencies: { prettier: '^3.0.0' } }),
    )
    state.gitStdout = ['.eslintrc.json', 'packages/app/package.json'].join('\n')

    process.exitCode = undefined
    main()

    assert.equal(process.exitCode, 1)
    assert.equal(state.errors.length, 4)
    assert.match(state.errors[0]!, /2 foreign linter\/formatter surface/)
    assert.match(state.errors[1]!, /\.eslintrc\.json: foreign linter/)
    assert.match(state.errors[2]!, /packages\/app\/package\.json: `prettier`/)
  })
})
