import assert from 'node:assert/strict'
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
import test from 'node:test'

import {
  isPathCommand,
  isSpawnError,
  spawn,
  spawnSync,
  spawnSyncSanitized,
} from '../../../../.vowen/scripts/process/child-process.mts'

test('isSpawnError classifies Error instances with code, errno, or string syscall', () => {
  assert.equal(isSpawnError('not-an-error'), false)
  assert.equal(isSpawnError(null), false)
  assert.equal(isSpawnError({ code: 'ENOENT' }), false)
  assert.equal(isSpawnError(new Error('plain')), false)
  assert.equal(
    isSpawnError(Object.assign(new Error('code'), { code: 'ENOENT' })),
    true,
  )
  assert.equal(
    isSpawnError(
      Object.assign(new Error('errno'), { code: undefined, errno: -2 }),
    ),
    true,
  )
  assert.equal(
    isSpawnError(Object.assign(new Error('syscall'), { syscall: 'spawn' })),
    true,
  )
  assert.equal(
    isSpawnError(Object.assign(new Error('bad-syscall'), { syscall: 123 })),
    false,
  )
})

test('isPathCommand detects absolute, forward-slash, and backslash paths', () => {
  assert.equal(isPathCommand('/usr/bin/env'), true)
  assert.equal(isPathCommand('./tool'), true)
  assert.equal(isPathCommand('dir/tool'), true)
  assert.equal(isPathCommand('dir\\tool'), true)
  assert.equal(isPathCommand('cargo'), false)
})

test('spawn handles pipe, buffer output, throws, error event, and timeout', async () => {
  // Buffer output with stdioString: false
  const bufResult = await spawn(
    process.execPath,
    ['-e', 'process.stdout.write("hi"); process.stderr.write("lo")'],
    { stdio: 'pipe', stdioString: false },
  )
  assert.equal(bufResult.code, 0)
  assert.equal(bufResult.signal, null)
  assert.ok(Buffer.isBuffer(bufResult.stdout))
  assert.ok(Buffer.isBuffer(bufResult.stderr))
  assert.equal(bufResult.stdout.toString('utf8'), 'hi')
  assert.equal(bufResult.stderr.toString('utf8'), 'lo')

  // Non-zero exit with throws: false
  const nonZero = await spawn(process.execPath, ['-e', 'process.exit(5)'], {
    stdio: 'ignore',
    throws: false,
  })
  assert.equal(nonZero.code, 5)
  assert.equal(nonZero.stdout, '')
  assert.equal(nonZero.stderr, '')

  // Non-zero exit rejects by default
  await assert.rejects(
    spawn(process.execPath, ['-e', 'process.exit(4)'], { stdio: 'ignore' }),
    (err: Error & { code?: number }) => {
      assert.match(err.message, /Command failed/)
      assert.equal(err.code, 4)
      return true
    },
  )

  // Spawn error with default args and options
  await assert.rejects(spawn('nonexistent-vowen-binary-xyz-12345'))

  // Timeout kills long-running child with SIGTERM and clears timer cleanly
  const timedOut = await spawn(
    process.execPath,
    ['-e', 'setTimeout(() => {}, 5000)'],
    { stdio: 'ignore', throws: false, timeout: 40 },
  )
  assert.equal(timedOut.signal, 'SIGTERM')
})

test('spawnSync respects stdioString, encoding, and defaults', () => {
  const defaultMissing = spawnSync('nonexistent-vowen-binary-xyz-12345')
  assert.equal(defaultMissing.status, null)
  assert.ok(defaultMissing.error)

  const strResult = spawnSync(
    process.execPath,
    ['-e', 'process.stdout.write("abc")'],
    { stdioString: true },
  )
  assert.equal(strResult.status, 0)
  assert.equal(strResult.stdout, 'abc')

  const rawResult = spawnSync(
    process.execPath,
    ['-e', 'process.stdout.write("abc")'],
    { stdioString: false },
  )
  assert.equal(rawResult.status, 0)
  assert.ok(Buffer.isBuffer(rawResult.stdout))
  assert.deepEqual(rawResult.stdout, Buffer.from('abc'))

  const explicitEncoding = spawnSync(
    process.execPath,
    ['-e', 'process.stdout.write("abc")'],
    { encoding: 'buffer' },
  )
  assert.ok(Buffer.isBuffer(explicitEncoding.stdout))
})

test('spawnSyncSanitized resolves trusted PATH binaries, blocks cwd binaries, and passes path commands through', t => {
  // Path command delegates to spawnSync
  const direct = spawnSyncSanitized(process.execPath, [
    '-e',
    'process.stdout.write("direct")',
  ])
  assert.equal(direct.status, 0)
  assert.equal(direct.stdout, 'direct')

  // Default args/options for missing bare command
  const missingBare = spawnSyncSanitized('nonexistent-vowen-binary-xyz-12345')
  assert.equal(missingBare.status, null)
  assert.ok(missingBare.error)

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-sanitized-spawn-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const untrustedRoot = path.join(tmp, 'repo')
  const untrustedBin = path.join(untrustedRoot, 'node_modules', '.bin')
  const trustedBin = path.join(tmp, 'trusted-bin')
  mkdirSync(untrustedBin, { recursive: true })
  mkdirSync(trustedBin, { recursive: true })

  const untrustedTool = path.join(untrustedBin, 'vowen-test-tool')
  writeFileSync(untrustedTool, '#!/bin/sh\necho untrusted\n', 'utf8')
  chmodSync(untrustedTool, 0o755)

  const blocked = spawnSyncSanitized('vowen-test-tool', [], {
    cwd: untrustedRoot,
    env: { PATH: untrustedBin },
    stdioString: false,
  })
  assert.equal(blocked.status, null)
  assert.equal(
    (blocked.error as NodeJS.ErrnoException | undefined)?.code,
    'ENOENT',
  )

  const trustedTool = path.join(trustedBin, 'vowen-test-tool')
  writeFileSync(trustedTool, '#!/bin/sh\nprintf trusted\n', 'utf8')
  chmodSync(trustedTool, 0o755)

  const allowed = spawnSyncSanitized('vowen-test-tool', [], {
    cwd: untrustedRoot,
    env: { PATH: [untrustedBin, trustedBin].join(path.delimiter) },
    stdioString: true,
  })
  assert.equal(allowed.status, 0)
  assert.equal(allowed.stdout, 'trusted')

  const allowedBuf = spawnSyncSanitized('vowen-test-tool', [], {
    cwd: untrustedRoot,
    env: { PATH: trustedBin },
    stdioString: false,
  })
  assert.equal(allowedBuf.status, 0)
  assert.ok(Buffer.isBuffer(allowedBuf.stdout))
  assert.deepEqual(allowedBuf.stdout, Buffer.from('trusted'))
})
