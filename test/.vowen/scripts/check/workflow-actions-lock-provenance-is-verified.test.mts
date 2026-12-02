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
  gitSyncImpl: (args: readonly string[], options?: unknown) => MockGitResult
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  verifyActionsLockImpl: (config: unknown) => Promise<{
    errors: readonly string[]
    mode: string
    verifiedWorkflows: readonly string[]
  }>
}

const MOCK_KEY = Symbol.for(
  'vowen.test.workflowActionsLockProvenanceIsVerified',
)
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(
    SCRIPTS_DIR,
    'check/workflow-actions-lock-provenance-is-verified.mts',
  ),
).href
const LOCKED_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/workflow-actions-are-locked.mts'),
).href
const TARGET_PATH = fileURLToPath(TARGET_URL)

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-lock-provenance-'))
const mockState: MockState = {
  gitSyncImpl: () => ({ status: 0, stdout: '' }),
  logs: [],
  repoRoot: tmpRoot,
  runMainCalls: [],
  verifyActionsLockImpl: async () => ({
    errors: [],
    mode: 'ci:remote',
    verifiedWorkflows: [],
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (context.parentURL === TARGET_URL || context.parentURL === LOCKED_URL) &&
      specifier === '../git/exec.mts'
    ) {
      return { shortCircuit: true, url: 'mock:walp-git' }
    }
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:walp-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:walp-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:walp-run-main' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:walp-paths' }
      }
      if (specifier === '../workflow/actions-lock/verification.mts') {
        return { shortCircuit: true, url: 'mock:walp-verification' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:walp-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowActionsLockProvenanceIsVerified')]
          export function gitSync(args, options) {
            return state.gitSyncImpl(args, options)
          }
        `,
      }
    }
    if (url === 'mock:walp-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowActionsLockProvenanceIsVerified')]
          export function getScriptLogger() {
            return {
              error: message => state.logs.push(String(message)),
              fail: message => state.logs.push(String(message)),
              log: message => state.logs.push(String(message)),
            }
          }
        `,
      }
    }
    if (url === 'mock:walp-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:walp-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowActionsLockProvenanceIsVerified')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:walp-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowActionsLockProvenanceIsVerified')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:walp-verification') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowActionsLockProvenanceIsVerified')]
          export function createActionsLockGitHubReader(token) {
            return { token }
          }
          export async function verifyActionsLock(config) {
            return state.verifyActionsLockImpl(config)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { ACTIONS_LOCK_PATH } =
  await import('../../../../.vowen/scripts/check/workflow-actions-are-locked.mts')
const { main, verifyWorkflowActionsLockProvenance } =
  await import('../../../../.vowen/scripts/check/workflow-actions-lock-provenance-is-verified.mts')

const originalGhToken = process.env.GH_TOKEN

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

beforeEach(() => {
  mockState.logs = []
  mockState.gitSyncImpl = args => {
    if (args[0] === 'rev-parse') {
      return { status: 0, stdout: 'deadbeef\n' }
    }
    return { status: 0, stdout: '' }
  }
  mockState.verifyActionsLockImpl = async () => ({
    errors: [],
    mode: 'ci:remote',
    verifiedWorkflows: [],
  })
  delete process.env.GH_TOKEN
  rmSync(path.join(tmpRoot, '.github'), { recursive: true, force: true })
})

afterEach(() => {
  if (originalGhToken === undefined) {
    delete process.env.GH_TOKEN
  } else {
    process.env.GH_TOKEN = originalGhToken
  }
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

describe('workflow-actions-lock-provenance-is-verified', () => {
  it('skips when actions.lock is missing or no onboarded workflow is tracked', async () => {
    // 1. Missing actions.lock
    const noLock = await verifyWorkflowActionsLockProvenance({
      repositoryRoot: tmpRoot,
    })
    assert.deepEqual(noLock, {
      exitCode: 0,
      skipped: true,
      verifiedWorkflows: [],
    })

    // 2. actions.lock exists, but zero tracked workflows match
    writeLock(
      "version: 'v0.0.3'\nworkflows:\n  '.github/workflows/untracked.yml': []\n",
    )
    const noTracked = await verifyWorkflowActionsLockProvenance({
      repositoryRoot: tmpRoot,
      dependencies: {
        listWorkflowFiles: () => ['.github/workflows/other.yml'],
      },
    })
    assert.deepEqual(noTracked, {
      exitCode: 0,
      skipped: true,
      verifiedWorkflows: [],
    })
  })

  it('requires GH_TOKEN and surfaces git rev-parse failures', async () => {
    writeWorkflow(
      '.github/workflows/ci.yml',
      'on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n',
    )
    writeLock(
      "version: 'v0.0.3'\nworkflows:\n  '.github/workflows/ci.yml': []\n",
    )

    // 1. git rev-parse fails -> readRevision throws
    mockState.gitSyncImpl = args => {
      if (args[0] === 'ls-files') {
        return { status: 0, stdout: '.github/workflows/ci.yml\0' }
      }
      return { status: 1, stdout: '' }
    }
    await assert.rejects(
      () => verifyWorkflowActionsLockProvenance({ repositoryRoot: tmpRoot }),
      /could not read the repository revision/,
    )

    // 2. Empty / missing GH_TOKEN -> throws
    mockState.gitSyncImpl = args => {
      if (args[0] === 'ls-files') {
        return { status: 0, stdout: '.github/workflows/ci.yml\0' }
      }
      return { status: 0, stdout: null }
    }
    await assert.rejects(
      () => verifyWorkflowActionsLockProvenance({ repositoryRoot: tmpRoot }),
      /GitHub token is required for provenance verification/,
    )

    await assert.rejects(
      () =>
        verifyWorkflowActionsLockProvenance({
          repositoryRoot: tmpRoot,
          dependencies: { getToken: () => '   ' },
        }),
      /GitHub token is required for provenance verification/,
    )
  })

  it('verifies with default verifyActionsLock and handles verification errors, non-zero exit codes, and input drift', async () => {
    writeWorkflow(
      '.github/workflows/ci.yml',
      'on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n',
    )
    writeLock(
      "version: 'v0.0.3'\nworkflows:\n  '.github/workflows/ci.yml': []\n",
    )
    mockState.gitSyncImpl = args => {
      if (args[0] === 'ls-files') {
        return { status: 0, stdout: '.github/workflows/ci.yml\0' }
      }
      return { status: 0, stdout: 'abc123\n' }
    }
    process.env.GH_TOKEN = 'test-token'

    // 1. Default verify path succeeds when verifyActionsLock returns no errors
    const ok = await verifyWorkflowActionsLockProvenance({
      repositoryRoot: tmpRoot,
    })
    assert.deepEqual(ok, {
      exitCode: 0,
      skipped: false,
      verifiedWorkflows: ['.github/workflows/ci.yml'],
    })

    // 2. Default verify path returns 1 when verifyActionsLock reports errors
    mockState.verifyActionsLockImpl = async () => ({
      errors: ['pin mismatch'],
      mode: 'ci:remote',
      verifiedWorkflows: ['.github/workflows/ci.yml'],
    })
    await assert.rejects(
      () => verifyWorkflowActionsLockProvenance({ repositoryRoot: tmpRoot }),
      /Official workflow provenance verification failed.*Saw exit code 1/,
    )

    // 3. Injected verify throws -> rethrows original error after checking inputs
    await assert.rejects(
      () =>
        verifyWorkflowActionsLockProvenance({
          repositoryRoot: tmpRoot,
          dependencies: {
            getToken: () => 'tok',
            verify: async () => {
              throw new Error('network timeout')
            },
          },
        }),
      /network timeout/,
    )

    // 4. Input bytes change during verification -> throws drift error
    await assert.rejects(
      () =>
        verifyWorkflowActionsLockProvenance({
          repositoryRoot: tmpRoot,
          dependencies: {
            getToken: () => 'tok',
            verify: async () => {
              writeWorkflow(
                '.github/workflows/ci.yml',
                'on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo mutated\n',
              )
              return 0
            },
          },
        }),
      /Verification inputs changed during the network check/,
    )

    // 5. Lock deleted during verification -> throws drift error
    await assert.rejects(
      () =>
        verifyWorkflowActionsLockProvenance({
          repositoryRoot: tmpRoot,
          dependencies: {
            getToken: () => 'tok',
            verify: async () => {
              rmSync(path.join(tmpRoot, ACTIONS_LOCK_PATH))
              return 0
            },
          },
        }),
      /Verification inputs changed during the network check/,
    )
  })

  it('main() registers via runMain and logs skipped vs verified states', async () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    // 1. Skipped
    await main()
    assert.deepEqual(mockState.logs, [
      'No onboarded tracked workflow requires provenance verification.',
    ])

    // 2. Verified
    mockState.logs = []
    writeWorkflow(
      '.github/workflows/ci.yml',
      'on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n',
    )
    writeLock(
      "version: 'v0.0.3'\nworkflows:\n  '.github/workflows/ci.yml': []\n",
    )
    mockState.gitSyncImpl = args => {
      if (args[0] === 'ls-files') {
        return { status: 0, stdout: '.github/workflows/ci.yml\0' }
      }
      return { status: 0, stdout: 'abc123\n' }
    }
    process.env.GH_TOKEN = 'test-token'
    await mockState.runMainCalls[0]!.fn()
    assert.deepEqual(mockState.logs, [
      'Official provenance is current for 1 workflow(s).',
    ])
  })

  it('answers --help as a CLI entrypoint', () => {
    const res = realSpawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.match(
      res.stdout,
      /workflow-actions-lock-provenance-is-verified\.mts/,
    )
  })
})
