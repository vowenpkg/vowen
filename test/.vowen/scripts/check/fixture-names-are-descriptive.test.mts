import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface FixtureNamesMockState {
  args: string[]
  debugs: Array<[string, string]>
  errors: string[]
  fails: string[]
  gitResult: { status: number | null; stdout: string | Buffer }
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
  warns: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.fixtureNamesAreDescriptive')
const state: FixtureNamesMockState = {
  args: [],
  debugs: [],
  errors: [],
  fails: [],
  gitResult: { status: 0, stdout: '' },
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
  warns: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/fixture-names-are-descriptive.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:fixture-names-git' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:fixture-names-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:fixture-names-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:fixture-names-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:fixture-names-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:fixture-names-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:fixture-names-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.fixtureNamesAreDescriptive')]
          export function gitSync() {
            return s.gitResult
          }
        `,
      }
    }
    if (url === 'mock:fixture-names-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.fixtureNamesAreDescriptive')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:fixture-names-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.fixtureNamesAreDescriptive')]
          export function getScriptArgs() {
            return s.args
          }
          export function getScriptLogger() {
            return {
              info: () => {},
              log: () => {},
              warn: msg => s.warns.push(msg),
              error: msg => s.errors.push(msg),
              fail: msg => s.fails.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:fixture-names-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.fixtureNamesAreDescriptive')]
          export function debugNs(ns, msg) {
            s.debugs.push([ns, msg])
          }
        `,
      }
    }
    if (url === 'mock:fixture-names-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.fixtureNamesAreDescriptive')].isMain
          }
        `,
      }
    }
    if (url === 'mock:fixture-names-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.fixtureNamesAreDescriptive')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { collectTestFiles, main, scanFilesForFixtureNames } =
  await import('../../../../.vowen/scripts/check/fixture-names-are-descriptive.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fixture-names-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

describe('fixture-names-are-descriptive', () => {
  const originalExitCode = process.exitCode
  const originalArgv = [...process.argv]

  afterEach(() => {
    state.args = []
    state.debugs = []
    state.errors = []
    state.fails = []
    state.gitResult = { status: 0, stdout: '' }
    state.warns = []
    process.exitCode = originalExitCode
    process.argv = [...originalArgv]
  })

  it('collects tracked test source files and excludes fixtures and non-code files', () => {
    state.gitResult = { status: 1, stdout: 'test/ignored.test.ts\0' }
    assert.deepEqual(collectTestFiles('/tmp/repo'), [])

    const entries = [
      'src/index.ts',
      'README.md',
      'fixtures/helper.ts',
      'test/fixtures/payload.ts',
      'src/app.test.mts',
      'test/unit/helper.ts',
      'pkg/tests/spec.tsx',
      'pkg/__tests__/entry.cjs',
      '',
    ].join('\0')

    state.gitResult = { status: 0, stdout: entries }
    assert.deepEqual(collectTestFiles('/tmp/repo'), [
      'src/app.test.mts',
      'test/unit/helper.ts',
      'pkg/tests/spec.tsx',
      'pkg/__tests__/entry.cjs',
    ])

    state.gitResult = {
      status: 0,
      stdout: Buffer.from('test/buffer-based.ts\0', 'utf8'),
    }
    assert.deepEqual(collectTestFiles('/tmp/repo'), ['test/buffer-based.ts'])
  })

  it('scans files for single-letter placeholders and stale allow markers', t => {
    const root = makeTempDir(t)
    const badFixtureName = ['.', ['x', 'js'].join('.')].join('/')
    const badSegment = ['x', 'js'].join('.')
    const staleMarker = ['fixture-name', 'allow'].join(': ')

    writeFile(
      path.join(root, 'test/clean.test.ts'),
      "const target = 'example.js'\n",
    )
    writeFile(
      path.join(root, 'test/stale.test.ts'),
      `const target = 'example.js' // ${staleMarker}\n`,
    )
    writeFile(
      path.join(root, 'test/bad.test.ts'),
      `const target = '${badFixtureName}'\n`,
    )

    const result = scanFilesForFixtureNames(root, [
      'test/missing.test.ts',
      'test/clean.test.ts',
      'test/stale.test.ts',
      'test/bad.test.ts',
    ])

    assert.deepEqual(result.report, [
      `  test/bad.test.ts:1 — "${badFixtureName}" names a fixture "${badSegment}"`,
    ])
    assert.deepEqual(result.staleMarkers, [
      '  test/stale.test.ts:1 — the line marker suppresses nothing',
    ])
  })

  it('runs main() across explicit paths, collected tree, --quiet, and failing runs', t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    const root = makeTempDir(t)
    state.setRepoRoot!(root)

    writeFile(
      path.join(root, 'test/clean.test.mts'),
      "const fixture = 'example.mts'\n",
    )
    state.gitResult = { status: 0, stdout: 'test/clean.test.mts\0' }
    process.argv = ['node', 'fixture-names-are-descriptive.mts']

    assert.equal(state.runMainCalls[0]!.fn(), 0)
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        '[fixture-names-are-descriptive] fixture names are descriptive.',
      ],
    ])

    state.debugs = []
    process.argv = ['node', 'fixture-names-are-descriptive.mts', '--quiet']
    assert.equal(main(), 0)
    assert.equal(state.debugs.length, 0)

    const badFixtureName = ['.', ['a', 'ts'].join('.')].join('/')
    const staleMarker = ['fixture-name', 'allow'].join(': ')
    writeFile(
      path.join(root, 'test/failing.test.mts'),
      [
        `const ok = 'sample.ts' // ${staleMarker}`,
        `const bad = '${badFixtureName}'`,
      ].join('\n'),
    )
    state.args = ['--quiet', 'test\\failing.test.mts']
    process.argv = [
      'node',
      'fixture-names-are-descriptive.mts',
      'test\\failing.test.mts',
    ]

    assert.equal(main(), 1)
    assert.equal(process.exitCode, 1)
    assert.equal(state.warns.length, 2)
    assert.equal(state.fails.length, 1)
    assert.match(state.errors[0]!, /test\/failing\.test\.mts:2/)
    assert.match(state.errors[1]!, /For each:/)
    assert.ok(state.errors[2]!.includes(staleMarker))
  })
})
