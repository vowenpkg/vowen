import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  inspectAll,
  reconcileRetainedFiles,
} from '../../../../../.vowen/scripts/worktree/retained-files.mts'

import type {
  RetainedFileConfig,
  RetainedFileProof,
} from '../../../../../.vowen/scripts/worktree/retained-files.mts'
import type { WorktreeCommand } from '../../../../../.vowen/scripts/worktree/safety.mts'

const SHA_HEAD = '1111111111111111111111111111111111111111'
const SHA_OTHER = '2222222222222222222222222222222222222222'
const SHA_RETAINED = '3333333333333333333333333333333333333333'
const BLOB_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const BLOB_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

interface ReconcileTestHarness {
  candidate: string
  config: RetainedFileConfig
  primary: string
}

function makePorcelain(primary: string, candidate: string): string {
  return [
    `worktree ${primary}\0HEAD ${SHA_RETAINED}\0branch refs/heads/main\0`,
    `worktree ${candidate}\0HEAD ${SHA_HEAD}\0branch refs/heads/feat\0`,
  ].join('\0')
}

interface FileDef {
  content?: string
  mode?: number
  path: string
  present?: boolean
}

function runDefaultCommand(
  args: readonly string[],
  candidate: string,
  fileDefs: readonly FileDef[],
  fileModes: ReadonlyMap<string, string>,
  fileBlobs: ReadonlyMap<string, string>,
  porcelain: string,
): { code: number; stderr: string; stdout: string } {
  const cmd = args[0] ?? ''
  if (cmd === 'rev-parse') {
    const sha = args.at(-1) === 'HEAD^{commit}' ? SHA_HEAD : SHA_RETAINED
    return { code: 0, stderr: '', stdout: `${sha}\n` }
  }
  if (cmd === 'status') {
    const untracked = fileDefs
      .filter(def => existsSync(path.join(candidate, ...def.path.split('/'))))
      .map(def => `?? ${def.path}`)
    return {
      code: 0,
      stderr: '',
      stdout: untracked.length > 0 ? `${untracked.join('\0')}\0` : '',
    }
  }
  if (cmd === 'worktree') {
    return { code: 0, stderr: '', stdout: porcelain }
  }
  if (cmd === 'merge-base') {
    return { code: 0, stderr: '', stdout: '' }
  }
  const filePath = args.at(-1) ?? ''
  if (args.includes('ls-tree')) {
    const mode = fileModes.get(filePath) ?? '100644'
    const blob = fileBlobs.get(filePath) ?? BLOB_A
    return {
      code: 0,
      stderr: '',
      stdout: `${mode} blob ${blob}\t${filePath}\0`,
    }
  }
  if (cmd === 'hash-object') {
    const blob = fileBlobs.get(filePath) ?? BLOB_A
    return { code: 0, stderr: '', stdout: `${blob}\n` }
  }
  if (args.includes('check-attr')) {
    return {
      code: 0,
      stderr: '',
      stdout: `${filePath}\0filter\0unspecified\0`,
    }
  }
  return { code: 1, stderr: '', stdout: '' }
}

function createHarness(
  t: test.TestContext,
  options?: {
    files?: readonly FileDef[]
    onRun?: (
      args: readonly string[],
      cwd: string,
      callIndex: number,
    ) =>
      | { code: number; stderr: string; stdout: string }
      | undefined
      | Promise<{ code: number; stderr: string; stdout: string } | undefined>
    paths?: readonly string[]
  },
): ReconcileTestHarness {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-reconcile-')),
  )
  t.after(() => {
    chmodSync(dir, 0o755)
    rmSync(dir, { force: true, recursive: true })
  })
  const primary = path.join(dir, 'primary')
  const candidate = path.join(dir, 'candidate')
  mkdirSync(path.join(primary, '.git'), { recursive: true })
  mkdirSync(path.join(candidate, '.git'), { recursive: true })
  t.after(() => {
    if (existsSync(candidate)) {
      chmodSync(candidate, 0o755)
    }
  })

  const fileDefs = options?.files ?? [
    { content: 'alpha\n', mode: 0o644, path: 'a.txt', present: true },
  ]
  const fileModes = new Map<string, string>()
  const fileBlobs = new Map<string, string>()

  for (const def of fileDefs) {
    const modeStr = (def.mode ?? 0o644) === 0o755 ? '100755' : '100644'
    fileModes.set(def.path, modeStr)
    fileBlobs.set(def.path, def.path.includes('b') ? BLOB_B : BLOB_A)
    if (def.present !== false) {
      const target = path.join(candidate, ...def.path.split('/'))
      mkdirSync(path.dirname(target), { recursive: true })
      writeFileSync(target, def.content ?? 'payload\n')
      chmodSync(target, def.mode ?? 0o644)
    }
  }

  const paths = options?.paths ?? fileDefs.map(def => def.path)
  const porcelain = makePorcelain(primary, candidate)
  let callCount = 0

  const run: WorktreeCommand = async (args, cwd) => {
    callCount += 1
    const overridden = await options?.onRun?.(args, cwd, callCount)
    if (overridden) {
      return overridden
    }
    return runDefaultCommand(
      args,
      candidate,
      fileDefs,
      fileModes,
      fileBlobs,
      porcelain,
    )
  }

  return {
    candidate,
    config: {
      candidatePath: candidate,
      deadline: Date.now() + 60_000,
      paths,
      repoRoot: primary,
      retainedRef: 'refs/heads/main',
      run,
    },
    primary,
  }
}

async function captureProof(
  config: RetainedFileConfig,
): Promise<RetainedFileProof> {
  const inspection = await inspectAll(config)
  assert.ok(inspection.proof, inspection.reason ?? 'expected valid proof')
  return inspection.proof
}

test('reconcileRetainedFiles returns inspection failure or proof mismatch', async t => {
  const emptyHarness = createHarness(t, { paths: [] })
  const dummyProof: RetainedFileProof = {
    candidateIdentity: {
      device: 1n,
      inode: 1n,
      mode: 0o755,
      modified: 1n,
      size: 0n,
    },
    head: SHA_HEAD,
    paths: [],
    retainedCommit: SHA_RETAINED,
    retainedRef: 'refs/heads/main',
  }
  const invalidResult = await reconcileRetainedFiles(
    emptyHarness.config,
    dummyProof,
  )
  assert.deepEqual(invalidResult, {
    reason: 'no retained-file paths were selected',
    removedPaths: [],
  })

  const mismatchHarness = createHarness(t)
  const validProof = await captureProof(mismatchHarness.config)
  const mismatchResult = await reconcileRetainedFiles(mismatchHarness.config, {
    ...validProof,
    head: SHA_OTHER,
  })
  assert.deepEqual(mismatchResult, {
    reason: 'retained-file proof changed before deletion',
    removedPaths: [],
  })
})

test('reconcileRetainedFiles unlinks multiple present files and skips absent ones', async t => {
  const harness = createHarness(t, {
    files: [
      { content: 'a\n', mode: 0o644, path: 'a.txt', present: true },
      { mode: 0o644, path: 'absent.txt', present: false },
      { content: '#!/bin/sh\n', mode: 0o755, path: 'sub/b.sh', present: true },
    ],
  })
  const proof = await captureProof(harness.config)
  const result = await reconcileRetainedFiles(harness.config, proof)
  assert.deepEqual(result, { removedPaths: ['a.txt', 'sub/b.sh'] })
  assert.equal(existsSync(path.join(harness.candidate, 'a.txt')), false)
  assert.equal(existsSync(path.join(harness.candidate, 'sub', 'b.sh')), false)
})

test('reconcileRetainedFiles stops when sweep deadline is reached', async t => {
  const harness = createHarness(t, {
    files: [
      { content: 'a\n', mode: 0o644, path: 'a.txt', present: true },
      { content: 'b\n', mode: 0o644, path: 'b.txt', present: true },
    ],
  })
  const proof = await captureProof(harness.config)
  const baseNow = Date.now()
  let expired = false
  t.mock.method(Date, 'now', () => (expired ? baseNow + 120_000 : baseNow))
  const realUnlink = fs.unlink.bind(fs)
  t.mock.method(
    fs,
    'unlink',
    async (target: Parameters<typeof fs.unlink>[0]) => {
      await realUnlink(target)
      expired = true
    },
  )
  const config: RetainedFileConfig = {
    ...harness.config,
    deadline: baseNow + 60_000,
  }
  const result = await reconcileRetainedFiles(config, proof)
  assert.deepEqual(result, {
    reason: 'worktree sweep budget exhausted',
    removedPaths: ['a.txt'],
  })
})

test('reconcileRetainedFiles rejects status, commit, or directory drift before deletion', async t => {
  // 1. HEAD changes after initial inspectAll
  {
    let revParseCalls = 0
    const harness = createHarness(t, {
      onRun: args => {
        if (args[0] === 'rev-parse' && args.at(-1) === 'HEAD^{commit}') {
          revParseCalls += 1
          if (revParseCalls > 2) {
            return { code: 0, stderr: '', stdout: `${SHA_OTHER}\n` }
          }
        }
        return undefined
      },
    })
    const proof = await captureProof(harness.config)
    const result = await reconcileRetainedFiles(harness.config, proof)
    assert.deepEqual(result, {
      reason: 'worktree or retained branch changed before deletion',
      removedPaths: [],
    })
  }

  // 2. status command fails inside retainedStatusMatchesProof
  {
    let statusCalls = 0
    const harness = createHarness(t, {
      onRun: args => {
        if (args[0] === 'status') {
          statusCalls += 1
          if (statusCalls > 2) {
            return { code: 1, stderr: 'status failed', stdout: '' }
          }
        }
        return undefined
      },
    })
    const proof = await captureProof(harness.config)
    const result = await reconcileRetainedFiles(harness.config, proof)
    assert.deepEqual(result, {
      reason: 'worktree or retained branch changed before deletion',
      removedPaths: [],
    })
  }

  // 3. candidate directory identity changes before retainedStatusMatchesProof
  {
    let attrCalls = 0
    const harness = createHarness(t, {
      onRun: args => {
        if (args.includes('check-attr')) {
          attrCalls += 1
          if (attrCalls === 2) {
            chmodSync(harness.candidate, 0o700)
          }
        }
        return undefined
      },
    })
    const proof = await captureProof(harness.config)
    const result = await reconcileRetainedFiles(harness.config, proof)
    assert.deepEqual(result, {
      reason: 'worktree or retained branch changed before deletion',
      removedPaths: [],
    })
  }
})

test('reconcileRetainedFiles rejects file drift in retainedFileMatchesProof', async t => {
  // 1. File unlinked after inspectAll but before retainedFileMatchesProof
  {
    let statusCalls = 0
    const harness = createHarness(t, {
      onRun: args => {
        if (args[0] === 'status') {
          statusCalls += 1
          if (statusCalls === 3) {
            unlinkSync(path.join(harness.candidate, 'a.txt'))
          }
          if (statusCalls >= 3) {
            return { code: 0, stderr: '', stdout: '?? a.txt\0' }
          }
        }
        return undefined
      },
    })
    const proof = await captureProof(harness.config)
    const result = await reconcileRetainedFiles(harness.config, proof)
    assert.deepEqual(result, {
      reason: 'retained-file changed before deletion: a.txt',
      removedPaths: [],
    })
  }

  // 2. File content/mode changed (chmod +x) before retainedFileMatchesProof
  {
    let statusCalls = 0
    const harness = createHarness(t, {
      onRun: args => {
        if (args[0] === 'status') {
          statusCalls += 1
          if (statusCalls === 3) {
            chmodSync(path.join(harness.candidate, 'a.txt'), 0o755)
          }
        }
        return undefined
      },
    })
    const proof = await captureProof(harness.config)
    const result = await reconcileRetainedFiles(harness.config, proof)
    assert.deepEqual(result, {
      reason: 'retained-file changed before deletion: a.txt',
      removedPaths: [],
    })
  }

  // 3. hash-object returns wrong blob inside retainedFileMatchesProof
  {
    let hashCalls = 0
    const harness = createHarness(t, {
      onRun: args => {
        if (args[0] === 'hash-object') {
          hashCalls += 1
          if (hashCalls > 2) {
            return { code: 0, stderr: '', stdout: `${BLOB_B}\n` }
          }
        }
        return undefined
      },
    })
    const proof = await captureProof(harness.config)
    const result = await reconcileRetainedFiles(harness.config, proof)
    assert.deepEqual(result, {
      reason: 'retained-file changed before deletion: a.txt',
      removedPaths: [],
    })
  }

  // 4. check-attr returns active filter inside retainedFileMatchesProof
  {
    let attrCalls = 0
    const harness = createHarness(t, {
      onRun: args => {
        if (args.includes('check-attr')) {
          attrCalls += 1
          if (attrCalls > 2) {
            return {
              code: 0,
              stderr: '',
              stdout: 'a.txt\0filter\0custom\0',
            }
          }
        }
        return undefined
      },
    })
    const proof = await captureProof(harness.config)
    const result = await reconcileRetainedFiles(harness.config, proof)
    assert.deepEqual(result, {
      reason: 'retained-file changed before deletion: a.txt',
      removedPaths: [],
    })
  }
})

test('reconcileRetainedFiles rejects unsafe state or post-check path identity drift', async t => {
  // 1. stateStillSafeBeforeUnlink fails (merge-base returns 1)
  {
    const harness = createHarness(t, {
      onRun: args => {
        if (args[0] === 'merge-base') {
          return { code: 1, stderr: 'not ancestor', stdout: '' }
        }
        return undefined
      },
    })
    const proof = await captureProof(harness.config)
    const result = await reconcileRetainedFiles(harness.config, proof)
    assert.deepEqual(result, {
      reason: 'worktree or retained branch changed before deletion',
      removedPaths: [],
    })
  }

  // 2. retainedPathIdentityMatches fails after stateStillSafeBeforeUnlink
  {
    const harness = createHarness(t, {
      onRun: args => {
        if (args[0] === 'merge-base') {
          writeFileSync(path.join(harness.candidate, 'a.txt'), 'mutated!\n')
        }
        return undefined
      },
    })
    const proof = await captureProof(harness.config)
    const result = await reconcileRetainedFiles(harness.config, proof)
    assert.deepEqual(result, {
      reason: 'retained-file changed before deletion: a.txt',
      removedPaths: [],
    })
  }

  // 3. candidate directory identity changes right before retainedPathIdentityMatches
  {
    const harness = createHarness(t, {
      onRun: args => {
        if (args[0] === 'merge-base') {
          chmodSync(harness.candidate, 0o700)
        }
        return undefined
      },
    })
    const proof = await captureProof(harness.config)
    const result = await reconcileRetainedFiles(harness.config, proof)
    assert.deepEqual(result, {
      reason: 'retained-file changed before deletion: a.txt',
      removedPaths: [],
    })
  }
})

test('reconcileRetainedFiles reports unlink errors', async t => {
  const harness = createHarness(t)
  const proof = await captureProof(harness.config)
  t.mock.method(fs, 'unlink', async () => {
    throw new Error('EACCES')
  })
  const result = await reconcileRetainedFiles(harness.config, proof)
  assert.deepEqual(result, {
    reason: 'could not remove retained file: a.txt',
    removedPaths: [],
  })
})
