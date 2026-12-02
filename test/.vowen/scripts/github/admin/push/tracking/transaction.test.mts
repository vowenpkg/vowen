import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import { commitAdminPushTrackingRef } from '../../../../../../../.vowen/scripts/github/admin/push/tracking/transaction.mts'

const PREV_SHA = '1111111111111111111111111111111111111111'
const NEXT_SHA = '2222222222222222222222222222222222222222'
const PREV_SHA256 = 'a'.repeat(64)
const NEXT_SHA256 = 'b'.repeat(64)

interface MockChildProcess {
  child: ChildProcess
  emitter: EventEmitter
  stdin: PassThrough
  stdout: PassThrough
  stdinWrites: string[]
  unrefCalls: number
}

function createMockChild(
  pid: number | undefined = 987_654_321,
): MockChildProcess {
  const emitter = new EventEmitter()
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stdinWrites: string[] = []
  let unrefCalls = 0

  const origWrite = stdin.write.bind(stdin)
  stdin.write = ((
    chunk: string | Uint8Array,
    encoding?: BufferEncoding | ((error?: Error | null) => void),
    cb?: (error?: Error | null) => void,
  ) => {
    stdinWrites.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
    )
    return origWrite(chunk as string, encoding as BufferEncoding, cb)
  }) as typeof stdin.write

  const origEnd = stdin.end.bind(stdin)
  stdin.end = ((
    chunk?: string | Uint8Array | (() => void),
    encoding?: BufferEncoding | (() => void),
    cb?: () => void,
  ) => {
    if (typeof chunk === 'string' || chunk instanceof Uint8Array) {
      stdinWrites.push(
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
      )
    }
    return origEnd(chunk as string, encoding as BufferEncoding, cb)
  }) as typeof stdin.end

  Object.assign(emitter, {
    pid,
    stdin,
    stdout,
    unref() {
      unrefCalls += 1
      return emitter
    },
  })

  return {
    child: emitter as unknown as ChildProcess,
    emitter,
    stdin,
    stdout,
    stdinWrites,
    get unrefCalls() {
      return unrefCalls
    },
  }
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tracking-tx-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function withFakeGitPath(
  t: test.TestContext,
  binDir: string,
  scriptContent: string,
): void {
  mkdirSync(binDir, { recursive: true })
  const gitBin = path.join(binDir, 'git')
  writeFileSync(gitBin, scriptContent, 'utf8')
  chmodSync(gitBin, 0o755)
  const prevPath = process.env.PATH
  process.env.PATH = binDir
  t.after(() => {
    if (prevPath === undefined) {
      delete process.env.PATH
    } else {
      process.env.PATH = prevPath
    }
  })
}

function createFakeGitResponderScript(
  commitReply: 'commit: ok' | 'abort: ok',
): string {
  return `#!${process.execPath}
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', line => {
  if (line === 'prepare') {
    process.stdout.write('start: ok\\nprepare: ok\\n')
  } else if (line === 'commit' || line === 'abort') {
    process.stdout.write(${JSON.stringify(commitReply)} + '\\n')
    process.exit(0)
  }
})
`
}

test('commitAdminPushTrackingRef rejects invalid ref or SHA inputs', async t => {
  const repoRoot = makeTempDir(t)

  assert.equal(
    await commitAdminPushTrackingRef({
      repoRoot,
      ref: 'refs/heads/main',
      previousSha: PREV_SHA,
      sourceSha: NEXT_SHA,
      inspectPrepared: () => true,
    }),
    'failed',
  )

  assert.equal(
    await commitAdminPushTrackingRef({
      repoRoot,
      ref: 'refs/remotes/origin/bad branch',
      previousSha: PREV_SHA,
      sourceSha: NEXT_SHA,
      inspectPrepared: () => true,
    }),
    'failed',
  )

  assert.equal(
    await commitAdminPushTrackingRef({
      repoRoot,
      ref: 'refs/remotes/origin/main',
      previousSha: 'not-a-sha',
      sourceSha: NEXT_SHA,
      inspectPrepared: () => true,
    }),
    'failed',
  )

  assert.equal(
    await commitAdminPushTrackingRef({
      repoRoot,
      ref: 'refs/remotes/origin/main',
      previousSha: PREV_SHA,
      sourceSha: '1234',
      inspectPrepared: () => true,
    }),
    'failed',
  )
})

test('commitAdminPushTrackingRef returns failed when git binary cannot be resolved', async t => {
  const root = makeTempDir(t)
  const repoRoot = path.join(root, 'repo')
  mkdirSync(repoRoot)

  const prevPath = process.env.PATH
  process.env.PATH = path.join(root, 'empty-bin')
  t.after(() => {
    if (prevPath === undefined) {
      delete process.env.PATH
    } else {
      process.env.PATH = prevPath
    }
  })

  const result = await commitAdminPushTrackingRef({
    repoRoot,
    ref: 'refs/remotes/origin/main',
    previousSha: PREV_SHA,
    sourceSha: NEXT_SHA,
    inspectPrepared: () => true,
  })
  assert.equal(result, 'failed')
})

test('commitAdminPushTrackingRef spawns real fake git to update and preserve tracking ref', async t => {
  const root = makeTempDir(t)
  const repoRoot = path.join(root, 'repo')
  const binDir = path.join(root, 'bin')
  mkdirSync(repoRoot)
  withFakeGitPath(t, binDir, createFakeGitResponderScript('commit: ok'))

  const updated = await commitAdminPushTrackingRef({
    repoRoot,
    ref: 'refs/remotes/origin/main',
    previousSha: PREV_SHA256,
    sourceSha: NEXT_SHA256,
    inspectPrepared: () => true,
  })
  assert.equal(updated, 'updated')

  writeFileSync(
    path.join(binDir, 'git'),
    createFakeGitResponderScript('abort: ok'),
    'utf8',
  )
  const preserved = await commitAdminPushTrackingRef({
    repoRoot,
    ref: 'refs/remotes/origin/main',
    previousSha: PREV_SHA,
    sourceSha: NEXT_SHA,
    inspectPrepared: () => false,
  })
  assert.equal(preserved, 'preserved')
})

test('commitAdminPushTrackingRef returns failed when spawned git fails to exec', async t => {
  const root = makeTempDir(t)
  const repoRoot = path.join(root, 'repo')
  const binDir = path.join(root, 'bin')
  mkdirSync(repoRoot)
  withFakeGitPath(t, binDir, '#!/nonexistent-vowen-test-interpreter\n')

  const result = await commitAdminPushTrackingRef({
    repoRoot,
    ref: 'refs/remotes/origin/main',
    previousSha: PREV_SHA,
    sourceSha: NEXT_SHA,
    inspectPrepared: () => true,
  })
  assert.equal(result, 'failed')
})

test('commitAdminPushTrackingRef handles chunked stdout, non-zero exit, and repeated close/error', async t => {
  const root = makeTempDir(t)
  const repoRoot = path.join(root, 'repo')
  const binDir = path.join(root, 'bin')
  mkdirSync(repoRoot)
  withFakeGitPath(t, binDir, '#!/bin/sh\nexit 0\n')

  const mock1 = createMockChild(undefined)
  const nonZeroPromise = commitAdminPushTrackingRef(
    {
      repoRoot,
      ref: 'refs/remotes/origin/main',
      previousSha: PREV_SHA,
      sourceSha: NEXT_SHA,
      inspectPrepared: () => true,
    },
    { spawnProcess: () => mock1.child },
  )
  mock1.stdout.write('start:')
  mock1.stdout.write(' ok\nprepare: o')
  mock1.stdout.write('k\ncommit: ok\n')
  mock1.emitter.emit('close', 1)
  mock1.emitter.emit('close', 0)
  assert.equal(await nonZeroPromise, 'preserved')
  assert.equal(
    mock1.stdinWrites.join(''),
    `start\nupdate refs/remotes/origin/main ${NEXT_SHA} ${PREV_SHA}\nprepare\ncommit\n`,
  )

  const mock2 = createMockChild(undefined)
  const errPromise = commitAdminPushTrackingRef(
    {
      repoRoot,
      ref: 'refs/remotes/origin/main',
      previousSha: PREV_SHA,
      sourceSha: NEXT_SHA,
      inspectPrepared: () => true,
    },
    { spawnProcess: () => mock2.child },
  )
  mock2.emitter.emit('error', new Error('spawn boom'))
  mock2.emitter.emit('close', 0)
  assert.equal(await errPromise, 'failed')
})

test('commitAdminPushTrackingRef aborts and fails when inspectPrepared throws or passes deadline', async t => {
  const root = makeTempDir(t)
  const repoRoot = path.join(root, 'repo')
  const binDir = path.join(root, 'bin')
  mkdirSync(repoRoot)
  withFakeGitPath(t, binDir, '#!/bin/sh\nexit 0\n')

  const mockThrow = createMockChild(undefined)
  const throwPromise = commitAdminPushTrackingRef(
    {
      repoRoot,
      ref: 'refs/remotes/origin/main',
      previousSha: PREV_SHA,
      sourceSha: NEXT_SHA,
      inspectPrepared: () => {
        throw new Error('inspect failed')
      },
    },
    { spawnProcess: () => mockThrow.child },
  )
  mockThrow.stdout.write('start: ok\nprepare: ok\nabort: ok\n')
  mockThrow.emitter.emit('close', 0)
  assert.equal(await throwPromise, 'failed')
  assert.ok(mockThrow.stdinWrites.includes('abort\n'))

  const mockDeadline = createMockChild(undefined)
  let nowCalls = 0
  t.mock.method(Date, 'now', () => {
    nowCalls += 1
    return nowCalls === 1 ? 1000 : 7000
  })
  const deadlinePromise = commitAdminPushTrackingRef(
    {
      repoRoot,
      ref: 'refs/remotes/origin/main',
      previousSha: PREV_SHA,
      sourceSha: NEXT_SHA,
      inspectPrepared: () => true,
    },
    {
      spawnProcess: () => mockDeadline.child,
      timeoutMs: 5000,
    },
  )
  mockDeadline.stdout.write('start: ok\nprepare: ok\nabort: ok\n')
  mockDeadline.emitter.emit('close', 0)
  assert.equal(await deadlinePromise, 'failed')
  assert.ok(mockDeadline.stdinWrites.includes('abort\n'))
})

test('commitAdminPushTrackingRef terminates on protocol errors, oversized output, stdin error, and timeout escalation', async t => {
  const root = makeTempDir(t)
  const repoRoot = path.join(root, 'repo')
  const binDir = path.join(root, 'bin')
  mkdirSync(repoRoot)
  withFakeGitPath(t, binDir, '#!/bin/sh\nexit 0\n')

  const killMock = t.mock.method(process, 'kill', () => true)

  // Unexpected protocol line followed by extra stdout while terminating + early close
  const mockProto = createMockChild(555_001)
  const protoPromise = commitAdminPushTrackingRef(
    {
      repoRoot,
      ref: 'refs/remotes/origin/main',
      previousSha: PREV_SHA,
      sourceSha: NEXT_SHA,
      inspectPrepared: () => true,
    },
    { spawnProcess: () => mockProto.child },
  )
  mockProto.stdout.write('unexpected: line\n')
  mockProto.stdout.write('ignored after terminating\n')
  mockProto.stdin.emit(
    'error',
    new Error('ignored stdin error while terminating'),
  )
  mockProto.emitter.emit('close', 0)
  assert.equal(await protoPromise, 'failed')
  assert.ok(killMock.mock.callCount() >= 1)

  // Oversized stdout buffer > 4096 bytes
  const mockOversize = createMockChild(undefined)
  const oversizePromise = commitAdminPushTrackingRef(
    {
      repoRoot,
      ref: 'refs/remotes/origin/main',
      previousSha: PREV_SHA,
      sourceSha: NEXT_SHA,
      inspectPrepared: () => true,
    },
    { spawnProcess: () => mockOversize.child },
  )
  mockOversize.stdout.write('x'.repeat(4097))
  mockOversize.emitter.emit('close', 0)
  assert.equal(await oversizePromise, 'failed')

  // Unexpected line in finish phase
  const mockBadFinish = createMockChild(undefined)
  const badFinishPromise = commitAdminPushTrackingRef(
    {
      repoRoot,
      ref: 'refs/remotes/origin/main',
      previousSha: PREV_SHA,
      sourceSha: NEXT_SHA,
      inspectPrepared: () => true,
    },
    { spawnProcess: () => mockBadFinish.child },
  )
  mockBadFinish.stdout.write('start: ok\nprepare: ok\nweird: ok\n')
  mockBadFinish.emitter.emit('close', 0)
  assert.equal(await badFinishPromise, 'failed')

  // Unexpected line in prepare phase + stdin error while not terminating
  const mockBadPrepare = createMockChild(undefined)
  const badPreparePromise = commitAdminPushTrackingRef(
    {
      repoRoot,
      ref: 'refs/remotes/origin/main',
      previousSha: PREV_SHA,
      sourceSha: NEXT_SHA,
      inspectPrepared: () => true,
    },
    { spawnProcess: () => mockBadPrepare.child },
  )
  mockBadPrepare.stdout.write('start: ok\nstart: ok\n')
  mockBadPrepare.emitter.emit('close', 0)
  assert.equal(await badPreparePromise, 'failed')

  const mockStdinErr = createMockChild(undefined)
  const stdinErrPromise = commitAdminPushTrackingRef(
    {
      repoRoot,
      ref: 'refs/remotes/origin/main',
      previousSha: PREV_SHA,
      sourceSha: NEXT_SHA,
      inspectPrepared: () => true,
    },
    { spawnProcess: () => mockStdinErr.child },
  )
  mockStdinErr.stdin.emit('error', new Error('broken pipe'))
  mockStdinErr.emitter.emit('close', 0)
  assert.equal(await stdinErrPromise, 'failed')

  // Timeout + SIGKILL escalation with pid defined (never closes)
  const mockTimeout = createMockChild(555_002)
  const timeoutPromise = commitAdminPushTrackingRef(
    {
      repoRoot,
      ref: 'refs/remotes/origin/main',
      previousSha: PREV_SHA,
      sourceSha: NEXT_SHA,
      inspectPrepared: () => true,
    },
    {
      spawnProcess: () => mockTimeout.child,
      timeoutMs: 10,
    },
  )
  assert.equal(await timeoutPromise, 'failed')
  assert.equal(mockTimeout.unrefCalls, 1)

  // Timeout + escalation with pid undefined
  const mockNoPid = createMockChild(undefined)
  const noPidPromise = commitAdminPushTrackingRef(
    {
      repoRoot,
      ref: 'refs/remotes/origin/main',
      previousSha: PREV_SHA,
      sourceSha: NEXT_SHA,
      inspectPrepared: () => true,
    },
    {
      spawnProcess: () => mockNoPid.child,
      timeoutMs: 10,
    },
  )
  assert.equal(await noPidPromise, 'failed')
  assert.equal(mockNoPid.unrefCalls, 1)
})
