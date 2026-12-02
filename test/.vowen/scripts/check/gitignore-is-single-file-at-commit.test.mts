import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GitignoreMockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  fails: string[]
  gitSyncCalls: Array<{ args: readonly string[]; options: unknown }>
  gitSyncResult: { status: number | null; stdout?: string | undefined }
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.gitignoreIsSingleFileAtCommit')
const mockState: GitignoreMockState = {
  debugCalls: [],
  fails: [],
  gitSyncCalls: [],
  gitSyncResult: { status: 0, stdout: '.gitignore\n' },
  isMain: true,
  logs: [],
  repoRoot: '/tmp/mock-gitignore-repo',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/gitignore-is-single-file-at-commit.mts',
  ),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:gitignore-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:gitignore-debug' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:gitignore-git-exec' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:gitignore-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:gitignore-run-main' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:gitignore-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:gitignore-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.gitignoreIsSingleFileAtCommit')]
          export function getScriptLogger() {
            return {
              error: msg => s.fails.push(String(msg)),
              fail: msg => s.fails.push(String(msg)),
              info: msg => s.logs.push(String(msg)),
              log: msg => s.logs.push(String(msg)),
              warn: msg => s.fails.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:gitignore-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.gitignoreIsSingleFileAtCommit')]
          export function debugNs(ns, ...args) {
            s.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:gitignore-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.gitignoreIsSingleFileAtCommit')]
          export function gitSync(args, options) {
            s.gitSyncCalls.push({ args, options })
            return s.gitSyncResult
          }
        `,
      }
    }
    if (url === 'mock:gitignore-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.gitignoreIsSingleFileAtCommit')].isMain
          }
        `,
      }
    }
    if (url === 'mock:gitignore-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.gitignoreIsSingleFileAtCommit')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:gitignore-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const REPO_ROOT = globalThis[Symbol.for('vowen.test.gitignoreIsSingleFileAtCommit')].repoRoot
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { findNestedGitignores, trackedGitignoreFiles } =
  await import('../../../../.vowen/scripts/check/gitignore-is-single-file-at-commit.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

beforeEach(() => {
  mockState.debugCalls.length = 0
  mockState.fails.length = 0
  mockState.gitSyncCalls.length = 0
  mockState.logs.length = 0
  mockState.gitSyncResult = { status: 0, stdout: '.gitignore\n' }
})

describe('gitignore-is-single-file-at-commit', () => {
  it('registers SCRIPT_META with runMain when imported as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    assert.match(mockState.runMainCalls[0]?.meta.describe ?? '', /gitignore/i)
  })

  it('findNestedGitignores flags nested files while allowing canonical roots and fuzz exemptions', () => {
    assert.deepEqual(findNestedGitignores([]), [])
    assert.deepEqual(
      findNestedGitignores([
        '.gitignore',
        'template/base/universal/.gitignore',
        'fuzz/.gitignore',
        'crates/parser/fuzz/.gitignore',
        'README.md',
        'packages/a/.gitignore',
        'src/sub/.gitignore',
      ]),
      ['packages/a/.gitignore', 'src/sub/.gitignore'],
    )
  })

  it('trackedGitignoreFiles parses git ls-files output and handles failures or empty stdout', () => {
    mockState.gitSyncResult = {
      status: 0,
      stdout: ' .gitignore \r\n\n  packages/foo/.gitignore  \n',
    }
    assert.deepEqual(trackedGitignoreFiles('/tmp/some-repo'), [
      '.gitignore',
      'packages/foo/.gitignore',
    ])
    assert.deepEqual(mockState.gitSyncCalls[0], {
      args: ['ls-files', '*.gitignore', '.gitignore'],
      options: { cwd: '/tmp/some-repo' },
    })

    mockState.gitSyncResult = { status: 0, stdout: undefined }
    assert.deepEqual(trackedGitignoreFiles('/tmp/some-repo'), [])

    mockState.gitSyncResult = { status: 1, stdout: 'packages/foo/.gitignore\n' }
    assert.deepEqual(trackedGitignoreFiles('/tmp/some-repo'), [])
  })

  it('main logs debug message and leaves exitCode untouched when no nested .gitignore exists', t => {
    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
    })

    mockState.gitSyncResult = {
      status: 0,
      stdout: '.gitignore\ntemplate/base/universal/.gitignore\n',
    }
    process.exitCode = undefined

    mockState.runMainCalls[0]!.fn()

    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.fails, [])
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.ns, 'vowen:check')
  })

  it('main fails and sets exitCode = 1 when nested .gitignore files exist', t => {
    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
    })

    mockState.gitSyncResult = {
      status: 0,
      stdout: '.gitignore\npackages/app/.gitignore\napps/web/.gitignore\n',
    }
    process.exitCode = undefined

    mockState.runMainCalls[0]!.fn()

    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /Nested \.gitignore file\(s\)/)
    assert.ok(mockState.logs.includes('  packages/app/.gitignore'))
    assert.ok(mockState.logs.includes('  apps/web/.gitignore'))
    assert.ok(mockState.logs.some(line => line.includes('single-gitignore.md')))
  })
})
