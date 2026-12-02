import test from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { runCheck } from '../../packages/pasta/src/run-check.cjs'

test('check runner preserves arguments and propagates child outcomes', t => {
  const previousExitCode = process.exitCode
  t.after(() => {
    process.exitCode = previousExitCode
  })
  let outcome: { status?: number | null; signal?: string; error?: Error } = {
    status: 7,
  }
  const calls: unknown[][] = []
  t.mock.method(childProcess, 'spawnSync', (...args: unknown[]) => {
    calls.push(args)
    return outcome
  })
  const signals: unknown[][] = []
  t.mock.method(process, 'kill', (...args: unknown[]) => {
    signals.push(args)
    return true
  })
  assert.throws(() => runCheck([]))
  assert.deepEqual(calls, [])
  runCheck(['check with spaces.mjs', 'a; echo no', '--flag'])
  assert.equal(process.exitCode, 7)
  assert.deepEqual(calls[0], [
    process.execPath,
    ['--', 'check with spaces.mjs', 'a; echo no', '--flag'],
    { stdio: 'inherit', shell: false },
  ])
  outcome = { status: null }
  runCheck(['check.mjs'])
  assert.equal(process.exitCode, 1)
  outcome = { signal: 'SIGTERM' }
  runCheck(['check.mjs'])
  assert.deepEqual(signals, [[process.pid, 'SIGTERM']])
  const error = new Error('cannot start child')
  outcome = { error }
  assert.throws(
    () => runCheck(['check.mjs']),
    actual => actual === error,
  )
})
