import assert from 'node:assert/strict'
import {
  existsSync,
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
  activeRunsDir,
  hasLivePeerActiveRun,
  pidIsAlive,
  readLiveActiveRunPids,
  registerActiveRun,
  unregisterActiveRun,
} from '../../../../.vowen/scripts/process/active-run-marker.mts'

test('activeRunsDir resolves under provided homeDir or os.homedir()', t => {
  const custom = path.join(os.tmpdir(), 'vowen-custom-home')
  assert.equal(
    activeRunsDir(custom),
    path.join(
      custom,
      '.claude',
      'hooks',
      'stale-process-sweeper',
      'active-runs',
    ),
  )

  const mockedHome = path.join(os.tmpdir(), 'vowen-mocked-home')
  t.mock.method(os, 'homedir', () => mockedHome)
  assert.equal(
    activeRunsDir(),
    path.join(
      mockedHome,
      '.claude',
      'hooks',
      'stale-process-sweeper',
      'active-runs',
    ),
  )
})

test('pidIsAlive validates pid bounds and checks process.kill(pid, 0)', t => {
  assert.equal(pidIsAlive(Number.NaN), false)
  assert.equal(pidIsAlive(Number.POSITIVE_INFINITY), false)
  assert.equal(pidIsAlive(0), false)
  assert.equal(pidIsAlive(1), false)
  assert.equal(pidIsAlive(-42), false)

  assert.equal(pidIsAlive(process.pid), true)

  t.mock.method(process, 'kill', (pid: number) => {
    if (pid === 424_242) {
      throw new Error('ESRCH')
    }
    return true
  })
  assert.equal(pidIsAlive(424_242), false)
  assert.equal(pidIsAlive(424_243), true)
})

test('registerActiveRun prunes dead markers, keeps live ones, and writes marker', t => {
  const homeDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-marker-reg-'))
  t.after(() => rmSync(homeDir, { recursive: true, force: true }))

  const dir = activeRunsDir(homeDir)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, '999998'), '', 'utf8')
  writeFileSync(path.join(dir, 'not-a-pid'), '', 'utf8')
  writeFileSync(path.join(dir, '55555'), '', 'utf8')

  t.mock.method(process, 'kill', (pid: number) => {
    if (pid === 55_555 || pid === process.pid) {
      return true
    }
    throw new Error('ESRCH')
  })

  registerActiveRun({ homeDir })

  assert.equal(existsSync(path.join(dir, '999998')), false)
  assert.equal(existsSync(path.join(dir, 'not-a-pid')), false)
  assert.equal(existsSync(path.join(dir, '55555')), true)
  assert.equal(existsSync(path.join(dir, String(process.pid))), true)
})

test('unregisterActiveRun removes existing marker and ignores missing marker', t => {
  const homeDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-marker-unreg-'))
  t.after(() => rmSync(homeDir, { recursive: true, force: true }))

  const dir = activeRunsDir(homeDir)
  registerActiveRun({ homeDir, pid: 77_777 })
  assert.equal(existsSync(path.join(dir, '77777')), true)

  unregisterActiveRun({ homeDir, pid: 77_777 })
  assert.equal(existsSync(path.join(dir, '77777')), false)

  // Missing marker is a no-op (also covers default process.pid path)
  unregisterActiveRun({ homeDir })
  assert.equal(existsSync(path.join(dir, String(process.pid))), false)
})

test('hasLivePeerActiveRun and readLiveActiveRunPids distinguish self, dead, and live peers', t => {
  const homeDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-marker-peer-'))
  t.after(() => rmSync(homeDir, { recursive: true, force: true }))

  assert.equal(hasLivePeerActiveRun({ homeDir }), false)
  assert.deepEqual(readLiveActiveRunPids({ homeDir }), new Set())
  assert.deepEqual(readLiveActiveRunPids(), new Set(readLiveActiveRunPids()))

  const dir = activeRunsDir(homeDir)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, String(process.pid)), '', 'utf8')
  writeFileSync(path.join(dir, '888888'), '', 'utf8')
  writeFileSync(path.join(dir, 'garbage'), '', 'utf8')

  t.mock.method(process, 'kill', (pid: number) => {
    if (pid === process.pid || pid === 66_666) {
      return true
    }
    throw new Error('ESRCH')
  })

  // Only self is alive -> false
  assert.equal(hasLivePeerActiveRun({ homeDir }), false)
  assert.deepEqual(readLiveActiveRunPids({ homeDir }), new Set([process.pid]))

  // Add a live peer
  writeFileSync(path.join(dir, '66666'), '', 'utf8')
  assert.equal(hasLivePeerActiveRun({ homeDir }), true)
  assert.deepEqual(
    readLiveActiveRunPids({ homeDir }),
    new Set([process.pid, 66_666]),
  )
})
