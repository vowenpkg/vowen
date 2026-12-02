import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GitResult {
  status: number | null
  stdout: string | Buffer | null | undefined
}

interface MarkdownFilenamesMockState {
  debugs: Array<[string, string]>
  fails: string[]
  gitCalls: Array<{ args: readonly string[]; options: Record<string, unknown> }>
  gitResult: GitResult
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<void>; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.markdownFilenamesCanonical')
const state: MarkdownFilenamesMockState = {
  debugs: [],
  fails: [],
  gitCalls: [],
  gitResult: { status: 0, stdout: '' },
  isMain: true,
  logs: [],
  repoRoot: '/tmp/vowen-md-filenames-repo',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(
    SCRIPTS_DIR,
    'check/markdown-filenames-are-canonical-at-commit.mts',
  ),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:md-filenames-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:md-filenames-debug' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:md-filenames-git' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:md-filenames-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:md-filenames-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:md-filenames-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:md-filenames-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.markdownFilenamesCanonical')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(msg),
              log: msg => s.logs.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:md-filenames-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.markdownFilenamesCanonical')]
          export function debugNs(ns, msg) {
            s.debugs.push([ns, msg])
          }
        `,
      }
    }
    if (url === 'mock:md-filenames-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.markdownFilenamesCanonical')]
          export function gitSync(args, options = {}) {
            s.gitCalls.push({ args, options })
            return s.gitResult
          }
        `,
      }
    }
    if (url === 'mock:md-filenames-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.markdownFilenamesCanonical')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:md-filenames-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.markdownFilenamesCanonical')].isMain
          }
        `,
      }
    }
    if (url === 'mock:md-filenames-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.markdownFilenamesCanonical')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { findViolations, main, trackedMarkdownFiles } =
  await import('../../../../.vowen/scripts/check/markdown-filenames-are-canonical-at-commit.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('markdown-filenames-are-canonical-at-commit', () => {
  const originalExitCode = process.exitCode

  afterEach(() => {
    state.debugs = []
    state.fails = []
    state.gitCalls = []
    state.gitResult = { status: 0, stdout: '' }
    state.logs = []
    process.exitCode = originalExitCode
  })

  it('finds violations with and without suggestions while allowing canonical paths', t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-md-canonical-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))

    const violations = findViolations(
      [
        'README.md',
        'docs/good-guide.md',
        'docs/BadName.md',
        'docs/perf/performance.md',
      ],
      root,
    )

    assert.equal(violations.length, 2)
    assert.equal(violations[0]!.file, 'docs/BadName.md')
    assert.equal(violations[0]!.suggestion, 'badname.md')
    assert.equal(violations[1]!.file, 'docs/perf/performance.md')
    assert.equal(violations[1]!.suggestion, undefined)
  })

  it('reads tracked markdown files from git ls-files and handles failures and blank lines', () => {
    state.gitResult = { status: 1, stdout: 'README.md\n' }
    assert.deepEqual(trackedMarkdownFiles('/tmp/repo'), [])

    state.gitResult = { status: 0, stdout: null }
    assert.deepEqual(trackedMarkdownFiles('/tmp/repo'), [])

    state.gitResult = {
      status: 0,
      stdout: ' README.md \r\n\n  docs/guide.md  \n',
    }
    assert.deepEqual(trackedMarkdownFiles('/tmp/repo'), [
      'README.md',
      'docs/guide.md',
    ])
    assert.deepEqual(state.gitCalls[2], {
      args: ['ls-files', '*.md', '*.markdown', '*.MD'],
      options: { cwd: '/tmp/repo' },
    })
  })

  it('handles clean and violating runs in main() and wires runMain', async t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-md-main-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    state.setRepoRoot!(root)

    // Clean run via runMain callback
    state.gitResult = { status: 0, stdout: 'README.md\ndocs/clean-doc.md\n' }
    await state.runMainCalls[0]!.fn()
    assert.deepEqual(state.debugs, [
      ['vowen:check', 'All markdown filenames are canonical'],
    ])
    assert.equal(state.fails.length, 0)

    // Violating run with both suggested and suggestion-less violations
    state.gitResult = {
      status: 0,
      stdout: 'docs/BadName.md\ndocs/perf/performance.md\n',
    }
    await main()
    assert.equal(process.exitCode, 1)
    assert.deepEqual(state.fails, ['Non-canonical markdown filename(s)'])
    assert.equal(state.logs[0], '')
    assert.equal(state.logs[1], '  docs/BadName.md')
    assert.ok(state.logs[3]!.startsWith('    Fix: rename to '))
    assert.equal(state.logs[4], '  docs/perf/performance.md')
    assert.equal(state.logs.length, 6)
  })
})
