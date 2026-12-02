import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { SpawnSyncReturns } from 'node:child_process'
import type {
  HeldActionPin,
  ResolveCommitDate,
} from '../../../../.vowen/scripts/lib/gh-aw-action-pin-soak.mts'
import type { CompileResult } from '../../../../.vowen/scripts/sync/gh-aw-action-pins.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'group' | 'groupEnd' | 'log' | 'success' | 'warn'
  message: string
}

interface MockState {
  deleted: Array<{ opts: unknown; target: string }>
  gitSync: (
    args: readonly string[],
    options?: unknown,
  ) => Partial<SpawnSyncReturns<string | Buffer>>
  logs: LogEntry[]
  runMainCalls: Array<{ fn: () => unknown; meta: unknown }>
  scriptArgs: string[]
  setRepoRoot: (repoRoot: string) => void
  soakGateCompile: (config: {
    beforeContents: ReadonlyMap<string, string>
    mdPath: string
    outputPaths: readonly string[]
    resolveCommitDate: ResolveCommitDate
  }) => HeldActionPin[]
  spawnSync: (
    command: string,
    args: readonly string[],
    options?: unknown,
  ) => Partial<SpawnSyncReturns<string | Buffer>>
}

const MOCK_KEY = Symbol.for('vowen.sync.gh-aw-action-pins.test.mocks')
const mockState: MockState = {
  deleted: [],
  gitSync: () => ({ status: 0, stdout: '' }),
  logs: [],
  runMainCalls: [],
  scriptArgs: [],
  setRepoRoot: () => {},
  soakGateCompile: () => [],
  spawnSync: () => ({ status: 0, stderr: '', stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'sync/gh-aw-action-pins.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const GIT_EXEC_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'git/exec.mts')).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const STRICT_FS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'fs/strict.mts'),
).href
const SOAK_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'lib/gh-aw-action-pin-soak.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?gh-aw-action-pins-mock=1'

const WRAPPERS = new Map<string, string>([
  [
    `${PATHS_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.sync.gh-aw-action-pins.test.mocks')]
export let REPO_ROOT = ''
state.setRepoRoot = (repoRoot) => {
  REPO_ROOT = repoRoot
}
`,
  ],
  [
    `${GIT_EXEC_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.sync.gh-aw-action-pins.test.mocks')]
export function gitSync(args, options) {
  return state.gitSync(args, options)
}
`,
  ],
  [
    `${CHILD_PROCESS_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.sync.gh-aw-action-pins.test.mocks')]
export function spawnSync(command, args, options) {
  return state.spawnSync(command, args, options)
}
`,
  ],
  [
    `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.sync.gh-aw-action-pins.test.mocks')]
export function getScriptArgs() {
  return state.scriptArgs
}
export function scriptStdio(stdio) {
  return stdio
}
export function getScriptLogger() {
  return {
    error: (message) => state.logs.push({ level: 'error', message }),
    fail: (message) => state.logs.push({ level: 'fail', message }),
    group: () => state.logs.push({ level: 'group', message: '' }),
    groupEnd: () => state.logs.push({ level: 'groupEnd', message: '' }),
    log: (message) => state.logs.push({ level: 'log', message }),
    success: (message) => state.logs.push({ level: 'success', message }),
    warn: (message) => state.logs.push({ level: 'warn', message }),
  }
}
`,
  ],
  [
    `${STRICT_FS_URL}${MOCK_QUERY}`,
    `
import { rmSync } from 'node:fs'
const state = globalThis[Symbol.for('vowen.sync.gh-aw-action-pins.test.mocks')]
export function strictDeleteSync(target, opts) {
  state.deleted.push({ opts, target })
  rmSync(target, { force: true })
}
`,
  ],
  [
    `${SOAK_URL}${MOCK_QUERY}`,
    `
export { actionsLockPathFor, lockYmlPathFor } from ${JSON.stringify(SOAK_URL)}
const state = globalThis[Symbol.for('vowen.sync.gh-aw-action-pins.test.mocks')]
export function soakGateCompile(config) {
  return state.soakGateCompile(config)
}
`,
  ],
  [
    `${IS_MAIN_URL}${MOCK_QUERY}`,
    `
export function isMainModule() {
  return true
}
`,
  ],
  [
    `${RUN_MAIN_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.sync.gh-aw-action-pins.test.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      const mockUrl = `${resolved.url}${MOCK_QUERY}`
      if (WRAPPERS.has(mockUrl)) {
        return { ...resolved, url: mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPERS.get(url)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  categorizeResults,
  compileOne,
  ghAwInstalled,
  listTrackedMarkdown,
  main,
  parseSyncArgs,
  resolveCommitDateViaGhApi,
  runCompileGate,
  sweepUndeclaredEmissions,
  workflowOutputPaths,
} = await import('../../../../.vowen/scripts/sync/gh-aw-action-pins.mts')

describe('sync gh-aw-action-pins', () => {
  const initialExitCode = process.exitCode
  let tmpRepo = ''

  beforeEach(() => {
    tmpRepo = mkdtempSync(path.join(os.tmpdir(), 'gh-aw-action-pins-test-'))
    mockState.deleted = []
    mockState.gitSync = () => ({ status: 0, stdout: '' })
    mockState.logs = []
    mockState.scriptArgs = []
    mockState.setRepoRoot(tmpRepo)
    mockState.soakGateCompile = () => []
    mockState.spawnSync = () => ({ status: 0, stderr: '', stdout: '' })
    process.exitCode = undefined
  })

  afterEach(() => {
    process.exitCode = initialExitCode
    rmSync(tmpRepo, { force: true, recursive: true })
  })

  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    const meta = entry.meta as { describe: string; help: string; json: string }
    assert.match(meta.describe, /gh-aw workflow/)
    assert.match(meta.help, /--quiet/)
    assert.equal(meta.json, 'result')

    mockState.gitSync = () => ({ status: 0, stdout: '' })
    entry.fn()
    assert.equal(
      mockState.logs.some(
        l => l.level === 'success' && l.message.includes('not applicable'),
      ),
      true,
    )
  })

  describe('listTrackedMarkdown', () => {
    it('returns empty array when git fails or returns non-string stdout', () => {
      mockState.gitSync = () => ({
        status: 1,
        stdout: '.github/workflows/a.md\n',
      })
      assert.deepEqual(listTrackedMarkdown(), [])

      mockState.gitSync = () => ({
        status: 0,
        stdout: Buffer.from('.github/workflows/a.md\n'),
      })
      assert.deepEqual(listTrackedMarkdown(), [])
    })

    it('filters to existing files starting with YAML frontmatter and sorts', () => {
      const wfDir = path.join(tmpRepo, '.github', 'workflows')
      mkdirSync(wfDir, { recursive: true })
      writeFileSync(path.join(wfDir, 'zeta.md'), '---\non: push\n---\n')
      writeFileSync(path.join(wfDir, 'alpha.md'), '---\non: issue\n---\n')
      writeFileSync(path.join(wfDir, 'README.md'), '# Not a workflow\n')

      mockState.gitSync = () => ({
        status: 0,
        stdout: [
          '',
          '  .github/workflows/zeta.md  ',
          '.github/workflows/README.md',
          '.github/workflows/missing.md',
          '.github/workflows/alpha.md',
          '',
        ].join('\n'),
      })

      assert.deepEqual(listTrackedMarkdown(), [
        path.join(wfDir, 'alpha.md'),
        path.join(wfDir, 'zeta.md'),
      ])
    })
  })

  describe('ghAwInstalled', () => {
    it('returns true only when gh aw version exits with status 0', () => {
      mockState.spawnSync = () => ({ status: 0 })
      assert.equal(ghAwInstalled(), true)

      mockState.spawnSync = () => ({ status: 1 })
      assert.equal(ghAwInstalled(), false)

      mockState.spawnSync = () => ({ status: null })
      assert.equal(ghAwInstalled(), false)
    })
  })

  describe('compileOne', () => {
    it('detects unchanged, bumped, and failed compiles including non-string outputs', () => {
      const mdPath = path.join(tmpRepo, '.github', 'workflows', 'ci.md')
      let lsCalls = 0
      mockState.gitSync = () => {
        lsCalls += 1
        if (lsCalls <= 2) {
          return { status: 0, stdout: 'before\n' }
        }
        return { status: 0, stdout: 'after\n' }
      }
      mockState.spawnSync = () => ({ status: 0, stderr: '' })

      const bumped = compileOne(mdPath)
      assert.deepEqual(bumped, {
        changed: true,
        mdPath,
        ok: true,
        stderr: '',
      })

      mockState.gitSync = () => ({
        status: 0,
        stdout: null as unknown as string,
      })
      mockState.spawnSync = () => ({
        status: 1,
        stderr: '  compile failed  \n',
      })
      const failed = compileOne(mdPath)
      assert.deepEqual(failed, {
        changed: false,
        mdPath,
        ok: false,
        stderr: 'compile failed',
      })

      mockState.spawnSync = () => ({
        status: null,
        stderr: Buffer.from('binary'),
      })
      const nonStringStderr = compileOne(mdPath)
      assert.deepEqual(nonStringStderr, {
        changed: false,
        mdPath,
        ok: false,
        stderr: '',
      })
    })
  })

  describe('workflowOutputPaths', () => {
    it('combines deterministic paths with tracked files and skips failed git calls', () => {
      const mdPath = path.join(tmpRepo, '.github', 'workflows', 'ci.md')
      mockState.gitSync = args => {
        const target = args[1] ?? ''
        if (target.endsWith('aw')) {
          return { status: 1, stdout: '' }
        }
        return {
          status: 0,
          stdout: [
            '',
            '.github/workflows/ci.lock.yml',
            '  .github/workflows/extra.yml  ',
          ].join('\n'),
        }
      }

      assert.deepEqual(workflowOutputPaths(mdPath), [
        path.join(tmpRepo, '.github', 'aw', 'actions-lock.json'),
        path.join(tmpRepo, '.github', 'workflows', 'ci.lock.yml'),
        path.join(tmpRepo, '.github', 'workflows', 'extra.yml'),
      ])
    })
  })

  describe('resolveCommitDateViaGhApi', () => {
    it('returns undefined for non-zero status, non-string, empty, or invalid dates', () => {
      mockState.spawnSync = () => ({
        status: 1,
        stdout: '2026-01-01T00:00:00Z',
      })
      assert.equal(resolveCommitDateViaGhApi('o/r', 'abc'), undefined)

      mockState.spawnSync = () => ({
        status: 0,
        stdout: null as unknown as string,
      })
      assert.equal(resolveCommitDateViaGhApi('o/r', 'abc'), undefined)

      mockState.spawnSync = () => ({ status: 0, stdout: '   \n' })
      assert.equal(resolveCommitDateViaGhApi('o/r', 'abc'), undefined)

      mockState.spawnSync = () => ({ status: 0, stdout: 'not-a-date\n' })
      assert.equal(resolveCommitDateViaGhApi('o/r', 'abc'), undefined)
    })

    it('parses valid ISO commit dates', () => {
      mockState.spawnSync = () => ({
        status: 0,
        stdout: '2026-05-01T12:34:56Z\n',
      })
      const parsed = resolveCommitDateViaGhApi('o/r', 'abc123')
      assert.equal(parsed?.toISOString(), '2026-05-01T12:34:56.000Z')
    })
  })

  describe('parseSyncArgs & categorizeResults', () => {
    it('parses --quiet and partitions compile results', () => {
      assert.deepEqual(parseSyncArgs([]), { quiet: false })
      assert.deepEqual(parseSyncArgs(['--other', '--quiet']), { quiet: true })

      const results: CompileResult[] = [
        { changed: true, mdPath: 'a.md', ok: true, stderr: '' },
        { changed: false, mdPath: 'b.md', ok: true, stderr: '' },
        { changed: false, mdPath: 'c.md', ok: false, stderr: 'err' },
      ]
      assert.deepEqual(categorizeResults(results), {
        bumped: [results[0]],
        failed: [results[2]],
        unchanged: [results[1]],
      })
    })
  })

  describe('runCompileGate', () => {
    it('snapshots existing files, skips soakGate on compile failure, and collects held pins', () => {
      const heldPin: HeldActionPin = {
        bump: {
          newSha: '1234567890abcdef',
          oldSha: 'fedcba0987654321',
          repo: 'actions/checkout',
          version: 'v4',
        },
        committedAt: new Date('2026-11-28T00:00:00Z'),
        remainingMs: 86_400_000,
      }
      const soakCalls: Array<ReadonlyMap<string, string>> = []
      const gate = runCompileGate({
        compile: mdPath => ({
          changed: mdPath.endsWith('ok.md'),
          mdPath,
          ok: mdPath.endsWith('ok.md'),
          stderr: mdPath.endsWith('fail.md') ? 'boom' : '',
        }),
        existsFile: file => file.endsWith('existing.yml'),
        mdFiles: ['/repo/ok.md', '/repo/fail.md'],
        outputPathsFor: () => ['/repo/existing.yml', '/repo/new.yml'],
        readFile: () => 'prior-content',
        resolveCommitDate: () => undefined,
        soakGate: opts => {
          soakCalls.push(opts.beforeContents)
          return [heldPin]
        },
      })

      assert.equal(gate.anyFailed, true)
      assert.deepEqual(gate.heldPins, [heldPin])
      assert.equal(gate.results.length, 2)
      assert.equal(soakCalls.length, 1)
      assert.deepEqual(
        [...soakCalls[0]!.entries()],
        [['/repo/existing.yml', 'prior-content']],
      )
    })
  })

  describe('sweepUndeclaredEmissions', () => {
    it('deletes undeclared gh-aw yaml emissions and ignores missing dirs, non-yaml, and unreadable files', () => {
      const wfDir = path.join(tmpRepo, '.github', 'workflows')
      const missingDir = path.join(tmpRepo, 'missing', '.github', 'workflows')
      mkdirSync(wfDir, { recursive: true })
      const mdPath = path.join(wfDir, 'ci.md')
      writeFileSync(mdPath, '---\non: push\n---\n')
      writeFileSync(
        path.join(wfDir, 'ci.lock.yml'),
        '# gh-aw-metadata: declared\n',
      )
      writeFileSync(
        path.join(wfDir, 'agentics-maintenance.yml'),
        '# This file was automatically generated\n# https://github.com/github/gh-aw\n',
      )
      // A directory named .yml triggers EISDIR in readFileSync -> catch/continue
      mkdirSync(path.join(wfDir, 'unreadable.yml'))

      const deleted = sweepUndeclaredEmissions([
        mdPath,
        path.join(missingDir, 'ghost.md'),
      ])

      assert.deepEqual(deleted, ['.github/workflows/agentics-maintenance.yml'])
      assert.equal(
        existsSync(path.join(wfDir, 'agentics-maintenance.yml')),
        false,
      )
      assert.equal(existsSync(path.join(wfDir, 'ci.lock.yml')), true)
      assert.equal(mockState.deleted.length, 1)
      assert.equal(
        mockState.logs.some(
          l =>
            l.level === 'warn' &&
            l.message.includes('deleted undeclared gh-aw emission'),
        ),
        true,
      )
    })
  })

  describe('main', () => {
    it('handles no tracked workflows in verbose and quiet modes', () => {
      mockState.gitSync = () => ({ status: 0, stdout: '' })
      main()
      assert.equal(process.exitCode, undefined)
      assert.equal(
        mockState.logs.some(
          l => l.level === 'success' && l.message.includes('not applicable'),
        ),
        true,
      )

      mockState.logs = []
      mockState.scriptArgs = ['--quiet']
      main()
      assert.equal(mockState.logs.length, 0)
    })

    it('fails with exitCode 1 when gh aw extension is not installed', () => {
      const wfDir = path.join(tmpRepo, '.github', 'workflows')
      mkdirSync(wfDir, { recursive: true })
      writeFileSync(path.join(wfDir, 'ci.md'), '---\n---\n')

      mockState.gitSync = () => ({
        status: 0,
        stdout: '.github/workflows/ci.md\n',
      })
      mockState.spawnSync = () => ({ status: 1 })

      main()
      assert.equal(process.exitCode, 1)
      assert.equal(
        mockState.logs.some(
          l => l.level === 'fail' && l.message.includes('not installed'),
        ),
        true,
      )
    })

    it('reports held soak pins with verifiable and unverifiable commit dates', () => {
      const wfDir = path.join(tmpRepo, '.github', 'workflows')
      const awDir = path.join(tmpRepo, '.github', 'aw')
      mkdirSync(wfDir, { recursive: true })
      mkdirSync(awDir, { recursive: true })
      writeFileSync(path.join(wfDir, 'ci.md'), '---\n---\n')
      writeFileSync(path.join(awDir, 'actions-lock.json'), '{"entries":{}}')

      mockState.gitSync = args => {
        if (args[1] === '*.github/workflows/*.md') {
          return { status: 0, stdout: '.github/workflows/ci.md\n' }
        }
        return { status: 0, stdout: '' }
      }
      mockState.spawnSync = () => ({ status: 0, stderr: '', stdout: '' })
      mockState.soakGateCompile = () => [
        {
          bump: {
            newSha: 'abcdef1234567890',
            oldSha: '0000',
            repo: 'third/unverified',
            version: 'v1',
          },
          committedAt: undefined,
          remainingMs: 3 * 86_400_000,
        },
        {
          bump: {
            newSha: 'fedcba0987654321',
            oldSha: '1111',
            repo: 'third/fresh',
            version: 'v2',
          },
          committedAt: new Date('2026-11-28T00:00:00Z'),
          remainingMs: 2 * 86_400_000,
        },
      ]

      main()
      assert.equal(process.exitCode, 1)
      const errors = mockState.logs
        .filter(l => l.level === 'error')
        .map(l => l.message)
      assert.equal(
        errors.some(m => m.includes('commit date unverifiable')),
        true,
      )
      assert.equal(
        errors.some(m => m.includes('2d left of')),
        true,
      )
    })

    it('reports failed compiles with and without stderr and sets exitCode 1', () => {
      const wfDir = path.join(tmpRepo, '.github', 'workflows')
      mkdirSync(wfDir, { recursive: true })
      writeFileSync(path.join(wfDir, 'a.md'), '---\n---\n')
      writeFileSync(path.join(wfDir, 'b.md'), '---\n---\n')

      mockState.gitSync = args => {
        if (args[1] === '*.github/workflows/*.md') {
          return {
            status: 0,
            stdout: '.github/workflows/a.md\n.github/workflows/b.md\n',
          }
        }
        return { status: 0, stdout: '' }
      }
      mockState.spawnSync = (_cmd, args) => {
        if (args[1] === 'version') {
          return { status: 0 }
        }
        if (args[2]?.endsWith('a.md')) {
          return { status: 1, stderr: 'bad syntax' }
        }
        return { status: 1, stderr: '' }
      }

      main()
      assert.equal(process.exitCode, 1)
      const errors = mockState.logs
        .filter(l => l.level === 'error')
        .map(l => l.message)
      assert.equal(
        errors.some(m => m.includes('Compiler output: bad syntax')),
        true,
      )
      assert.equal(mockState.logs.filter(l => l.level === 'fail').length, 2)
    })

    it('logs bumped summary, already-current summary, and respects --quiet', () => {
      const wfDir = path.join(tmpRepo, '.github', 'workflows')
      mkdirSync(wfDir, { recursive: true })
      writeFileSync(path.join(wfDir, 'a.md'), '---\n---\n')
      writeFileSync(path.join(wfDir, 'b.md'), '---\n---\n')

      let compileSnapshotStep = 0
      mockState.gitSync = args => {
        if (args[1] === '*.github/workflows/*.md') {
          return {
            status: 0,
            stdout: '.github/workflows/a.md\n.github/workflows/b.md\n',
          }
        }
        compileSnapshotStep += 1
        // First workflow (`a.md`): before calls 1..2 return 'before', after calls 3..4 return 'after'
        if (compileSnapshotStep >= 3 && compileSnapshotStep <= 4) {
          return { status: 0, stdout: 'changed' }
        }
        return { status: 0, stdout: 'same' }
      }
      mockState.spawnSync = () => ({ status: 0, stderr: '', stdout: '' })

      main()
      assert.equal(process.exitCode, undefined)
      assert.equal(
        mockState.logs.some(
          l =>
            l.level === 'log' &&
            l.message.includes('bumped: .github/workflows/a.md'),
        ),
        true,
      )
      assert.equal(
        mockState.logs.some(
          l =>
            l.level === 'success' &&
            l.message.includes('refreshed 1 workflow(s); 1 already current.'),
        ),
        true,
      )

      // All unchanged, verbose
      mockState.logs = []
      mockState.gitSync = args => {
        if (args[1] === '*.github/workflows/*.md') {
          return { status: 0, stdout: '.github/workflows/a.md\n' }
        }
        return { status: 0, stdout: 'same' }
      }
      main()
      assert.equal(
        mockState.logs.some(
          l =>
            l.level === 'success' &&
            l.message.includes('all 1 workflow(s) already current.'),
        ),
        true,
      )

      // All unchanged, --quiet suppresses success line
      mockState.logs = []
      mockState.scriptArgs = ['--quiet']
      main()
      assert.equal(mockState.logs.length, 0)
    })
  })
})
