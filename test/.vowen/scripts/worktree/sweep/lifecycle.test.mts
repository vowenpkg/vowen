import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { readCadenceStamp } from '../../../../../.vowen/scripts/prepare-cadence.mts'
import type { WorktreeSweepResult } from '../../../../../.vowen/scripts/worktree-sweep.mts'

interface SpawnRecord {
  command: string
  args: string[]
  cwd: string | undefined
}

interface LifecycleMockState {
  rmSyncOverride: ((...args: unknown[]) => void) | undefined
  spawnCalls: SpawnRecord[]
  spawnHandler: (
    command: string,
    args: string[],
    options: { cwd?: string },
  ) => EventEmitter & {
    stdout: EventEmitter
    stderr: EventEmitter
    kill: (signal?: string) => boolean
  }
  statSyncOverride: ((...args: unknown[]) => unknown) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.worktreeSweepLifecycleMocks')
const mockState: LifecycleMockState = {
  rmSyncOverride: undefined,
  spawnCalls: [],
  spawnHandler: () => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter
      stderr: EventEmitter
      kill: () => boolean
    }
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => true
    queueMicrotask(() => {
      child.emit('close', 0, null)
    })
    return child
  },
  statSyncOverride: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const LIFECYCLE_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/worktree/sweep/lifecycle.mts',
    import.meta.url,
  ),
)
const LIFECYCLE_URL = pathToFileURL(LIFECYCLE_PATH).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === LIFECYCLE_URL) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:lifecycle-child-process' }
      }
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:lifecycle-fs' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:lifecycle-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.worktreeSweepLifecycleMocks')]
          export function spawn(command, args, options) {
            state.spawnCalls.push({ command, args: [...args], cwd: options?.cwd })
            return state.spawnHandler(command, [...args], options ?? {})
          }
        `,
      }
    }
    if (url === 'mock:lifecycle-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.worktreeSweepLifecycleMocks')]
          export const mkdirSync = realFs.mkdirSync
          export const utimesSync = realFs.utimesSync
          export function statSync(...args) {
            if (state.statSyncOverride) {
              return state.statSyncOverride(...args)
            }
            return realFs.statSync(...args)
          }
          export function rmSync(...args) {
            if (state.rmSyncOverride) {
              return state.rmSyncOverride(...args)
            }
            return realFs.rmSync(...args)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { sweepWorktreesAfterMerge, sweepWorktreesOnLifecycle } =
  await import('../../../../../.vowen/scripts/worktree/sweep/lifecycle.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.rmSyncOverride = undefined
  mockState.statSyncOverride = undefined
  mockState.spawnCalls.length = 0
}

function makeTempState(t: test.TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sweep-lifecycle-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repoRoot = path.join(dir, 'repo')
  const commonDir = path.join(dir, 'git-common')
  mkdirSync(repoRoot, { recursive: true })
  mkdirSync(commonDir, { recursive: true })
  const stateDir = path.join(commonDir, 'vowen', 'worktree-sweep')
  return { commonDir, dir, repoRoot, stateDir }
}

function emptySweepResult(
  overrides: Partial<WorktreeSweepResult> = {},
): WorktreeSweepResult {
  return {
    errors: [],
    removed: [],
    verdicts: [],
    ...overrides,
  }
}

function createFakeGitChild(behavior: {
  code?: number | null
  error?: Error
  signal?: string | null
  stderr?: string
  stdout?: string
  timeout?: boolean
}) {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter
    stderr: EventEmitter
    kill: (signal?: string) => boolean
  }
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kill = () => {
    if (behavior.timeout) {
      queueMicrotask(() => {
        child.emit('close', null, 'SIGTERM')
      })
    }
    return true
  }
  queueMicrotask(() => {
    if (behavior.stdout) {
      child.stdout.emit('data', Buffer.from(behavior.stdout))
    }
    if (behavior.stderr) {
      child.stderr.emit('data', Buffer.from(behavior.stderr))
    }
    if (behavior.error) {
      child.emit('error', behavior.error)
      return
    }
    if (!behavior.timeout) {
      child.emit(
        'close',
        behavior.code !== undefined ? behavior.code : 0,
        behavior.signal ?? null,
      )
    }
  })
  return child
}

test('sweepWorktreesOnLifecycle returns early for empty or relative commonDir and active locks', async t => {
  resetMocks()
  const { commonDir, repoRoot, stateDir } = makeTempState(t)

  assert.equal(
    await sweepWorktreesOnLifecycle(
      { repoRoot, reason: 'visit' },
      { resolveGit: async () => '' },
    ),
    undefined,
  )
  assert.equal(
    await sweepWorktreesOnLifecycle(
      { repoRoot, reason: 'visit' },
      { resolveGit: async () => 'relative/git' },
    ),
    undefined,
  )

  // Active fresh lock prevents concurrent sweep.
  mkdirSync(path.join(stateDir, 'lock'), { recursive: true })
  assert.equal(
    await sweepWorktreesOnLifecycle(
      { repoRoot, reason: 'visit' },
      { resolveGit: async () => commonDir },
    ),
    undefined,
  )

  // Stale lock (> 30s) is cleared and replaced; also cover ENOENT vs non-ENOENT in statSync.
  const lockPath = path.join(stateDir, 'lock')
  const staleSec = (Date.now() - 40_000) / 1000
  utimesSync(lockPath, staleSec, staleSec)

  let nowMs = 1_000_000
  const result = await sweepWorktreesOnLifecycle(
    { repoRoot, reason: 'visit', candidatePath: '/wt/a' },
    {
      resolveGit: async () => commonDir,
      now: () => nowMs,
      sweep: async () => emptySweepResult(),
    },
  )
  assert.deepEqual(result, {
    complete: true,
    errors: [],
    removed: 0,
    retrySoon: false,
  })
  assert.equal(existsSync(lockPath), false)

  // statSync ENOENT does not throw; non-ENOENT throws and aborts lock acquisition.
  mockState.statSyncOverride = () => {
    throw Object.assign(new Error('enoent'), { code: 'ENOENT' })
  }
  nowMs += 7 * 3_600_000
  const afterEnoent = await sweepWorktreesOnLifecycle(
    { repoRoot, reason: 'visit', candidatePath: '/wt/a' },
    {
      resolveGit: async () => commonDir,
      now: () => nowMs,
      sweep: async () => emptySweepResult(),
    },
  )
  assert.equal(afterEnoent?.complete, true)

  mockState.statSyncOverride = () => {
    throw Object.assign(new Error('eacces'), { code: 'EACCES' })
  }
  assert.equal(
    await sweepWorktreesOnLifecycle(
      { repoRoot, reason: 'visit', candidatePath: '/wt/a' },
      { resolveGit: async () => commonDir },
    ),
    undefined,
  )
  resetMocks()
})

test('sweepWorktreesOnLifecycle lock heartbeat refreshes mtime and release ignores rmSync errors', async t => {
  resetMocks()
  const { commonDir, repoRoot } = makeTempState(t)
  t.mock.timers.enable({ apis: ['setInterval'] })

  let sawReleaseError = false
  mockState.rmSyncOverride = () => {
    sawReleaseError = true
    throw new Error('rm failed')
  }

  const res = await sweepWorktreesOnLifecycle(
    { repoRoot, reason: 'visit', candidatePath: '/wt/a' },
    {
      resolveGit: async () => commonDir,
      now: () => 5_000_000,
      sweep: async () => {
        t.mock.timers.tick(1000)
        return emptySweepResult()
      },
    },
  )
  assert.equal(res?.complete, true)
  assert.equal(sawReleaseError, true)

  // Also cover catch {} inside setInterval when lockPath cannot be touched.
  mockState.rmSyncOverride = undefined
  await sweepWorktreesOnLifecycle(
    { repoRoot, reason: 'visit', candidatePath: '/wt/a' },
    {
      resolveGit: async () => commonDir,
      now: () => 50_000_000,
      sweep: async () => {
        rmSync(path.join(commonDir, 'vowen', 'worktree-sweep', 'lock'), {
          recursive: true,
          force: true,
        })
        t.mock.timers.tick(1000)
        return emptySweepResult()
      },
    },
  )
})

test('sweepWorktreesOnLifecycle manages targets, pending files, cadence TTL, retrySoon, and targetMissing', async t => {
  resetMocks()
  const { commonDir, repoRoot, stateDir } = makeTempState(t)
  const targetsPath = path.join(stateDir, 'targets.json')
  const pendingDir = path.join(stateDir, 'pending')
  const stampPath = path.join(stateDir, 'checked')
  const retryPath = path.join(stateDir, 'retry')
  const receiptPath = path.join(stateDir, 'receipt.json')

  mkdirSync(pendingDir, { recursive: true })
  // Invalid JSON in targets.json falls back to [''].
  writeFileSync(targetsPath, '{bad json')
  // Non-hex pending file is ignored; valid 64-hex empty file is cleaned up; valid target is consumed.
  writeFileSync(path.join(pendingDir, 'not-a-hash.txt'), 'refs/heads/ignored')
  writeFileSync(path.join(pendingDir, '0'.repeat(64)), '')
  const featHash = crypto
    .createHash('sha256')
    .update('refs/heads/feat')
    .digest('hex')
  writeFileSync(path.join(pendingDir, featHash), 'refs/heads/feat')

  let nowMs = 100_000_000
  const seenSweepCalls: Array<{
    targetRef?: string
    candidatePath?: string
  }> = []

  const first = await sweepWorktreesOnLifecycle(
    { repoRoot, reason: 'visit' },
    {
      resolveGit: async () => commonDir,
      now: () => nowMs,
      listPaths: async () => ['/wt/1', '/wt/2'],
      sweep: async cfg => {
        seenSweepCalls.push({
          targetRef: cfg.targetRef,
          candidatePath: cfg.candidatePath,
        })
        if (cfg.targetRef === 'refs/heads/feat') {
          return emptySweepResult({
            errors: ['target branch gone'],
            targetMissing: true,
          })
        }
        return emptySweepResult({
          removed: cfg.candidatePath === '/wt/1' ? ['/wt/1'] : [],
          verdicts:
            cfg.candidatePath === '/wt/2'
              ? [
                  {
                    entry: {
                      path: '/wt/2',
                      locked: false,
                      prunable: false,
                    },
                    keep: 'active',
                  },
                ]
              : [],
        })
      },
    },
  )

  assert.equal(first?.complete, true)
  assert.equal(first?.retrySoon, true)
  assert.equal(first?.removed, 1)
  assert.deepEqual(first?.errors, ['target branch gone'])
  // Task ('refs/heads/feat', '/wt/2') was skipped once targetMissing removed 'refs/heads/feat' from targets!
  assert.deepEqual(seenSweepCalls, [
    { targetRef: undefined, candidatePath: '/wt/1' },
    { targetRef: undefined, candidatePath: '/wt/2' },
    { targetRef: 'refs/heads/feat', candidatePath: '/wt/1' },
  ])
  assert.deepEqual(JSON.parse(readFileSync(targetsPath, 'utf8')), [''])
  assert.equal(existsSync(path.join(pendingDir, featHash)), false)
  assert.equal(existsSync(path.join(pendingDir, 'not-a-hash.txt')), true)
  assert.equal(readCadenceStamp(stampPath), nowMs)
  assert.equal(readCadenceStamp(retryPath), nowMs)

  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as {
    status: string
    complete: boolean
  }
  assert.equal(receipt.status, 'completed')
  assert.equal(receipt.complete, true)

  // Before 5 minutes (retrySoon TTL), visit is skipped.
  nowMs += 4 * 60_000
  assert.equal(
    await sweepWorktreesOnLifecycle(
      { repoRoot, reason: 'visit' },
      { resolveGit: async () => commonDir, now: () => nowMs },
    ),
    undefined,
  )

  // At 5 minutes, visit runs again; non-array JSON in targets.json falls back to [''].
  writeFileSync(targetsPath, JSON.stringify({ not: 'an-array' }))
  nowMs += 60_000
  const second = await sweepWorktreesOnLifecycle(
    { repoRoot, reason: 'visit', candidatePath: '/wt/3' },
    {
      resolveGit: async () => commonDir,
      now: () => nowMs,
      sweep: async () => emptySweepResult(),
    },
  )
  assert.equal(second?.complete, true)
  assert.equal(second?.retrySoon, false)
  assert.equal(readCadenceStamp(retryPath), undefined)

  // With retry cleared (0), visit waits 6 hours.
  nowMs += 5 * 3_600_000
  assert.equal(
    await sweepWorktreesOnLifecycle(
      { repoRoot, reason: 'visit' },
      { resolveGit: async () => commonDir, now: () => nowMs },
    ),
    undefined,
  )
})

test('sweepWorktreesOnLifecycle handles land reason, budget exhaustion, errors, and failed receipts', async t => {
  resetMocks()
  const { commonDir, repoRoot, stateDir } = makeTempState(t)
  const targetsPath = path.join(stateDir, 'targets.json')
  const receiptPath = path.join(stateDir, 'receipt.json')

  // Land with targetRef remembers pending target and runs for that targetRef.
  const landRes = await sweepWorktreesOnLifecycle(
    { repoRoot, reason: 'land', targetRef: 'refs/heads/main' },
    {
      resolveGit: async () => commonDir,
      listPaths: async () => ['/wt/1'],
      sweep: async () =>
        emptySweepResult({
          errors: Array.from(
            { length: 25 },
            (_, i) => `err-${i}-${'x'.repeat(600)}`,
          ),
          verdicts: [
            {
              entry: { path: '/wt/1', locked: false, prunable: false },
              keep: 'recently-edited',
            },
          ],
        }),
    },
  )
  assert.equal(landRes?.complete, false)
  assert.equal(landRes?.retrySoon, true)
  assert.equal(landRes?.errors.length, 20)
  assert.equal(landRes?.errors[0]?.length, 500)
  assert.deepEqual(JSON.parse(readFileSync(targetsPath, 'utf8')), [
    '',
    'refs/heads/main',
  ])
  const incompleteReceipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as {
    status: string
  }
  assert.equal(incompleteReceipt.status, 'incomplete')

  // Land without targetRef uses [''] and covers budget timeout inside executeLifecycleSweep.
  t.mock.timers.enable({ apis: ['Date'] })
  const budgetRes = await sweepWorktreesOnLifecycle(
    { repoRoot, reason: 'land' },
    {
      resolveGit: async () => commonDir,
      listPaths: async () => ['/wt/a', '/wt/b'],
      sweep: async () => {
        t.mock.timers.tick(50_001)
        return emptySweepResult({
          verdicts: [
            {
              entry: { path: '/wt/a', locked: false, prunable: false },
              keep: 'current',
            },
          ],
        })
      },
    },
  )
  assert.equal(budgetRes?.complete, false)
  assert.equal(budgetRes?.retrySoon, true)

  // Failed listPaths records failed receipt and rethrows; also exercises default listPaths fallback.
  await assert.rejects(
    () =>
      sweepWorktreesOnLifecycle(
        { repoRoot, reason: 'land' },
        { resolveGit: async () => commonDir },
      ),
    /Worktree listing failed/,
  )
  const failedReceipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as {
    status: string
    error: string
  }
  assert.equal(failedReceipt.status, 'failed')
  assert.match(failedReceipt.error, /Worktree listing failed/)

  // Default sweepWorktrees fallback when candidatePath is provided on an empty non-git dir.
  const defaultSweep = await sweepWorktreesOnLifecycle(
    { repoRoot, reason: 'land', candidatePath: '/wt/missing' },
    { resolveGit: async () => commonDir },
  )
  assert.equal(defaultSweep?.complete, false)

  // Non-ENOENT error in consumeSweepTargets (pending is a file instead of directory).
  rmSync(path.join(stateDir, 'pending'), { recursive: true, force: true })
  writeFileSync(path.join(stateDir, 'pending'), 'not-a-dir')
  await assert.rejects(
    () =>
      sweepWorktreesOnLifecycle(
        { repoRoot, reason: 'land' },
        { resolveGit: async () => commonDir },
      ),
    /ENOTDIR/,
  )
})

test('readSweepGit and sweepWorktreesAfterMerge cover git spawn success, non-zero, signal, error, and timeout', async t => {
  resetMocks()
  const { commonDir, repoRoot } = makeTempState(t)

  // sweepWorktreesAfterMerge when HEAD is detached (not refs/heads/).
  mockState.spawnHandler = () =>
    createFakeGitChild({ code: 0, stdout: 'HEAD\n' })
  assert.equal(await sweepWorktreesAfterMerge(repoRoot), undefined)

  // sweepWorktreesAfterMerge when HEAD is refs/heads/main -> calls sweepWorktreesOnLifecycle.
  // First git call returns refs/heads/main; second git call returns commonDir; third (worktree list) fails or succeeds.
  let gitCall = 0
  mockState.spawnHandler = (_cmd, args) => {
    gitCall += 1
    if (args[0] === 'symbolic-ref') {
      return createFakeGitChild({ code: 0, stdout: 'refs/heads/main\n' })
    }
    if (args[0] === 'rev-parse') {
      return createFakeGitChild({ code: 0, stdout: `${commonDir}\n` })
    }
    return createFakeGitChild({ code: 1, stderr: 'bad' })
  }
  // Using candidatePath via sweepWorktreesOnLifecycle uses readSweepGit without resolveGit override:
  const afterMergeRes = await sweepWorktreesAfterMerge(repoRoot).catch(
    () => 'rejected',
  )
  // Empty repoRoot has no git repo, so listSweepWorktreePaths rejects -> caught or complete depending on worktree-sweep.
  assert.ok(gitCall >= 2)
  assert.ok(afterMergeRes === 'rejected' || afterMergeRes !== undefined)

  // Non-zero exit code from readSweepGit.
  mockState.spawnHandler = () =>
    createFakeGitChild({ code: 2, stderr: 'fatal: not a git repo' })
  await assert.rejects(
    () => sweepWorktreesAfterMerge(repoRoot),
    /git exited with 2/,
  )

  // Signal termination (code === null, signal === 'SIGKILL') from readSweepGit.
  mockState.spawnHandler = () =>
    createFakeGitChild({ code: null, signal: 'SIGKILL', stderr: 'killed' })
  await assert.rejects(
    () => sweepWorktreesAfterMerge(repoRoot),
    /git exited with SIGKILL/,
  )

  // Child 'error' event from readSweepGit.
  mockState.spawnHandler = () =>
    createFakeGitChild({ error: new Error('spawn ENOENT') })
  await assert.rejects(() => sweepWorktreesAfterMerge(repoRoot), /spawn ENOENT/)

  // Timeout (500ms) from readSweepGit.
  t.mock.timers.enable({ apis: ['setTimeout'] })
  mockState.spawnHandler = () => {
    const child = createFakeGitChild({ timeout: true, stderr: 'hang' })
    queueMicrotask(() => {
      t.mock.timers.tick(500)
    })
    return child
  }
  await assert.rejects(
    () => sweepWorktreesAfterMerge(repoRoot),
    /git command timed out/,
  )
})
