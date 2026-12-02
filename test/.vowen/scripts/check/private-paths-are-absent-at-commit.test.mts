import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  debugCalls: Array<{ message: unknown; ns: string }>
  gitSyncResult: { status: number | null; stdout: Buffer | string }
  isMain: boolean
  logs: {
    error: string[]
    fail: string[]
  }
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
}

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-private-paths-test-'),
)

const MOCK_KEY = Symbol.for('vowen.test.privatePathsAreAbsentAtCommit')

const state: MockState = {
  debugCalls: [],
  gitSyncResult: { status: 0, stdout: '' },
  isMain: true,
  logs: { error: [], fail: [] },
  repoRoot: tempRepoRoot,
  runMainCalls: [],
}

const globals = globalThis as Record<PropertyKey, unknown>
globals[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/private-paths-are-absent-at-commit.mts'),
).href
const LOGGER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const GIT_EXEC_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'git/exec.mts')).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?private-paths-mock=1'

const MOCKED_URLS = new Set([
  LOGGER_URL,
  DEBUG_URL,
  GIT_EXEC_URL,
  PATHS_URL,
  IS_MAIN_URL,
  RUN_MAIN_URL,
])

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (MOCKED_URLS.has(resolved.url)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${LOGGER_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.privatePathsAreAbsentAtCommit')]
          const logger = {
            fail: msg => s.logs.fail.push(String(msg)),
            error: msg => s.logs.error.push(String(msg)),
            info: () => {},
            log: () => {},
            warn: () => {},
          }
          export function getScriptLogger() { return logger }
        `,
      }
    }
    if (url === `${DEBUG_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.privatePathsAreAbsentAtCommit')]
          export function debugNs(ns, message) {
            s.debugCalls.push({ ns, message })
          }
        `,
      }
    }
    if (url === `${GIT_EXEC_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.privatePathsAreAbsentAtCommit')]
          export function gitSync() { return s.gitSyncResult }
        `,
      }
    }
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.privatePathsAreAbsentAtCommit')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.privatePathsAreAbsentAtCommit')]
          export function isMainModule() { return s.isMain }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.privatePathsAreAbsentAtCommit')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { listTrackedSourceFiles, main, matchPrivatePath, scanRepo, scanText } =
  await import('../../../../.vowen/scripts/check/private-paths-are-absent-at-commit.mts')

const ORIGINAL_ARGV = [...process.argv]
const ORIGINAL_EXIT_CODE = process.exitCode

function resetTempRepo(): void {
  rmSync(tempRepoRoot, { force: true, recursive: true })
  mkdirSync(tempRepoRoot, { recursive: true })
}

function writeRepoFile(relPath: string, content: string): string {
  const abs = path.join(tempRepoRoot, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

after(() => {
  process.argv = ORIGINAL_ARGV
  process.exitCode = ORIGINAL_EXIT_CODE
  delete globals[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRepoRoot, { force: true, recursive: true })
})

describe('private-paths-are-absent-at-commit', () => {
  beforeEach(() => {
    resetTempRepo()
    state.debugCalls = []
    state.gitSyncResult = { status: 0, stdout: '' }
    state.logs = { error: [], fail: [] }
    process.argv = ['node', 'private-paths-are-absent-at-commit.mts']
    process.exitCode = undefined
  })

  afterEach(() => {
    process.argv = ORIGINAL_ARGV
    process.exitCode = ORIGINAL_EXIT_CODE
  })

  it('re-exports matchPrivatePath for direct comment body matching', () => {
    assert.deepEqual(
      { ...matchPrivatePath('see .claude/plans/foo.md') },
      {
        kind: 'claude-plans-reports',
        match: '.claude/plans/foo.md',
      },
    )
    assert.equal(matchPrivatePath('plain comment text'), undefined)
  })

  it('scanText inspects JS/TS comments only, ignoring strings and honoring waivers/placeholders', () => {
    const code = [
      'const str = "/Users/alice/projects/repo"',
      '// See /Users/alice/projects/repo',
      '/*',
      ' * Check .claude/reports/audit.md',
      ' * Waived // oxlint-disable-line vowen/no-private-path-in-source -- doc',
      ' */',
      '// Cross ../socket-other/lib',
      '// Other socket-other/.claude/rules/foo.md',
      '// Waived /Users/alice/a // oxlint-disable-line vowen/personal-path-placeholders',
      '// Waived ../socket-other/x // oxlint-disable-line vowen/no-cross-repo-path',
      '// Placeholder /Users/<user>/repo',
      '// Placeholder /Users/runner/work/repo',
      '// Placeholder socket-foo/.claude/x',
      '// Placeholder ../socket-foo/bar',
      '// Placeholder /Users/.../bar and /Users/me/bar and /Users/x/bar',
    ].join('\n')

    const hits = scanText('src/app.mts', code)
    assert.deepEqual(
      hits.map(h => ({
        file: h.file,
        kind: h.kind,
        line: h.line,
        match: h.match,
      })),
      [
        {
          file: 'src/app.mts',
          kind: 'home-abs-path',
          line: 2,
          match: '/Users/alice/projects/repo',
        },
        {
          file: 'src/app.mts',
          kind: 'claude-plans-reports',
          line: 4,
          match: '.claude/reports/audit.md',
        },
        {
          file: 'src/app.mts',
          kind: 'sibling-repo-rel',
          line: 7,
          match: '../socket-other/lib',
        },
        {
          file: 'src/app.mts',
          kind: 'cross-repo-claude',
          line: 8,
          match: 'socket-other/.claude/rules/foo.md',
        },
      ],
    )
  })

  it('scanText scans non-JS lexical comments and skips clean or waived lines', () => {
    const rust = [
      'let s = "/Users/alice/dev";',
      '// clean comment',
      '/* /Users/bob/src/lib.rs */',
      '/* /Users/bob/src/ok.rs */ // oxlint-disable-line vowen/no-private-path-in-source',
      '/*',
      '  .claude/plans/secret.md',
      '*/',
      '# ../socket-core/Cargo.toml',
      '-- /Users/<user>/sql',
    ].join('\n')

    const hits = scanText('crates/core/src/lib.rs', rust)
    assert.deepEqual(
      hits.map(h => ({
        file: h.file,
        kind: h.kind,
        line: h.line,
        match: h.match,
      })),
      [
        {
          file: 'crates/core/src/lib.rs',
          kind: 'home-abs-path',
          line: 3,
          match: '/Users/bob/src/lib.rs',
        },
        {
          file: 'crates/core/src/lib.rs',
          kind: 'claude-plans-reports',
          line: 6,
          match: '.claude/plans/secret.md',
        },
        {
          file: 'crates/core/src/lib.rs',
          kind: 'sibling-repo-rel',
          line: 8,
          match: '../socket-core/Cargo.toml',
        },
      ],
    )
  })

  it('listTrackedSourceFiles filters git ls-files output and handles non-zero exit and Buffer stdout', () => {
    state.gitSyncResult = { status: 1, stdout: 'src/a.ts\n' }
    assert.deepEqual(listTrackedSourceFiles(tempRepoRoot), [])

    state.gitSyncResult = {
      status: 0,
      stdout: Buffer.from(
        [
          'src/a.ts',
          '  crates/b/main.rs ',
          '.claude/hooks/test.ts',
          'README.md',
          'package.json',
          '',
        ].join('\r\n'),
      ),
    }
    assert.deepEqual(listTrackedSourceFiles(tempRepoRoot), [
      'src/a.ts',
      'crates/b/main.rs',
    ])
  })

  it('scanRepo skips self-exempt, missing, and unreadable files, and collects real hits', () => {
    writeRepoFile(
      '.vowen/scripts/check/private-paths-are-absent-at-commit.mts',
      '// /Users/alice/should-be-exempt',
    )
    writeRepoFile('src/clean.ts', 'export const ok = 1\n')
    writeRepoFile('src/leak.ts', '// /Users/alice/secret\n')
    // A directory at a tracked source path makes existsSync true and readFileSync throw EISDIR.
    mkdirSync(path.join(tempRepoRoot, 'src/dir-entry.ts'), { recursive: true })

    state.gitSyncResult = {
      status: 0,
      stdout: [
        '.vowen/scripts/check/private-paths-are-absent-at-commit.mts',
        'src/missing.ts',
        'src/dir-entry.ts',
        'src/clean.ts',
        'src/leak.ts',
      ].join('\n'),
    }

    const hits = scanRepo(tempRepoRoot)
    assert.deepEqual(
      hits.map(h => ({
        file: h.file,
        kind: h.kind,
        line: h.line,
        match: h.match,
      })),
      [
        {
          file: 'src/leak.ts',
          kind: 'home-abs-path',
          line: 1,
          match: '/Users/alice/secret',
        },
      ],
    )
  })

  it('main handles clean repos, --quiet, and sets exitCode=1 on violations', () => {
    writeRepoFile('src/clean.ts', '// fine\n')
    state.gitSyncResult = { status: 0, stdout: 'src/clean.ts\n' }

    main()
    assert.equal(process.exitCode, undefined)
    assert.equal(state.debugCalls.length, 1)

    state.debugCalls = []
    process.argv = ['node', 'private-paths-are-absent-at-commit.mts', '--quiet']
    main()
    assert.equal(process.exitCode, undefined)
    assert.equal(state.debugCalls.length, 0)

    writeRepoFile('src/bad.py', '# .claude/plans/plan.md\n')
    state.gitSyncResult = { status: 0, stdout: 'src/bad.py\n' }
    process.argv = ['node', 'private-paths-are-absent-at-commit.mts']
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.logs.fail.length, 2)
    assert.equal(state.logs.error.length, 2)
    assert.match(state.logs.fail[1] ?? '', /src\/bad\.py:1/)

    assert.equal(state.runMainCalls.length, 1)
    process.exitCode = undefined
    state.gitSyncResult = { status: 0, stdout: '' }
    state.runMainCalls[0]?.fn()
    assert.equal(process.exitCode, undefined)
  })
})
