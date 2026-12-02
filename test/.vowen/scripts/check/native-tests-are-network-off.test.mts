import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface NativeTestsMockState {
  debugs: Array<[string, string]>
  errors: string[]
  fails: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
  warns: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.nativeTestsAreNetworkOff')
const state: NativeTestsMockState = {
  debugs: [],
  errors: [],
  fails: [],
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
  path.join(SCRIPTS_DIR, 'check/native-tests-are-network-off.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:native-tests-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:native-tests-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:native-tests-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:native-tests-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:native-tests-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:native-tests-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.nativeTestsAreNetworkOff')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:native-tests-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.nativeTestsAreNetworkOff')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(msg),
              fail: msg => s.fails.push(msg),
              warn: msg => s.warns.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:native-tests-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.nativeTestsAreNetworkOff')]
          export function debugNs(ns, msg) {
            s.debugs.push([ns, msg])
          }
        `,
      }
    }
    if (url === 'mock:native-tests-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.nativeTestsAreNetworkOff')].isMain
          }
        `,
      }
    }
    if (url === 'mock:native-tests-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.nativeTestsAreNetworkOff')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { findNativeTestGaps, lineRunsNativeTests, main } =
  await import('../../../../.vowen/scripts/check/native-tests-are-network-off.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-native-tests-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeWorkflow(repoRoot: string, name: string, content: string): void {
  const workflowsDir = path.join(repoRoot, '.github', 'workflows')
  mkdirSync(workflowsDir, { recursive: true })
  writeFileSync(path.join(workflowsDir, name), content, 'utf8')
}

afterEach(() => {
  state.debugs = []
  state.errors = []
  state.fails = []
  state.warns = []
  process.exitCode = undefined
})

describe('native-tests-are-network-off', () => {
  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')
    assert.match(state.runMainCalls[0]?.meta.help ?? '', /--quiet/)
  })

  it('lineRunsNativeTests detects native test commands while skipping comments and --no-run', () => {
    assert.equal(lineRunsNativeTests('  # run: cargo test'), false)
    assert.equal(lineRunsNativeTests('  run: cargo test --no-run'), false)
    assert.equal(lineRunsNativeTests('  run: echo hello'), false)
    assert.equal(lineRunsNativeTests('  run: cargo test --workspace'), true)
    assert.equal(lineRunsNativeTests('  run: cargo nextest run'), true)
    assert.equal(lineRunsNativeTests('  run: go test ./...'), true)
    assert.equal(lineRunsNativeTests('  run: ctest --output-on-failure'), true)
  })

  it('findNativeTestGaps returns [] when workflows dir is missing', t => {
    const repo = makeTempDir(t)
    assert.deepEqual(
      findNativeTestGaps(path.join(repo, '.github', 'workflows')),
      [],
    )
  })

  it('findNativeTestGaps ignores non-yaml files/dirs and run-offline workflows, and sorts gaps', t => {
    const repo = makeTempDir(t)
    const workflowsDir = path.join(repo, '.github', 'workflows')
    mkdirSync(path.join(workflowsDir, 'nested'), { recursive: true })
    writeWorkflow(repo, 'notes.txt', 'cargo test')
    writeWorkflow(
      repo,
      'gated.yml',
      'steps:\n  - uses: ./.github/actions/vowen/run-offline\n    with:\n      run: cargo test\n',
    )
    writeWorkflow(repo, 'lint.yaml', 'steps:\n  - run: pnpm lint\n')
    writeWorkflow(repo, 'z-rust.yml', 'steps:\n  - run: cargo test --all\n')
    writeWorkflow(repo, 'a-go.yaml', 'steps:\n  - run: go test ./...\n')

    assert.deepEqual(findNativeTestGaps(workflowsDir), [
      { file: 'a-go.yaml', sample: '- run: go test ./...' },
      { file: 'z-rust.yml', sample: '- run: cargo test --all' },
    ])
  })

  it('main logs debug on clean repo unless --quiet is passed', t => {
    const repo = makeTempDir(t)
    writeWorkflow(
      repo,
      'ci.yml',
      'steps:\n  - uses: ./.github/actions/vowen/run-offline\n    with:\n      run: cargo test\n',
    )
    state.setRepoRoot!(repo)

    const origArgv = process.argv
    t.after(() => {
      process.argv = origArgv
    })

    process.argv = ['node', 'native-tests-are-network-off.mts']
    state.runMainCalls[0]!.fn()
    assert.equal(state.debugs.length, 1)
    assert.equal(state.debugs[0]?.[0], 'vowen:check')

    state.debugs = []
    process.argv = ['node', 'native-tests-are-network-off.mts', '--quiet']
    main()
    assert.equal(state.debugs.length, 0)
  })

  it('main warns and prints guidance when ungated native test workflows exist', t => {
    const repo = makeTempDir(t)
    writeWorkflow(repo, 'ci.yml', 'steps:\n  - run: ctest --verbose\n')
    state.setRepoRoot!(repo)

    main()
    assert.equal(state.warns.length, 1)
    assert.match(state.warns[0]!, /1 native test workflow\(s\)/)
    assert.equal(state.errors.length, 5)
    assert.match(state.errors[0]!, /ci\.yml — - run: ctest --verbose/)
    assert.equal(process.exitCode, undefined)

    main({ enforcing: true })
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /1 native test workflow\(s\)/)
    assert.equal(process.exitCode, 1)
  })
})
