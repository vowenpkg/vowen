import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import {
  coveragePhaseTimings,
  measureCoveragePhase,
  reportCoverageSuiteTiming,
  startCoveragePhase,
} from '../../../../.vowen/scripts/cover/phases.mts'

function withDebugEnabled(t: test.TestContext): string[] {
  const previous = process.env['SOCKET_DEBUG']
  process.env['SOCKET_DEBUG'] = 'vowen:cover'
  const logged: string[] = []
  t.mock.method(console, 'info', (...args: unknown[]) => {
    logged.push(args.map(String).join(' '))
  })
  t.after(() => {
    if (previous === undefined) {
      delete process.env['SOCKET_DEBUG']
    } else {
      process.env['SOCKET_DEBUG'] = previous
    }
  })
  return logged
}

test('reportCoverageSuiteTiming strips ANSI and logs matching vitest summary lines', t => {
  const logged = withDebugEnabled(t)
  const sample = [
    '\u001b[32m ✓ \u001b[39mtest/sample.test.mts (2 tests) 10ms',
    '\u001b[1m Test Files \u001b[22m 2 passed (2)\r',
    '      Tests  4 passed (4)',
    '   Duration  123ms (transform 10ms)',
    ' unrelated line',
  ].join('\n')

  reportCoverageSuiteTiming(sample)

  assert.equal(logged.length, 3)
  assert.match(logged[0]!, /\[cover:vitest\] Test Files\s+2 passed \(2\)/)
  assert.match(logged[1]!, /\[cover:vitest\] Tests\s+4 passed \(4\)/)
  assert.match(logged[2]!, /\[cover:vitest\] Duration\s+123ms/)
})

test('startCoveragePhase and measureCoveragePhase record timings on success and failure', async t => {
  const logged = withDebugEnabled(t)
  const initialCount = coveragePhaseTimings().length

  const finishManual = startCoveragePhase('manual-phase')
  finishManual()
  assert.equal(coveragePhaseTimings().length, initialCount + 1)
  const manualEntry = coveragePhaseTimings().at(-1)
  assert.equal(manualEntry?.name, 'manual-phase')
  assert.equal(typeof manualEntry?.wallMs, 'number')

  const result = await measureCoveragePhase('async-success', async () => 'ok')
  assert.equal(result, 'ok')
  assert.equal(coveragePhaseTimings().length, initialCount + 2)
  assert.equal(coveragePhaseTimings().at(-1)?.name, 'async-success')

  await assert.rejects(
    measureCoveragePhase('async-failure', async () => {
      throw new Error('boom')
    }),
    /boom/,
  )
  assert.equal(coveragePhaseTimings().length, initialCount + 3)
  assert.equal(coveragePhaseTimings().at(-1)?.name, 'async-failure')

  assert.ok(
    logged.some(line => line.includes('[cover:phase] manual-phase started')),
  )
  assert.ok(
    logged.some(line =>
      line.includes('[cover:phase] async-failure finished wallMs='),
    ),
  )
})
