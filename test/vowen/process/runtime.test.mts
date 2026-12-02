import assert from 'node:assert/strict'
import test from 'node:test'

import {
  getAbortController,
  getAbortSignal,
} from '../../../.vowen/scripts/process/abort.mts'
import {
  createBackoff,
  sleep,
} from '../../../.vowen/scripts/process/backoff.mts'
import {
  budgetFor,
  DURATION_BUDGETS,
  timeoutHintFor,
} from '../../../.vowen/scripts/process/duration-budgets.mts'
import {
  abortScript,
  renderScriptResult,
  ScriptExit,
} from '../../../.vowen/scripts/process/script-result.mts'

test('backoff waits at increasing capped delays and resets after progress', async () => {
  const waits: number[] = []
  const backoff = createBackoff(5, {
    factor: 3,
    maxMs: 20,
    sleeper: async ms => {
      waits.push(ms)
    },
  })
  assert.equal(backoff.currentMs(), 5)
  await backoff.wait()
  assert.equal(backoff.currentMs(), 15)
  await backoff.wait()
  assert.equal(backoff.currentMs(), 20)
  await backoff.wait()
  assert.equal(backoff.currentMs(), 20)
  backoff.reset()
  assert.equal(backoff.currentMs(), 5)
  assert.deepEqual(waits, [5, 15, 20])
})

test('backoff defaults to doubling and surfaces sleeper failures', async () => {
  const backoff = createBackoff(7, { sleeper: async () => undefined })
  await backoff.wait()
  assert.equal(backoff.currentMs(), 14)
  const failure = createBackoff(1, {
    sleeper: async () => {
      throw new Error('sleep failed')
    },
  })
  await assert.rejects(failure.wait(), /sleep failed/u)
  assert.equal(failure.currentMs(), 1)
})

test('backoff sleep helper resolves for a zero-delay wait', async () => {
  await sleep(0)
})

test('abort helpers return one process-scoped controller and signal', () => {
  const controller = getAbortController()
  assert.equal(getAbortController(), controller)
  assert.equal(getAbortSignal(), controller.signal)
  assert.equal(getAbortSignal(), controller.signal)
  assert.equal(controller.signal.aborted, false)
})

test('duration budget selects the first matching measured command', () => {
  assert.equal(budgetFor('pnpm run preflight'), DURATION_BUDGETS[2])
  assert.equal(budgetFor('pnpm run test'), DURATION_BUDGETS[0])
  assert.equal(
    budgetFor('pnpm test test/vowen/foo.test.mts'),
    DURATION_BUDGETS[6],
  )
  assert.equal(budgetFor('node scripts/echo.mts'), undefined)
})

test('duration timeout hint appears only when the planned timeout is too short', () => {
  assert.equal(timeoutHintFor('pnpm run test', 600_000), undefined)
  assert.equal(timeoutHintFor('node scripts/echo.mts', 1), undefined)
  const hint = timeoutHintFor('pnpm run test', 60_000)
  assert.match(hint!, /usually needs ~600s/u)
  assert.match(hint!, /set to time out at 60s/u)
  assert.match(hint!, /timeout 600000/u)
})

test('script result renderer preserves optional fields and validates exit codes', () => {
  assert.equal(
    renderScriptResult({ exitCode: 0 }),
    JSON.stringify({ ok: true, exitCode: 0 }),
  )
  assert.deepEqual(
    JSON.parse(
      renderScriptResult({ exitCode: 2, data: { count: 1 }, error: 'failed' }),
    ),
    { ok: false, exitCode: 2, data: { count: 1 }, error: 'failed' },
  )
  for (const exitCode of [-1, 256, 1.5, NaN]) {
    assert.throws(() => renderScriptResult({ exitCode }), /integer exit code/u)
  }
})

test('script exits validate nonzero codes and expose a stable error name', () => {
  const exit = new ScriptExit(3)
  assert.equal(exit.name, 'ScriptExit')
  assert.equal(exit.exitCode, 3)
  assert.match(exit.message, /exit code 3/u)
  for (const exitCode of [0, -1, 256, 2.5]) {
    assert.throws(() => new ScriptExit(exitCode), /integer exit code/u)
  }
  assert.throws(
    () => abortScript(4),
    error => {
      assert.ok(error instanceof ScriptExit)
      assert.equal(error.exitCode, 4)
      return true
    },
  )
})
