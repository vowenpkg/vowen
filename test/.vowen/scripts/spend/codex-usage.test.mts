import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { CODEX_HOME } from '../../../../.vowen/scripts/paths.mts'
import {
  ROLLOUT_SCAN_LIMIT,
  TAIL_READ_BYTES,
  codexSessionsDir,
  lastRateLimitIn,
  readCodexRateLimit,
  remainingFromRateLimit,
} from '../../../../.vowen/scripts/spend/codex-usage.mts'

function makeTempSessions(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-codex-usage-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('remainingFromRateLimit clamps percentage remaining between 0 and 1', () => {
  assert.equal(
    remainingFromRateLimit({
      planType: undefined,
      resetsAtMs: undefined,
      usedPercent: 0,
      windowMinutes: 300,
    }),
    1,
  )
  assert.equal(
    remainingFromRateLimit({
      planType: 'pro',
      resetsAtMs: 1_700_000_000_000,
      usedPercent: 25,
      windowMinutes: 300,
    }),
    0.75,
  )
  assert.equal(
    remainingFromRateLimit({
      planType: undefined,
      resetsAtMs: undefined,
      usedPercent: 140,
      windowMinutes: undefined,
    }),
    0,
  )
  assert.equal(
    remainingFromRateLimit({
      planType: undefined,
      resetsAtMs: undefined,
      usedPercent: -15,
      windowMinutes: undefined,
    }),
    1,
  )
})

test('codexSessionsDir resolves explicit home and default CODEX_HOME', () => {
  assert.equal(
    codexSessionsDir('/tmp/custom-codex'),
    path.join('/tmp/custom-codex', 'sessions'),
  )
  assert.equal(codexSessionsDir(), path.join(CODEX_HOME, 'sessions'))
})

test('lastRateLimitIn parses the newest rate_limits record and prefers shortest window', () => {
  assert.equal(lastRateLimitIn('{"type":"session_meta"}\n'), undefined)
  assert.equal(
    lastRateLimitIn('{"rate_limits":{"primary":null,"secondary":null}}'),
    undefined,
  )
  assert.equal(
    lastRateLimitIn('{"rate_limits":{"primary":{"window_minutes":300}}}'),
    undefined,
  )

  const multi = [
    JSON.stringify({
      rate_limits: {
        plan_type: 'plus',
        primary: { used_percent: 90, window_minutes: 300, resets_at: 1000 },
      },
    }),
    JSON.stringify({
      rate_limits: {
        plan_type: 'pro',
        primary: {
          used_percent: 12.5,
          window_minutes: 10_080,
          resets_at: 2000,
        },
        secondary: { used_percent: 40, window_minutes: 300, resets_at: 1500 },
      },
    }),
  ].join('\n')

  assert.deepEqual(lastRateLimitIn(multi), {
    planType: 'pro',
    resetsAtMs: 1_500_000,
    usedPercent: 40,
    windowMinutes: 300,
  })

  // Missing optional window_minutes, resets_at, and plan_type falls back cleanly.
  const minimal = JSON.stringify({
    rate_limits: {
      primary: { used_percent: 55 },
    },
  })
  assert.deepEqual(lastRateLimitIn(minimal), {
    planType: undefined,
    resetsAtMs: undefined,
    usedPercent: 55,
    windowMinutes: undefined,
  })

  // When primary lacks window_minutes (>300 chars from secondary), secondary's finite window wins.
  const pad = ' '.repeat(320)
  const primaryUnbounded = `{"rate_limits":{"primary":{"used_percent":55},${pad}"secondary":{"used_percent":10,"window_minutes":60}}}`
  assert.deepEqual(lastRateLimitIn(primaryUnbounded), {
    planType: undefined,
    resetsAtMs: undefined,
    usedPercent: 10,
    windowMinutes: 60,
  })

  // Also cover second window missing windowMinutes when both are present.
  const secondaryUnbounded = `{"rate_limits":{"primary":{"used_percent":15,"window_minutes":60},${pad}"secondary":{"used_percent":5}}}`
  assert.deepEqual(lastRateLimitIn(secondaryUnbounded), {
    planType: undefined,
    resetsAtMs: undefined,
    usedPercent: 15,
    windowMinutes: 60,
  })
})

test('readCodexRateLimit walks newest rollouts, skips malformed entries, and handles tail reads', t => {
  const dir = makeTempSessions(t)
  const sessions = path.join(dir, 'sessions')

  // Missing sessions directory returns undefined.
  assert.equal(readCodexRateLimit(sessions), undefined)

  // Non-year folders, files at year/month/day levels, and unreadable rollout directories are skipped.
  mkdirSync(path.join(sessions, 'misc'), { recursive: true })
  writeFileSync(path.join(sessions, '2027'), 'not-a-dir')
  mkdirSync(path.join(sessions, '2026', '11'), { recursive: true })
  writeFileSync(path.join(sessions, '2026', '12'), 'not-a-dir')
  mkdirSync(path.join(sessions, '2026', '11', '28'), { recursive: true })
  writeFileSync(path.join(sessions, '2026', '11', '29'), 'not-a-dir')

  const dayDir = path.join(sessions, '2026', '11', '28')
  writeFileSync(path.join(dayDir, 'notes.txt'), 'ignore')
  // A directory named rollout-*.jsonl causes readSync/openSync to fail safely.
  mkdirSync(path.join(dayDir, 'rollout-99-unreadable.jsonl'))
  // Newest valid rollout without rate_limits is skipped in favor of older valid rollout.
  writeFileSync(path.join(dayDir, 'rollout-02-empty.jsonl'), '{"msg":"hi"}\n')
  writeFileSync(
    path.join(dayDir, 'rollout-01-valid.jsonl'),
    `${JSON.stringify({
      rate_limits: {
        plan_type: 'pro',
        primary: {
          used_percent: 33,
          window_minutes: 300,
          resets_at: 1_700_000_000,
        },
      },
    })}\n`,
  )

  assert.deepEqual(readCodexRateLimit(sessions), {
    planType: 'pro',
    resetsAtMs: 1_700_000_000_000,
    usedPercent: 33,
    windowMinutes: 300,
  })

  // Large file (> TAIL_READ_BYTES) reads only the tail window.
  const largeDir = makeTempSessions(t)
  const largeDay = path.join(largeDir, '2026', '11', '29')
  mkdirSync(largeDay, { recursive: true })
  const headRecord = `${JSON.stringify({
    rate_limits: {
      plan_type: 'plus',
      primary: { used_percent: 99, window_minutes: 60, resets_at: 100 },
    },
  })}\n`
  const padding = 'x'.repeat(TAIL_READ_BYTES + 1024)
  writeFileSync(
    path.join(largeDay, 'rollout-01-large.jsonl'),
    `${headRecord}${padding}\n`,
  )
  assert.equal(readCodexRateLimit(largeDir), undefined)

  // Bound scan to ROLLOUT_SCAN_LIMIT newest files.
  const boundedDir = makeTempSessions(t)
  const boundedDay = path.join(boundedDir, '2026', '11', '29')
  mkdirSync(boundedDay, { recursive: true })
  writeFileSync(
    path.join(boundedDay, 'rollout-00-old.jsonl'),
    `${JSON.stringify({
      rate_limits: {
        plan_type: 'pro',
        primary: { used_percent: 10, window_minutes: 300, resets_at: 100 },
      },
    })}\n`,
  )
  for (let i = 1; i <= ROLLOUT_SCAN_LIMIT; i += 1) {
    writeFileSync(
      path.join(boundedDay, `rollout-0${i}-idle.jsonl`),
      '{"type":"idle"}\n',
    )
  }
  assert.equal(readCodexRateLimit(boundedDir), undefined)

  // Default argument exercises codexSessionsDir() safely under an isolated CODEX_HOME or empty check.
  const emptySessions = path.join(makeTempSessions(t), 'empty-sessions')
  mkdirSync(emptySessions, { recursive: true })
  assert.equal(readCodexRateLimit(emptySessions), undefined)
})

test('readCodexRateLimit supports default argument without throwing', () => {
  const result = readCodexRateLimit()
  assert.ok(result === undefined || typeof result.usedPercent === 'number')
})
