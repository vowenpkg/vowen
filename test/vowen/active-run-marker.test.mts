import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
} from '../../.vowen/scripts/process/active-run-marker.mts'

function temporaryHome(t: test.TestContext): string {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-active-runs-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return home
}

test('active marker directory is rooted under the supplied home', t => {
  const home = temporaryHome(t)
  assert.equal(
    activeRunsDir(home),
    path.join(home, '.claude/hooks/stale-process-sweeper/active-runs'),
  )
})

test('pid liveness rejects invalid and nonexistent pids and accepts this process', () => {
  assert.equal(pidIsAlive(NaN), false)
  assert.equal(pidIsAlive(1), false)
  assert.equal(pidIsAlive(999_999_999), false)
  assert.equal(pidIsAlive(process.pid), true)
})

test('register prunes dead markers and unregister removes the current marker', t => {
  const home = temporaryHome(t)
  const directory = activeRunsDir(home)
  mkdirSync(directory, { recursive: true })
  const stale = path.join(directory, '999999999')
  writeFileSync(stale, '')
  registerActiveRun({ homeDir: home, pid: process.pid })
  assert.equal(existsSync(stale), false)
  assert.equal(existsSync(path.join(directory, String(process.pid))), true)
  unregisterActiveRun({ homeDir: home, pid: process.pid })
  assert.equal(existsSync(path.join(directory, String(process.pid))), false)
  unregisterActiveRun({ homeDir: home, pid: process.pid })
})

test('live peer checks ignore self and report registered live children', async t => {
  const home = temporaryHome(t)
  assert.equal(hasLivePeerActiveRun({ homeDir: home }), false)
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
  })
  t.after(() => child.kill())
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve)
    child.once('error', reject)
  })
  const childPid = child.pid!
  registerActiveRun({ homeDir: home, pid: childPid })
  assert.equal(hasLivePeerActiveRun({ homeDir: home, pid: process.pid }), true)
  assert.equal(hasLivePeerActiveRun({ homeDir: home, pid: childPid }), false)
  assert.deepEqual(
    readLiveActiveRunPids({ homeDir: home }),
    new Set([childPid]),
  )
  unregisterActiveRun({ homeDir: home, pid: childPid })
  child.kill()
})

test('live pid reader returns empty for a missing directory and filters stale names', t => {
  const home = temporaryHome(t)
  assert.deepEqual(readLiveActiveRunPids({ homeDir: home }), new Set())
  const directory = activeRunsDir(home)
  mkdirSync(directory, { recursive: true })
  writeFileSync(path.join(directory, 'not-a-pid'), '')
  writeFileSync(path.join(directory, '999999999'), '')
  writeFileSync(path.join(directory, String(process.pid)), '')
  assert.deepEqual(
    readLiveActiveRunPids({ homeDir: home }),
    new Set([process.pid]),
  )
  assert.deepEqual(readdirSync(directory).length, 3)
})
