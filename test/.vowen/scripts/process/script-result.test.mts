import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ScriptExit,
  abortScript,
  renderScriptResult,
} from '../../../../.vowen/scripts/process/script-result.mts'

test('renderScriptResult serializes valid results and omits undefined optional fields', () => {
  assert.deepEqual(JSON.parse(renderScriptResult({ exitCode: 0 })), {
    ok: true,
    exitCode: 0,
  })

  assert.deepEqual(
    JSON.parse(
      renderScriptResult({
        exitCode: 0,
        data: { count: 0, ok: false },
      }),
    ),
    {
      ok: true,
      exitCode: 0,
      data: { count: 0, ok: false },
    },
  )

  assert.deepEqual(
    JSON.parse(
      renderScriptResult({
        exitCode: 255,
        data: null,
        error: 'failed',
      }),
    ),
    {
      ok: false,
      exitCode: 255,
      data: null,
      error: 'failed',
    },
  )
})

test('renderScriptResult rejects invalid exit codes', () => {
  for (const exitCode of [-1, 256, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => renderScriptResult({ exitCode }),
      /Script result requires an integer exit code between 0 and 255\./,
    )
  }
})

test('ScriptExit validates non-zero exit codes and formats error metadata', () => {
  const err = new ScriptExit(2)
  assert.ok(err instanceof Error)
  assert.ok(err instanceof ScriptExit)
  assert.equal(err.name, 'ScriptExit')
  assert.equal(err.exitCode, 2)
  assert.equal(
    err.message,
    'Script stopped with exit code 2. Review the preceding diagnostic and retry.',
  )

  const maxErr = new ScriptExit(255)
  assert.equal(maxErr.exitCode, 255)

  for (const exitCode of [0, -1, 256, 2.5, Number.NaN]) {
    assert.throws(
      () => new ScriptExit(exitCode),
      /Script abort requires an integer exit code between 1 and 255\./,
    )
  }
})

test('abortScript throws ScriptExit for valid codes and propagates validation error', () => {
  assert.throws(
    () => abortScript(7),
    (err: unknown) =>
      err instanceof ScriptExit &&
      err.exitCode === 7 &&
      err.name === 'ScriptExit',
  )

  assert.throws(
    () => abortScript(0),
    /Script abort requires an integer exit code between 1 and 255\./,
  )
})
