import assert from 'node:assert/strict'
import { spawnSync as realSpawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, beforeEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockGitResult {
  status: number | null
  stderr?: string | undefined
  stdout?: string | null | undefined
}

interface MockState {
  errors: string[]
  fails: string[]
  gitSyncImpl: (args: readonly string[], options?: unknown) => MockGitResult
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.workflowActionsAreLocked')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/workflow-actions-are-locked.mts'),
).href
const TARGET_PATH = fileURLToPath(TARGET_URL)

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-actions-locked-'))
const mockState: MockState = {
  errors: [],
  fails: [],
  gitSyncImpl: () => ({ status: 0, stdout: '' }),
  logs: [],
  repoRoot: tmpRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:wal-git' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:wal-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:wal-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:wal-run-main' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:wal-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:wal-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowActionsAreLocked')]
          export function gitSync(args, options) {
            return state.gitSyncImpl(args, options)
          }
        `,
      }
    }
    if (url === 'mock:wal-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowActionsAreLocked')]
          export function getScriptLogger() {
            return {
              error: message => state.errors.push(String(message)),
              fail: message => state.fails.push(String(message)),
              log: message => state.logs.push(String(message)),
            }
          }
        `,
      }
    }
    if (url === 'mock:wal-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:wal-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowActionsAreLocked')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:wal-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowActionsAreLocked')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  ACTIONS_LOCK_PATH,
  checkWorkflowActionsLockCoverage,
  main,
  trackedWorkflowFiles,
} =
  await import('../../../../.vowen/scripts/check/workflow-actions-are-locked.mts')

const SHA1 = 'a'.repeat(40)
const originalExitCode = process.exitCode

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

beforeEach(() => {
  mockState.errors = []
  mockState.fails = []
  mockState.logs = []
  mockState.gitSyncImpl = () => ({ status: 0, stdout: '' })
  process.exitCode = undefined
  rmSync(path.join(tmpRoot, '.github'), { recursive: true, force: true })
})

afterEach(() => {
  process.exitCode = originalExitCode
})

function writeWorkflow(relPath: string, content: string): void {
  const fullPath = path.join(tmpRoot, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
}

function writeLock(content: string): void {
  const lockPath = path.join(tmpRoot, ACTIONS_LOCK_PATH)
  mkdirSync(path.dirname(lockPath), { recursive: true })
  writeFileSync(lockPath, content, 'utf8')
}

describe('workflow-actions-are-locked', () => {
  it('trackedWorkflowFiles parses sorted .yml/.yaml paths and throws on git failure', () => {
    mockState.gitSyncImpl = () => ({
      status: 0,
      stdout:
        '.github/workflows/z.yaml\0.github/workflows/actions.lock\0.github/workflows/a.yml\0',
    })
    assert.deepEqual(trackedWorkflowFiles(tmpRoot), [
      '.github/workflows/a.yml',
      '.github/workflows/z.yaml',
    ])

    mockState.gitSyncImpl = () => ({ status: 0, stdout: null })
    assert.deepEqual(trackedWorkflowFiles(tmpRoot), [])

    mockState.gitSyncImpl = () => ({ status: 1, stdout: '' })
    assert.throws(
      () => trackedWorkflowFiles(tmpRoot),
      /could not read tracked workflow paths/,
    )
  })

  it('checkWorkflowActionsLockCoverage handles missing lock, invalid lock, missing workflows, and stale lock entries', () => {
    // 1. No workflows, no lock
    mockState.gitSyncImpl = () => ({ status: 0, stdout: '' })
    assert.deepEqual(
      checkWorkflowActionsLockCoverage({ repositoryRoot: tmpRoot }),
      {
        coveredWorkflows: new Set(),
        findings: [],
        lockPresent: false,
      },
    )

    // 2. Tracked workflows exist, no lock (using default trackedWorkflowFiles)
    mockState.gitSyncImpl = () => ({
      status: 0,
      stdout: '.github/workflows/ci.yml\0',
    })
    const missingLock = checkWorkflowActionsLockCoverage({
      repositoryRoot: tmpRoot,
    })
    assert.equal(missingLock.lockPresent, false)
    assert.match(missingLock.findings[0] ?? '', /required for every workflow/)

    // 3. Invalid lockfile YAML/schema
    writeLock('version: v0.0.1\nworkflows: {}\n')
    const invalidLock = checkWorkflowActionsLockCoverage({
      repositoryRoot: tmpRoot,
    })
    assert.equal(invalidLock.lockPresent, true)
    assert.match(invalidLock.findings[0] ?? '', /invalid lock/)

    // 4. Missing workflow from lock + untracked workflow in lock
    writeWorkflow(
      '.github/workflows/ci.yml',
      'on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n',
    )
    writeLock(
      "version: 'v0.0.3'\nworkflows:\n  '.github/workflows/ci.yml': []\n  '.github/workflows/ghost.yml': []\n",
    )
    const diffResult = checkWorkflowActionsLockCoverage({
      repositoryRoot: tmpRoot,
      dependencies: {
        listWorkflowFiles: () => [
          '.github/workflows/ci.yml',
          '.github/workflows/unlisted.yml',
        ],
      },
    })
    assert.deepEqual(diffResult.findings, [
      '.github/workflows/ghost.yml: actions.lock names a workflow that is not tracked',
      '.github/workflows/unlisted.yml: missing from actions.lock; run gh actions-lock',
    ])
    assert.deepEqual(
      [...diffResult.coveredWorkflows],
      ['.github/workflows/ci.yml'],
    )
  })

  it('checkWorkflowActionsLockCoverage reports discovery errors, source coverage problems, and projection problems', () => {
    writeWorkflow(
      '.github/workflows/ci.yml',
      [
        'on: push',
        'jobs:',
        '  test:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - uses: actions/checkout@v4',
        '      - uses: docker://alpine:3.19',
      ].join('\n'),
    )
    writeLock(
      [
        "version: 'v0.0.3'",
        'workflows:',
        "  '.github/workflows/ci.yml': []",
      ].join('\n'),
    )

    // 1. discoverSources throws
    const discoveryErr = checkWorkflowActionsLockCoverage({
      repositoryRoot: tmpRoot,
      dependencies: {
        discoverSources: () => {
          throw new Error('boom')
        },
        listWorkflowFiles: () => ['.github/workflows/ci.yml'],
      },
    })
    assert.deepEqual(discoveryErr.findings, [
      '.github/workflows/ci.yml: could not read action sources: Error: boom',
    ])

    // 2. Real discoverSources: missing lock coverage (missing array) + docker projection error
    const realErr = checkWorkflowActionsLockCoverage({
      repositoryRoot: tmpRoot,
      dependencies: {
        listWorkflowFiles: () => ['.github/workflows/ci.yml'],
      },
    })
    assert.deepEqual(realErr.findings, [
      '.github/workflows/ci.yml: actions.lock does not cover actions/checkout@v4',
      '.github/workflows/ci.yml: reference cannot be projected: docker://alpine:3.19',
      '.github/workflows/ci.yml: workflow lock does not cover actions/checkout@v4',
    ])

    // 3. Expression error (result.error set in checkActionsLockCoverage) + non-onboarded source context skipped
    writeWorkflow(
      '.github/workflows/expr.yml',
      [
        'on: push',
        'jobs:',
        '  test:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - uses: ${{ inputs.action }}',
      ].join('\n'),
    )
    writeLock(
      [
        "version: 'v0.0.3'",
        'workflows:',
        "  '.github/workflows/expr.yml': []",
      ].join('\n'),
    )
    const exprResult = checkWorkflowActionsLockCoverage({
      repositoryRoot: tmpRoot,
      dependencies: {
        listWorkflowFiles: () => ['.github/workflows/expr.yml'],
      },
    })
    assert.deepEqual(exprResult.findings, [
      '.github/workflows/expr.yml: dynamic references cannot be covered by actions.lock',
      '.github/workflows/expr.yml: reference cannot be projected: ${{ inputs.action }}',
    ])

    // 4. Non-onboarded context path in sources + projection missing full commit digest
    const projResult = checkWorkflowActionsLockCoverage({
      repositoryRoot: tmpRoot,
      dependencies: {
        discoverSources: () => ({
          inputPaths: ['.github/workflows/expr.yml'],
          sources: [
            {
              raw: 'actions/checkout@v4',
              reference: {
                key: 'actions/checkout@v4',
                kind: 'external-action',
                owner: 'actions',
                raw: 'actions/checkout@v4',
                ref: 'v4',
                repository: 'checkout',
              },
              role: 'step',
              sourcePath: '.github/workflows/other.yml',
              workflowPath: '.github/workflows/other.yml',
            },
          ],
        }),
        listWorkflowFiles: () => ['.github/workflows/expr.yml'],
        projectSources: () => [
          {
            commit: undefined,
            declaredRef: 'v4',
            error: undefined,
            key: 'actions/checkout@v4',
            owner: 'actions',
            raw: 'actions/checkout@v4',
            reference: {
              key: 'actions/checkout@v4',
              kind: 'external-action',
              owner: 'actions',
              raw: 'actions/checkout@v4',
              ref: 'v4',
              repository: 'checkout',
            },
            repository: 'checkout',
            role: 'step',
            sourcePath: '.github/workflows/other.yml',
            subpath: undefined,
            workflowPath: '.github/workflows/other.yml',
          },
          {
            commit: 'sha1-nothex',
            declaredRef: 'v4',
            error: undefined,
            key: 'org/reusable/.github/workflows/r.yml@v4',
            owner: 'org',
            raw: 'org/reusable/.github/workflows/r.yml@v4',
            reference: {
              key: 'org/reusable/.github/workflows/r.yml@v4',
              kind: 'reusable-workflow',
              owner: 'org',
              raw: 'org/reusable/.github/workflows/r.yml@v4',
              ref: 'v4',
              repository: 'reusable',
            },
            repository: 'reusable',
            role: 'reusable-workflow',
            sourcePath: '.github/workflows/expr.yml',
            subpath: '.github/workflows/r.yml',
            workflowPath: '.github/workflows/expr.yml',
          },
        ],
      },
    })
    assert.deepEqual(projResult.findings, [
      '.github/workflows/expr.yml: org/reusable/.github/workflows/r.yml@v4 does not project to a full commit digest',
      '.github/workflows/other.yml: actions/checkout@v4 does not project to a full commit digest',
    ])

    // 5. Fully covered external-action with valid commit digest
    writeWorkflow(
      '.github/workflows/valid.yml',
      [
        'on: push',
        'jobs:',
        '  test:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - uses: actions/checkout@v4',
      ].join('\n'),
    )
    writeLock(
      [
        "version: 'v0.0.3'",
        'workflows:',
        "  '.github/workflows/valid.yml':",
        "    - 'actions/checkout@v4'",
        'dependencies:',
        "  'actions/checkout@v4':",
        "    ref: 'v4'",
        `    commit: 'sha1-${SHA1}'`,
        '    owner_id: 1',
        '    repo_id: 2',
      ].join('\n'),
    )
    const valid = checkWorkflowActionsLockCoverage({
      repositoryRoot: tmpRoot,
      dependencies: {
        listWorkflowFiles: () => ['.github/workflows/valid.yml'],
      },
    })
    assert.deepEqual(valid.findings, [])
    assert.deepEqual(
      [...valid.coveredWorkflows],
      ['.github/workflows/valid.yml'],
    )
  })

  it('main() registers via runMain and logs success or failures with exitCode', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    // 1. No tracked workflows -> no lock needed
    mockState.gitSyncImpl = () => ({ status: 0, stdout: '' })
    main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.logs, [
      'No tracked workflows require actions.lock.',
    ])

    // 2. Findings present -> fail + error + exitCode 1
    mockState.logs = []
    mockState.gitSyncImpl = () => ({
      status: 0,
      stdout: '.github/workflows/ci.yml\0',
    })
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0] ?? '', /required for every workflow/)
    assert.deepEqual(mockState.errors, [
      '',
      '1 actions.lock coverage finding(s).',
    ])

    // 3. Valid lock present -> valid log
    mockState.fails = []
    mockState.errors = []
    process.exitCode = undefined
    writeWorkflow(
      '.github/workflows/ci.yml',
      'on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n',
    )
    writeLock(
      "version: 'v0.0.3'\nworkflows:\n  '.github/workflows/ci.yml': []\n",
    )
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.logs, [
      'actions.lock coverage is valid for 1 tracked workflow(s).',
    ])
  })

  it('answers --help as a CLI entrypoint', () => {
    const res = realSpawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /workflow-actions-are-locked\.mts/)
  })
})
