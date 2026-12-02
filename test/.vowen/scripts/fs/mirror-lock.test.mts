import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  liftMirrorLock,
  liftMirrorLockSync,
  lockFileReadonlySync,
  withMirrorLockLifted,
  withMirrorLockLiftedSync,
  writeThroughMirrorLock,
} from '../../../../.vowen/scripts/fs/mirror-lock.mts'

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('liftMirrorLock ignores missing path, unlocks single file, and unlocks directory tree', async t => {
  const dir = makeTempDir(t, 'mirror-lock-async-')

  await liftMirrorLock(path.join(dir, 'missing.txt'))

  const singleFile = path.join(dir, 'single.txt')
  writeFileSync(singleFile, 'hello')
  chmodSync(singleFile, 0o444)
  await liftMirrorLock(singleFile)
  assert.notEqual(statSync(singleFile).mode & 0o200, 0)

  const treeDir = path.join(dir, 'tree')
  const nestedDir = path.join(treeDir, 'sub')
  mkdirSync(nestedDir, { recursive: true })
  const nestedFile = path.join(nestedDir, 'nested.txt')
  writeFileSync(nestedFile, 'nested')
  symlinkSync(nestedFile, path.join(treeDir, 'link.txt'))
  chmodSync(nestedFile, 0o444)
  chmodSync(nestedDir, 0o555)
  chmodSync(treeDir, 0o555)

  await liftMirrorLock(treeDir)
  assert.notEqual(statSync(treeDir).mode & 0o200, 0)
  assert.notEqual(statSync(nestedDir).mode & 0o200, 0)
  assert.notEqual(statSync(nestedFile).mode & 0o200, 0)
})

test('withMirrorLockLifted handles missing, writable, locked success, and locked error', async t => {
  const dir = makeTempDir(t, 'mirror-lock-with-')

  const missing = path.join(dir, 'missing.txt')
  const missingResult = await withMirrorLockLifted(missing, async () => 'ok')
  assert.equal(missingResult, 'ok')

  const writable = path.join(dir, 'writable.txt')
  writeFileSync(writable, 'init')
  chmodSync(writable, 0o644)
  await withMirrorLockLifted(writable, async () => {
    writeFileSync(writable, 'updated')
  })
  assert.equal(readFileSync(writable, 'utf8'), 'updated')
  assert.equal(statSync(writable).mode & 0o777, 0o644)

  const locked = path.join(dir, 'locked.txt')
  writeFileSync(locked, 'v1')
  chmodSync(locked, 0o444)
  const val = await withMirrorLockLifted(locked, async () => {
    writeFileSync(locked, 'v2')
    return 42
  })
  assert.equal(val, 42)
  assert.equal(readFileSync(locked, 'utf8'), 'v2')
  assert.equal(statSync(locked).mode & 0o777, 0o444)

  await assert.rejects(
    withMirrorLockLifted(locked, async () => {
      throw new Error('boom')
    }),
    /boom/,
  )
  assert.equal(statSync(locked).mode & 0o777, 0o444)
})

test('liftMirrorLockSync and lockFileReadonlySync manage sync lock states', t => {
  const dir = makeTempDir(t, 'mirror-lock-sync-')

  const missing = path.join(dir, 'missing.txt')
  liftMirrorLockSync(missing)
  lockFileReadonlySync(missing)

  const nonExec = path.join(dir, 'plain.txt')
  writeFileSync(nonExec, 'plain')
  chmodSync(nonExec, 0o644)
  liftMirrorLockSync(nonExec)
  assert.equal(statSync(nonExec).mode & 0o777, 0o644)
  lockFileReadonlySync(nonExec)
  assert.equal(statSync(nonExec).mode & 0o777, 0o444)
  liftMirrorLockSync(nonExec)
  assert.equal(statSync(nonExec).mode & 0o777, 0o644)

  const execFile = path.join(dir, 'hook.sh')
  writeFileSync(execFile, '#!/bin/sh\n')
  chmodSync(execFile, 0o755)
  lockFileReadonlySync(execFile)
  assert.equal(statSync(execFile).mode & 0o777, 0o555)
  liftMirrorLockSync(execFile)
  assert.equal(statSync(execFile).mode & 0o777, 0o755)
})

test('writeThroughMirrorLock writes through locked and missing files', t => {
  const dir = makeTempDir(t, 'mirror-lock-write-')

  const newFile = path.join(dir, 'new.txt')
  writeThroughMirrorLock(newFile, 'created')
  assert.equal(readFileSync(newFile, 'utf8'), 'created')

  chmodSync(newFile, 0o444)
  writeThroughMirrorLock(newFile, Buffer.from('updated'))
  assert.equal(readFileSync(newFile, 'utf8'), 'updated')
  assert.equal(statSync(newFile).mode & 0o777, 0o444)
})

test('withMirrorLockLiftedSync covers retryWhen, EACCES retry, and non-EACCES rethrow', t => {
  const dir = makeTempDir(t, 'mirror-lock-with-sync-')

  const file = path.join(dir, 'target.txt')
  writeFileSync(file, 'start')
  chmodSync(file, 0o444)

  let noRetryCalls = 0
  const noRetry = withMirrorLockLiftedSync(
    file,
    () => {
      noRetryCalls += 1
      return 'done'
    },
    { retryWhen: () => false },
  )
  assert.equal(noRetry, 'done')
  assert.equal(noRetryCalls, 1)
  assert.equal(statSync(file).mode & 0o777, 0o444)

  let retryCalls = 0
  const retried = withMirrorLockLiftedSync(
    file,
    () => {
      retryCalls += 1
      if (retryCalls === 1) {
        chmodSync(file, 0o444)
        return { ok: false }
      }
      writeFileSync(file, 'retried')
      return { ok: true }
    },
    { retryWhen: res => !res.ok },
  )
  assert.deepEqual(retried, { ok: true })
  assert.equal(retryCalls, 2)
  assert.equal(readFileSync(file, 'utf8'), 'retried')
  assert.equal(statSync(file).mode & 0o777, 0o444)

  let eaccesCalls = 0
  const eaccesResult = withMirrorLockLiftedSync(file, () => {
    eaccesCalls += 1
    if (eaccesCalls === 1) {
      chmodSync(file, 0o444)
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
    }
    writeFileSync(file, 'after-eacces')
    return 'recovered'
  })
  assert.equal(eaccesResult, 'recovered')
  assert.equal(eaccesCalls, 2)
  assert.equal(readFileSync(file, 'utf8'), 'after-eacces')
  assert.equal(statSync(file).mode & 0o777, 0o444)

  assert.throws(
    () =>
      withMirrorLockLiftedSync(file, () => {
        throw new Error('non-eacces')
      }),
    /non-eacces/,
  )
  assert.equal(statSync(file).mode & 0o777, 0o444)
})
