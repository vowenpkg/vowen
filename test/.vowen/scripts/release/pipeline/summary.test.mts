import assert from 'node:assert/strict'
import test from 'node:test'

import {
  STAGE_DESCRIPTIONS,
  STATUS_STAGE_ORDER,
} from '../../../../../.vowen/scripts/release/pipeline/stages.mts'
import type {
  PipelineState,
  ReceiptStatus,
  StageReceipt,
} from '../../../../../.vowen/scripts/release/pipeline/state.mts'
import {
  formatStageMs,
  renderAwaitingVersion,
  renderRunRecap,
  renderStageLine,
  renderStatus,
} from '../../../../../.vowen/scripts/release/pipeline/summary.mts'

function makeReceipt(overrides: Partial<StageReceipt> = {}): StageReceipt {
  return {
    at: '2026-11-29T00:00:00.000Z',
    detail: 'checks green',
    dryRun: false,
    key: 'a'.repeat(40),
    status: 'passed',
    ...overrides,
  }
}

function makeState(overrides: Partial<PipelineState> = {}): PipelineState {
  return {
    packageName: 'vowen',
    stages: {},
    startedAt: '2026-11-29T00:00:00.000Z',
    version: 1,
    ...overrides,
  }
}

test('formatStageMs formats milliseconds, seconds, and minutes+seconds', () => {
  assert.equal(formatStageMs(0), '0ms')
  assert.equal(formatStageMs(42.6), '43ms')
  assert.equal(formatStageMs(999), '999ms')
  assert.equal(formatStageMs(1000), '1.0s')
  assert.equal(formatStageMs(12_340), '12.3s')
  assert.equal(formatStageMs(59_949), '59.9s')
  assert.equal(formatStageMs(60_000), '1m00s')
  assert.equal(formatStageMs(62_000), '1m02s')
  assert.equal(formatStageMs(95_000), '1m35s')
})

test('renderStageLine renders pending and receipt states with optional dry-run and timing', () => {
  const pending = renderStageLine('preflight', undefined)
  assert.equal(
    pending,
    `  [ ] ${'preflight'.padEnd(13)} pending — ${STAGE_DESCRIPTIONS.preflight}`,
  )

  assert.equal(
    renderStageLine(
      'exports',
      makeReceipt({
        at: '2026-11-29T01:02:03.000Z',
        detail: 'all exports ok',
        ms: 450,
        status: 'passed',
      }),
    ),
    `  [ok] ${'exports'.padEnd(13)} all exports ok (2026-11-29T01:02:03.000Z, took 450ms)`,
  )

  assert.equal(
    renderStageLine(
      'files',
      makeReceipt({
        detail: 'preview only',
        dryRun: true,
        status: 'deferred',
      }),
    ),
    `  [~ ] ${'files'.padEnd(13)} preview only [dry-run] (2026-11-29T00:00:00.000Z)`,
  )

  assert.equal(
    renderStageLine(
      'verify',
      makeReceipt({ detail: 'missing auth', status: 'blocked' }),
    ),
    `  [! ] ${'verify'.padEnd(13)} missing auth (2026-11-29T00:00:00.000Z)`,
  )

  assert.equal(
    renderStageLine('ci', makeReceipt({ detail: 'ci red', status: 'failed' })),
    `  [x ] ${'ci'.padEnd(13)} ci red (2026-11-29T00:00:00.000Z)`,
  )

  assert.equal(
    renderStageLine(
      'ci',
      makeReceipt({
        detail: 'unexpected',
        status: 'mystery' as unknown as ReceiptStatus,
      }),
    ),
    `  [? ] ${'ci'.padEnd(13)} unexpected (2026-11-29T00:00:00.000Z)`,
  )
})

test('renderStatus renders header with or without targetVersion and every canonical stage', () => {
  const unnamed = renderStatus(makeState())
  assert.match(
    unnamed,
    /^Release pipeline for vowen \(started 2026-11-29T00:00:00\.000Z\)/,
  )
  assert.match(
    unnamed,
    /Target version: NOT NAMED YET \(bump hard-stop pending\)/,
  )
  for (const stage of STATUS_STAGE_ORDER) {
    assert.ok(unnamed.includes(stage))
  }

  const named = renderStatus(
    makeState({
      stages: {
        preflight: makeReceipt({ detail: 'preflight passed' }),
      },
      targetVersion: '2.5.0',
    }),
  )
  assert.match(named, /Target version: 2\.5\.0 \(user-named\)/)
  assert.ok(named.includes('preflight passed'))
})

test('renderAwaitingVersion includes status table, currentVersion, and resume instructions', () => {
  const output = renderAwaitingVersion(makeState(), {
    currentVersion: '2.4.9',
  })
  assert.ok(output.includes('HARD STOP — awaiting the release version.'))
  assert.ok(output.includes('current version is 2.4.9.'))
  assert.ok(
    output.includes(
      'node .vowen/scripts/release/pipeline/run.mts --version X.Y.Z',
    ),
  )
  assert.ok(output.includes('`pnpm run publish:npm`'))
})

test('renderRunRecap lists ranStages and appends publish:npm note only after real passed verify', () => {
  const withoutVerify = renderRunRecap(
    makeState({
      stages: {
        preflight: makeReceipt({ detail: 'preflight ok' }),
        exports: makeReceipt({ detail: 'exports ok' }),
      },
    }),
    { ranStages: ['preflight', 'exports'] },
  )
  assert.ok(withoutVerify.startsWith('Run complete. Receipts:'))
  assert.ok(withoutVerify.includes('preflight ok'))
  assert.ok(withoutVerify.includes('exports ok'))
  assert.equal(withoutVerify.includes('Staged + verified.'), false)

  const dryVerify = renderRunRecap(
    makeState({
      stages: {
        verify: makeReceipt({ dryRun: true, status: 'passed' }),
      },
    }),
    { ranStages: ['verify'] },
  )
  assert.equal(dryVerify.includes('Staged + verified.'), false)

  const failedVerify = renderRunRecap(
    makeState({
      stages: {
        verify: makeReceipt({ dryRun: false, status: 'failed' }),
      },
    }),
    { ranStages: ['verify'] },
  )
  assert.equal(failedVerify.includes('Staged + verified.'), false)

  const realVerify = renderRunRecap(
    makeState({
      stages: {
        verify: makeReceipt({
          detail: 'sha1 verified',
          dryRun: false,
          status: 'passed',
        }),
      },
    }),
    { ranStages: ['verify'] },
  )
  assert.ok(realVerify.includes('sha1 verified'))
  assert.ok(
    realVerify.includes(
      'Staged + verified. Resume with `pnpm run publish:npm`;',
    ),
  )
})
