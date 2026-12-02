import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  clearPath,
  setPath,
} from '../../../../.vowen/scripts/paths/runtime.mts'
import {
  accountFingerprint,
  addUsage,
  anthropicBilledScan,
  billsMarginalMoney,
  budgetBucket,
  budgetConfigPaths,
  colorize,
  costScan,
  costUsage,
  dedupKeyIsSound,
  emptyDedupDiagnostics,
  emptyTotals,
  FAST_MODE_MULTIPLIER_RANGE,
  foldModelSpeedBucket,
  foldUsageBucket,
  isAnthropicBilledModel,
  isDuplicateUsageRecord,
  isFastSpeed,
  leverRate,
  listTranscripts,
  METER_WIDTH,
  meterColorFor,
  meterFraction,
  meterGlyphFor,
  parseBudgetConfig,
  projectSlugFromPath,
  readAccountIdentity,
  readBudgetConfig,
  readTranscriptUsageRecord,
  renderMeterBar,
  renderMeterBarWithPercent,
  renderSpendMeter,
  renderSpendMeterColored,
  renderSpendMeterWide,
  scanTranscript,
  scanUsage,
  tierFor,
  transcriptModelName,
  usageKey,
  usageTotalsFromRecord,
  type BudgetConfig,
  type ModelSpeedTotals,
  type UsageScan,
  type UsageTotals,
} from '../../../../.vowen/scripts/spend/claude-usage.mts'
import {
  closeVowenState,
  writeUsageBudget,
} from '../../../../.vowen/scripts/state/db.mts'

function makeBudget(overrides: Partial<BudgetConfig> = {}): BudgetConfig {
  return {
    ceiling: { daily: 100, monthly: 3000 },
    emergencyPerGrant: 25,
    emergencyReserve: 200,
    emergencyTtlMinutes: 60,
    printAbsoluteFigures: false,
    stretch: { daily: 50, monthly: 1500 },
    target: { daily: 30, monthly: 1000 },
    warnEveryPct: 5,
    ...overrides,
  }
}

function makeTotals(overrides: Partial<UsageTotals> = {}): UsageTotals {
  return {
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    input: 0,
    output: 0,
    requests: 0,
    ...overrides,
  }
}

function withTempStateDb(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'claude-usage-db-'))
  closeVowenState()
  setPath('socket-state-dir', dir)
  t.after(() => {
    closeVowenState()
    clearPath('socket-state-dir')
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

test('budgetConfigPaths resolves VOWEN_USAGE_BUDGET when set and non-empty', () => {
  assert.deepEqual(budgetConfigPaths({}), [])
  assert.deepEqual(budgetConfigPaths({ VOWEN_USAGE_BUDGET: '' }), [])
  assert.deepEqual(
    budgetConfigPaths({ VOWEN_USAGE_BUDGET: '/tmp/budget.json' }),
    ['/tmp/budget.json'],
  )
})

test('emptyDedupDiagnostics and dedupKeyIsSound reflect diagnostic counters', () => {
  const dedup = emptyDedupDiagnostics()
  assert.deepEqual(dedup, {
    duplicatesDropped: 0,
    keylessRecords: 0,
    multiRequestMessageIds: 0,
    recordsSeen: 0,
  })
  assert.equal(dedupKeyIsSound(dedup), true)
  assert.equal(dedupKeyIsSound({ ...dedup, duplicatesDropped: 4 }), true)
  assert.equal(dedupKeyIsSound({ ...dedup, keylessRecords: 1 }), false)
  assert.equal(dedupKeyIsSound({ ...dedup, multiRequestMessageIds: 1 }), false)
})

test('emptyTotals, usageKey, and addUsage accumulate token counters', () => {
  const into = emptyTotals()
  assert.deepEqual(into, {
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    input: 0,
    output: 0,
    requests: 0,
  })

  assert.equal(usageKey(undefined, undefined), undefined)
  assert.equal(usageKey('msg-1', undefined), 'msg-1|')
  assert.equal(usageKey(undefined, 'req-1'), '|req-1')
  assert.equal(usageKey('msg-1', 'req-1'), 'msg-1|req-1')

  addUsage(into, {
    cacheRead: 10,
    cacheWrite: 20,
    cacheWrite1h: 5,
    input: 30,
    output: 40,
    requests: 1,
  })
  addUsage(into, {})
  assert.deepEqual(into, {
    cacheRead: 10,
    cacheWrite: 20,
    cacheWrite1h: 5,
    input: 30,
    output: 40,
    requests: 1,
  })

  const without1h: UsageTotals = {
    cacheRead: 0,
    cacheWrite: 0,
    input: 0,
    output: 0,
    requests: 0,
  }
  addUsage(without1h, { cacheWrite: 3 })
  assert.equal(without1h.cacheWrite1h, 0)
})

test('isAnthropicBilledModel and anthropicBilledScan filter to Anthropic models', () => {
  assert.equal(isAnthropicBilledModel('claude-sonnet-4-5'), true)
  assert.equal(isAnthropicBilledModel('CLAUDE-OPUS-4-1[1m]'), true)
  assert.equal(isAnthropicBilledModel('fable'), true)
  assert.equal(isAnthropicBilledModel('opus'), true)
  assert.equal(isAnthropicBilledModel('sonnet'), true)
  assert.equal(isAnthropicBilledModel('haiku'), true)
  assert.equal(isAnthropicBilledModel('gpt-4o'), false)
  assert.equal(isAnthropicBilledModel('hf:meta-llama/Llama-3'), false)
  assert.equal(isAnthropicBilledModel('unknown'), false)

  const claudeRow = makeTotals({ input: 100, output: 50, requests: 1 })
  const opusRow = makeTotals({ input: 200, output: 80, requests: 2 })
  const offloadRow = makeTotals({ input: 999, output: 999, requests: 5 })
  const byModel = new Map<string, UsageTotals>([
    ['claude-sonnet-4-5', claudeRow],
    ['opus', opusRow],
    ['hf:qwen-3', offloadRow],
  ])
  const byModelSpeed = new Map<string, ModelSpeedTotals>([
    [
      'claude-sonnet-4-5|unset',
      { ...claudeRow, model: 'claude-sonnet-4-5', speed: 'unset' },
    ],
    ['opus|fast', { ...opusRow, model: 'opus', speed: 'fast' }],
    ['hf:qwen-3|unset', { ...offloadRow, model: 'hf:qwen-3', speed: 'unset' }],
  ])
  const scan: UsageScan = {
    byDay: new Map([['2026-01-01', offloadRow]]),
    byModel,
    byModelSpeed,
    byProject: new Map([['proj', offloadRow]]),
    dedup: emptyDedupDiagnostics(),
    filesScanned: 2,
    totals: makeTotals({ input: 1299, output: 1129, requests: 8 }),
  }

  const filtered = anthropicBilledScan(scan)
  assert.deepEqual([...filtered.byModel.keys()], ['claude-sonnet-4-5', 'opus'])
  assert.deepEqual(
    [...filtered.byModelSpeed.keys()],
    ['claude-sonnet-4-5|unset', 'opus|fast'],
  )
  assert.deepEqual(filtered.totals, {
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    input: 300,
    output: 130,
    requests: 3,
  })
  assert.equal(filtered.filesScanned, 2)
  assert.equal(filtered.byDay, scan.byDay)
  assert.equal(filtered.byProject, scan.byProject)
})

test('costUsage prices fresh input, 5m/1h cache writes, cache reads, output, and fast mode', () => {
  assert.equal(costUsage(makeTotals(), undefined, {}), undefined)
  assert.equal(costUsage(makeTotals(), { outputPerMtok: 15 }, {}), undefined)
  assert.equal(costUsage(makeTotals(), { inputPerMtok: 3 }, {}), undefined)

  const totals = makeTotals({
    cacheRead: 2_000_000,
    cacheWrite: 1_000_000,
    cacheWrite1h: 400_000,
    input: 1_000_000,
    output: 500_000,
  })
  const rate = { inputPerMtok: 3, outputPerMtok: 15 }
  const cost = costUsage(
    totals,
    rate,
    { cacheRead: 0.1, cacheWrite1h: 2, cacheWrite5m: 1.25 },
    1,
  )
  assert.ok(cost)
  assert.equal(cost.inputUsd, 3)
  // 0.6M * 3 * 1.25 + 0.4M * 3 * 2 = 2.25 + 2.4 = 4.65
  assert.ok(Math.abs(cost.cacheWriteUsd - 4.65) < 1e-9)
  // 2M * 3 * 0.1 = 0.6
  assert.ok(Math.abs(cost.cacheReadUsd - 0.6) < 1e-9)
  assert.equal(cost.outputUsd, 7.5)
  assert.ok(Math.abs(cost.totalUsd - 15.75) < 1e-9)

  // Clamping cacheWrite1h above cacheWrite and below 0, plus multiplier fallbacks and fastModeMultiplier
  const clampedHigh = costUsage(
    {
      cacheRead: 1_000_000,
      cacheWrite: 1_000_000,
      cacheWrite1h: 5_000_000,
      input: 0,
      output: 0,
      requests: 1,
    },
    rate,
    { cacheWrite5m: 1.5 },
    2,
  )
  assert.ok(clampedHigh)
  // inputRate = 6, write1h clamped to 1M, multiplier falls back to cacheWrite5m (1.5) => 9
  assert.equal(clampedHigh.cacheWriteUsd, 9)
  // cacheRead multiplier falls back to 1 => 6
  assert.equal(clampedHigh.cacheReadUsd, 6)

  const clampedNeg = costUsage(
    {
      cacheRead: 0,
      cacheWrite: 1_000_000,
      cacheWrite1h: -50,
      input: 0,
      output: 0,
      requests: 1,
    },
    rate,
    {},
  )
  assert.ok(clampedNeg)
  // write1h clamped to 0, write5m = 1M, fallback multiplier = 1 => 3
  assert.equal(clampedNeg.cacheWriteUsd, 3)

  const absent1h = costUsage(
    { cacheRead: 0, cacheWrite: 1_000_000, input: 0, output: 0, requests: 1 },
    rate,
    {},
  )
  assert.ok(absent1h)
  assert.equal(absent1h.cacheWriteUsd, 3)
})

test('budgetBucket handles zero bounds and computes stepped percentages', () => {
  assert.equal(budgetBucket(100, 0, 5), 0)
  assert.equal(budgetBucket(100, 1000, 0), 0)
  assert.equal(budgetBucket(240, 1000, 5), 4)
  assert.equal(budgetBucket(250, 1000, 5), 5)
})

test('parseBudgetConfig validates schema and parses optional fields', () => {
  assert.throws(
    () => parseBudgetConfig('null'),
    /budget config is not an object/,
  )
  assert.throws(
    () => parseBudgetConfig('"string"'),
    /budget config is not an object/,
  )
  assert.throws(
    () => parseBudgetConfig('{}'),
    /budget config needs tiers\.target\.monthly and tiers\.stretch\.monthly/,
  )
  assert.throws(
    () =>
      parseBudgetConfig(
        JSON.stringify({
          tiers: { stretch: { monthly: 200 }, target: { monthly: -1 } },
        }),
      ),
    /budget config needs tiers\.target\.monthly and tiers\.stretch\.monthly/,
  )
  assert.throws(
    () =>
      parseBudgetConfig(
        JSON.stringify({ tiers: { stretch: 'bad', target: { monthly: 100 } } }),
      ),
    /budget config needs tiers\.target\.monthly and tiers\.stretch\.monthly/,
  )

  const minimal = parseBudgetConfig(
    JSON.stringify({
      tiers: {
        stretch: { daily: 0, monthly: 200 },
        target: { monthly: 100 },
      },
      warnEveryPct: 0,
    }),
  )
  assert.deepEqual(minimal, {
    ceiling: undefined,
    emergencyPerGrant: 0,
    emergencyReserve: 0,
    emergencyTtlMinutes: 0,
    printAbsoluteFigures: false,
    stretch: { daily: undefined, monthly: 200 },
    target: { daily: undefined, monthly: 100 },
    warnEveryPct: 5,
  })

  const full = parseBudgetConfig(
    JSON.stringify({
      emergencyReserve: { monthly: 500, perGrant: 50, ttlMinutes: 90 },
      privacy: { printAbsoluteFigures: true },
      tiers: {
        ceiling: { daily: 40, monthly: 800 },
        stretch: { daily: 25, monthly: 500 },
        target: { daily: 15, monthly: 300 },
      },
      warnEveryPct: 10,
    }),
  )
  assert.deepEqual(full, {
    ceiling: { daily: 40, monthly: 800 },
    emergencyPerGrant: 50,
    emergencyReserve: 500,
    emergencyTtlMinutes: 90,
    printAbsoluteFigures: true,
    stretch: { daily: 25, monthly: 500 },
    target: { daily: 15, monthly: 300 },
    warnEveryPct: 10,
  })
})

test('tierFor, meterGlyphFor, meterFraction, and meter bars render gauges accurately', () => {
  const cfg = makeBudget()
  assert.equal(tierFor(500, cfg), 'target')
  assert.equal(tierFor(1000, cfg), 'stretch')
  assert.equal(tierFor(1500, cfg), 'ceiling')

  assert.equal(meterGlyphFor('target'), '')
  assert.equal(meterGlyphFor('stretch'), '⚠️')
  assert.equal(meterGlyphFor('ceiling'), '🚨')

  assert.equal(meterFraction(10, 0), 0)
  assert.equal(meterFraction(-5, 100), 0)
  assert.equal(meterFraction(150, 100), 1)
  assert.equal(meterFraction(25, 100), 0.25)

  assert.equal(METER_WIDTH, 8)
  assert.equal(renderMeterBar(0), '[░░░░░░░░]')
  assert.equal(renderMeterBar(1), '[████████]')
  assert.equal(renderMeterBar(0.999), '[████████]')
  // 0.21 * 8 = 1.68 => whole=1, remainder=0.68 >= 0.66 => partial='▓'
  assert.equal(renderMeterBar(0.21), '[█▓░░░░░░]')
  // 0.18 * 8 = 1.44 => whole=1, remainder=0.44 >= 0.33 => partial='▒'
  assert.equal(renderMeterBar(0.18), '[█▒░░░░░░]')
  // 0.14 * 8 = 1.12 => whole=1, remainder=0.12 < 0.33 => no partial
  assert.equal(renderMeterBar(0.14), '[█░░░░░░░]')

  assert.equal(renderMeterBarWithPercent(0.5), '[████░50%]')
  assert.equal(
    renderMeterBarWithPercent(0.5, { color: true }),
    '[████░\u001B[7m50%\u001B[27m]',
  )
  assert.equal(renderMeterBarWithPercent(1, { label: '100%/wk' }), '[█100%/wk]')
  assert.equal(
    renderMeterBarWithPercent(0.5, { label: '100%/week' }),
    '[████░░░░] 100%/week',
  )
})

test('renderSpendMeter, renderSpendMeterWide, meterColorFor, colorize, and renderSpendMeterColored', () => {
  const cfg = makeBudget({ printAbsoluteFigures: false })
  assert.equal(renderSpendMeter(250, cfg), '[██████░░] 75%')
  assert.equal(renderSpendMeter(250, cfg, true), '[██████░░] 75% 250/1000')
  assert.equal(renderSpendMeter(1200, cfg), '⚠️ [█▒░░░░░░] 20%')
  assert.equal(renderSpendMeter(1500, cfg), '🚨 [░░░░░░░░] 0%')

  const wide = renderSpendMeterWide(250, cfg)
  assert.equal(wide, '[██████░░] 75%\n   E    ¼    ½    ¾    F')

  assert.equal(meterColorFor(0.8), 250)
  assert.equal(meterColorFor(0.5), 226)
  assert.equal(meterColorFor(0.35), 214)
  assert.equal(meterColorFor(0.2), 208)
  assert.equal(meterColorFor(0), 196)
  assert.equal(meterColorFor(-0.1), 196)

  assert.equal(colorize('bar', 250), 'bar')
  assert.equal(colorize('bar', 250, { enabled: false }), 'bar')
  assert.equal(
    colorize('bar', 250, { enabled: true }),
    '\u001B[38;5;250mbar\u001B[39m',
  )

  assert.equal(renderSpendMeterColored(250, cfg), '[██████░░] 75%')
  assert.equal(
    renderSpendMeterColored(1200, cfg, { color: true, showAbsolute: true }),
    '⚠️ \u001B[38;5;208m[█▒░░░░░░]\u001B[39m 20% 1200/1500',
  )
})

test('readBudgetConfig reads from DB first, falls back to file candidates, and rejects malformed files', async t => {
  withTempStateDb(t)
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'claude-budget-files-'))
  t.after(() => rmSync(tmpDir, { force: true, recursive: true }))

  // Empty DB + no candidates => undefined
  assert.equal(await readBudgetConfig([]), undefined)

  // Missing candidate followed by valid candidate
  const missing = path.join(tmpDir, 'missing.json')
  const valid = path.join(tmpDir, 'valid.json')
  writeFileSync(
    valid,
    JSON.stringify({
      tiers: { stretch: { monthly: 600 }, target: { monthly: 400 } },
    }),
  )
  const fromFile = await readBudgetConfig([missing, valid])
  assert.equal(fromFile?.target.monthly, 400)
  assert.equal(fromFile?.stretch.monthly, 600)

  // Malformed file throws rather than returning undefined
  const malformed = path.join(tmpDir, 'bad.json')
  writeFileSync(malformed, '{not-json')
  await assert.rejects(() => readBudgetConfig([malformed]))

  // DB rows take precedence over files
  writeUsageBudget({
    ceiling: { monthly: 1200 },
    emergencyPerGrant: 10,
    emergencyReserve: 100,
    emergencyTtlMinutes: 30,
    printAbsoluteFigures: false,
    stretch: { monthly: 900 },
    target: { monthly: 700 },
    warnEveryPct: 5,
  })
  const fromDb = await readBudgetConfig([malformed])
  assert.equal(fromDb?.target.monthly, 700)
  assert.equal(fromDb?.stretch.monthly, 900)
})

test('listTranscripts walks nested dirs, filters by mtime, and skips broken symlinks', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'claude-transcripts-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  assert.deepEqual(await listTranscripts(path.join(dir, 'nope')), [])

  const projA = path.join(dir, 'proj-a', 'sub')
  mkdirSync(projA, { recursive: true })
  const oldFile = path.join(dir, 'proj-a', 'old.jsonl')
  const newFile = path.join(projA, 'new.jsonl')
  const ignoredFile = path.join(projA, 'notes.txt')
  const brokenLink = path.join(projA, 'broken.jsonl')

  writeFileSync(oldFile, '{}\n')
  writeFileSync(newFile, '{}\n')
  writeFileSync(ignoredFile, 'hello\n')
  symlinkSync(path.join(dir, 'does-not-exist'), brokenLink)

  const oldDate = new Date('2025-01-01T00:00:00Z')
  utimesSync(oldFile, oldDate, oldDate)
  const cutoff = Date.parse('2026-01-01T00:00:00Z')

  const all = await listTranscripts(dir, 0)
  assert.deepEqual(all.toSorted(), [newFile, oldFile].toSorted())

  const recent = await listTranscripts(dir, cutoff)
  assert.deepEqual(recent, [newFile])
})

test('projectSlugFromPath and transcriptModelName extract metadata safely', () => {
  const root = '/tmp/claude/projects'
  assert.equal(
    projectSlugFromPath('/tmp/claude/projects/my-repo/session.jsonl', root),
    'my-repo',
  )
  assert.equal(
    projectSlugFromPath('/tmp/claude/projects/my-repo/sub/agent.jsonl', root),
    'my-repo',
  )
  assert.equal(projectSlugFromPath('/tmp/other/session.jsonl', root), 'unknown')
  assert.equal(projectSlugFromPath(root, root), 'unknown')

  assert.equal(transcriptModelName(undefined), 'unknown')
  assert.equal(transcriptModelName({ model: 42 }), 'unknown')
  assert.equal(
    transcriptModelName({ model: 'claude-opus-4-1' }),
    'claude-opus-4-1',
  )
})

test('readTranscriptUsageRecord, isDuplicateUsageRecord, usageTotalsFromRecord, and bucket helpers', () => {
  const fromMs = Date.parse('2026-06-01T00:00:00Z')
  const toMs = Date.parse('2026-07-01T00:00:00Z')

  assert.equal(readTranscriptUsageRecord('{bad', fromMs, toMs), undefined)
  assert.equal(
    readTranscriptUsageRecord(JSON.stringify({}), fromMs, toMs),
    undefined,
  )
  assert.equal(
    readTranscriptUsageRecord(
      JSON.stringify({ message: { usage: { output_tokens: '1' } } }),
      fromMs,
      toMs,
    ),
    undefined,
  )
  assert.equal(
    readTranscriptUsageRecord(
      JSON.stringify({
        message: { usage: { output_tokens: 5 } },
        timestamp: 123,
      }),
      fromMs,
      toMs,
    ),
    undefined,
  )
  assert.equal(
    readTranscriptUsageRecord(
      JSON.stringify({
        message: { usage: { output_tokens: 5 } },
        timestamp: '2026-05-31T23:59:59Z',
      }),
      fromMs,
      toMs,
    ),
    undefined,
  )
  assert.equal(
    readTranscriptUsageRecord(
      JSON.stringify({
        message: { usage: { output_tokens: 5 } },
        timestamp: '2026-07-01T00:00:00Z',
      }),
      fromMs,
      toMs,
    ),
    undefined,
  )

  const parsed = readTranscriptUsageRecord(
    JSON.stringify({
      message: {
        id: 'm1',
        model: 'claude-sonnet-4-5',
        usage: {
          cache_creation: { ephemeral_1h_input_tokens: 12 },
          cache_creation_input_tokens: 30,
          cache_read_input_tokens: 40,
          input_tokens: 10,
          output_tokens: 5,
        },
      },
      requestId: 'r1',
      timestamp: '2026-06-15T12:00:00Z',
    }),
    fromMs,
    toMs,
  )
  assert.ok(parsed)
  assert.equal(parsed.messageId, 'm1')
  assert.equal(parsed.requestId, 'r1')
  assert.equal(parsed.model, 'claude-sonnet-4-5')

  assert.deepEqual(usageTotalsFromRecord(parsed.usage), {
    cacheRead: 40,
    cacheWrite: 30,
    cacheWrite1h: 12,
    input: 10,
    output: 5,
    requests: 1,
  })
  assert.deepEqual(usageTotalsFromRecord({}), {
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    input: 0,
    output: 0,
    requests: 1,
  })

  const dedup = emptyDedupDiagnostics()
  const seen = new Set<string>()
  const requestByMessage = new Map<string, string>()

  // Keyless record
  assert.equal(
    isDuplicateUsageRecord({
      dedup,
      record: { ...parsed, messageId: undefined, requestId: undefined },
      requestByMessage,
      seen,
    }),
    false,
  )
  assert.equal(dedup.keylessRecords, 1)

  // First occurrence
  assert.equal(
    isDuplicateUsageRecord({ dedup, record: parsed, requestByMessage, seen }),
    false,
  )
  // Duplicate
  assert.equal(
    isDuplicateUsageRecord({ dedup, record: parsed, requestByMessage, seen }),
    true,
  )
  assert.equal(dedup.duplicatesDropped, 1)

  // Same messageId, different requestId
  assert.equal(
    isDuplicateUsageRecord({
      dedup,
      record: { ...parsed, requestId: 'r2' },
      requestByMessage,
      seen,
    }),
    false,
  )
  assert.equal(dedup.multiRequestMessageIds, 1)

  // MessageId present with no requestId on first sight, then second with requestId
  assert.equal(
    isDuplicateUsageRecord({
      dedup,
      record: { ...parsed, messageId: 'm-noreq', requestId: undefined },
      requestByMessage,
      seen,
    }),
    false,
  )
  assert.equal(
    isDuplicateUsageRecord({
      dedup,
      record: { ...parsed, messageId: 'm-noreq', requestId: 'r3' },
      requestByMessage,
      seen,
    }),
    false,
  )
  assert.equal(dedup.multiRequestMessageIds, 2)

  // RequestId only (no messageId)
  assert.equal(
    isDuplicateUsageRecord({
      dedup,
      record: { ...parsed, messageId: undefined, requestId: 'r-only' },
      requestByMessage,
      seen,
    }),
    false,
  )

  const bucket = new Map<string, UsageTotals>()
  foldUsageBucket(bucket, 'k1', makeTotals({ input: 5, requests: 1 }))
  foldUsageBucket(bucket, 'k1', makeTotals({ input: 7, requests: 1 }))
  assert.equal(bucket.get('k1')?.input, 12)

  const speedBucket = new Map<string, ModelSpeedTotals>()
  foldModelSpeedBucket({
    bucket: speedBucket,
    delta: makeTotals({ output: 10, requests: 1 }),
    model: 'opus',
    speed: 'fast',
  })
  foldModelSpeedBucket({
    bucket: speedBucket,
    delta: makeTotals({ output: 15, requests: 1 }),
    model: 'opus',
    speed: 'fast',
  })
  assert.equal(speedBucket.get('opus|fast')?.output, 25)
})

test('scanTranscript and scanUsage deduplicate across files and aggregate buckets', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'claude-scan-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const projDir = path.join(dir, 'repo-one')
  mkdirSync(projDir, { recursive: true })
  const file1 = path.join(projDir, 'main.jsonl')
  const file2 = path.join(projDir, 'sidechain.jsonl')

  const t1 = '2026-06-10T10:00:00Z'
  const t2 = '2026-06-11T10:00:00Z'
  const fromMs = Date.parse('2026-06-01T00:00:00Z')
  const toMs = Date.parse('2026-07-01T00:00:00Z')

  writeFileSync(
    file1,
    [
      JSON.stringify({ type: 'user', message: { content: 'hi' } }),
      '{"output_tokens": invalid json',
      JSON.stringify({
        message: {
          id: 'm1',
          model: 'claude-sonnet-4-5',
          usage: { input_tokens: 100, output_tokens: 20, speed: 'fast' },
        },
        requestId: 'r1',
        timestamp: t1,
      }),
      JSON.stringify({
        message: {
          id: 'm1',
          model: 'claude-sonnet-4-5',
          usage: { input_tokens: 100, output_tokens: 20, speed: 'fast' },
        },
        requestId: 'r1',
        timestamp: t1,
      }),
    ].join('\n'),
  )

  writeFileSync(
    file2,
    [
      // Duplicate of m1|r1 from file1
      JSON.stringify({
        message: {
          id: 'm1',
          model: 'claude-sonnet-4-5',
          usage: { input_tokens: 100, output_tokens: 20, speed: 'fast' },
        },
        requestId: 'r1',
        timestamp: t1,
      }),
      // Fresh record without speed
      JSON.stringify({
        message: {
          id: 'm2',
          model: 'claude-haiku-4-5',
          usage: { input_tokens: 50, output_tokens: 10 },
        },
        requestId: 'r2',
        timestamp: t2,
      }),
    ].join('\n'),
  )

  const scan = await scanUsage(fromMs, toMs, dir)
  assert.equal(scan.filesScanned, 2)
  assert.equal(scan.dedup.recordsSeen, 4)
  assert.equal(scan.dedup.duplicatesDropped, 2)
  assert.equal(scan.totals.requests, 2)
  assert.equal(scan.totals.input, 150)
  assert.equal(scan.totals.output, 30)
  assert.equal(scan.byModelSpeed.get('claude-sonnet-4-5|fast')?.input, 100)
  assert.equal(scan.byModelSpeed.get('claude-haiku-4-5|unset')?.input, 50)
  assert.equal(scan.byDay.get('2026-06-10')?.requests, 1)
  assert.equal(scan.byDay.get('2026-06-11')?.requests, 1)

  // Direct scanTranscript invocation using default requestByMessage parameter
  const directScan: UsageScan = {
    byDay: new Map(),
    byModel: new Map(),
    byModelSpeed: new Map(),
    byProject: new Map(),
    dedup: emptyDedupDiagnostics(),
    filesScanned: 1,
    totals: emptyTotals(),
  }
  await scanTranscript(file2, directScan, new Set(), fromMs, toMs)
  assert.equal(directScan.totals.requests, 2)
})

test('accountFingerprint, readAccountIdentity, and billsMarginalMoney handle profile shapes', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'claude-account-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  assert.match(accountFingerprint('org-123'), /^[0-9a-f]{12}$/)
  assert.equal(accountFingerprint('org-123'), accountFingerprint('org-123'))

  assert.equal(
    await readAccountIdentity(path.join(dir, 'missing.json')),
    undefined,
  )

  const badJson = path.join(dir, 'bad.json')
  writeFileSync(badJson, '{bad')
  assert.equal(await readAccountIdentity(badJson), undefined)

  const noAccount = path.join(dir, 'no-account.json')
  writeFileSync(noAccount, JSON.stringify({}))
  assert.equal(await readAccountIdentity(noAccount), undefined)

  const noUuid = path.join(dir, 'no-uuid.json')
  writeFileSync(noUuid, JSON.stringify({ oauthAccount: {} }))
  assert.equal(await readAccountIdentity(noUuid), undefined)

  const orgProfile = path.join(dir, 'org.json')
  writeFileSync(
    orgProfile,
    JSON.stringify({
      oauthAccount: {
        accountUuid: 'acct-1',
        billingType: 'subscription_quota',
        organizationUuid: 'org-1',
        seatTier: 'max',
      },
    }),
  )
  const orgIdentity = await readAccountIdentity(orgProfile)
  assert.deepEqual(orgIdentity, {
    billingType: 'subscription_quota',
    id: accountFingerprint('org-1'),
    seatTier: 'max',
  })
  assert.equal(billsMarginalMoney(orgIdentity), false)

  const selfProfile = path.join(dir, 'self.json')
  writeFileSync(
    selfProfile,
    JSON.stringify({
      oauthAccount: {
        accountUuid: 'acct-2',
        billingType: 123,
        seatTier: null,
      },
    }),
  )
  const selfIdentity = await readAccountIdentity(selfProfile)
  assert.deepEqual(selfIdentity, {
    billingType: undefined,
    id: accountFingerprint('acct-2'),
    seatTier: undefined,
  })
  assert.equal(billsMarginalMoney(selfIdentity), true)
  assert.equal(billsMarginalMoney(undefined), true)
  assert.equal(
    billsMarginalMoney({
      billingType: 'metered',
      id: 'abc',
      seatTier: undefined,
    }),
    true,
  )
})

test('isFastSpeed, costScan, and leverRate compute fast bands, unpriced models, and active days', () => {
  assert.equal(isFastSpeed(undefined), false)
  assert.equal(isFastSpeed('unset'), false)
  assert.equal(isFastSpeed('standard'), false)
  assert.equal(isFastSpeed('fast'), true)
  assert.equal(isFastSpeed('FAST_MODE'), true)
  assert.deepEqual(FAST_MODE_MULTIPLIER_RANGE, { floor: 1, list: 2 })

  const scan: UsageScan = {
    byDay: new Map(),
    byModel: new Map(),
    byModelSpeed: new Map([
      [
        'claude-sonnet|unset',
        {
          ...makeTotals({ input: 1_000_000, output: 0, requests: 2 }),
          model: 'claude-sonnet',
          speed: 'unset',
        },
      ],
      [
        'claude-sonnet|fast',
        {
          ...makeTotals({ input: 1_000_000, output: 0, requests: 3 }),
          model: 'claude-sonnet',
          speed: 'fast',
        },
      ],
      [
        'unknown-z|unset',
        {
          ...makeTotals({ input: 500, requests: 2 }),
          model: 'unknown-z',
          speed: 'unset',
        },
      ],
      [
        'unknown-a|unset',
        {
          ...makeTotals({ input: 100, requests: 1 }),
          model: 'unknown-a',
          speed: 'unset',
        },
      ],
    ]),
    byProject: new Map(),
    dedup: emptyDedupDiagnostics(),
    filesScanned: 1,
    totals: makeTotals(),
  }

  const models = {
    'claude-sonnet': { inputPerMtok: 3, outputPerMtok: 15 },
  }

  const defaultBand = costScan(scan, models, {})
  // base = 3 (unset) + 3 (fast at 1x) = 6
  // point (list=2) = 3 + 6 = 9
  assert.equal(defaultBand.baseUsd, 6)
  assert.equal(defaultBand.lowUsd, 6)
  assert.equal(defaultBand.highUsd, 9)
  assert.equal(defaultBand.pointUsd, 9)
  assert.equal(defaultBand.calibratedUsd, 9)
  assert.equal(defaultBand.fastPremiumUsd, 3)
  assert.deepEqual(defaultBand.unpricedModels, ['unknown-a', 'unknown-z'])
  assert.equal(defaultBand.unpricedRequests, 3)

  const customBand = costScan(
    scan,
    models,
    {},
    {
      calibrationFactor: 0.5,
      fastMultiplier: 3,
    },
  )
  assert.equal(customBand.pointUsd, 12)
  assert.equal(customBand.calibratedUsd, 6)
  assert.equal(customBand.fastPremiumUsd, 6)

  const rate = leverRate([0.5, 2, 10, 1], 10)
  assert.deepEqual(rate, {
    activeDays: 2,
    perActiveDay: 6.75,
    perWindowDay: 1.35,
    totalUsd: 13.5,
  })
  assert.deepEqual(leverRate([], 0), {
    activeDays: 0,
    perActiveDay: 0,
    perWindowDay: 0,
    totalUsd: 0,
  })
  assert.deepEqual(leverRate([0.5, 0.8], 4, 0.4), {
    activeDays: 2,
    perActiveDay: 0.65,
    perWindowDay: 0.325,
    totalUsd: 1.3,
  })
})

test('default HOME-backed helpers operate cleanly in an isolated child process', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'claude-home-child-'))
  try {
    const projectDir = path.join(dir, '.claude', 'projects', 'demo-proj')
    mkdirSync(projectDir, { recursive: true })
    writeFileSync(
      path.join(dir, '.claude.json'),
      JSON.stringify({
        oauthAccount: {
          billingType: 'metered',
          organizationUuid: 'org-child',
        },
      }),
    )
    writeFileSync(
      path.join(projectDir, 'session.jsonl'),
      JSON.stringify({
        message: {
          id: 'child-m1',
          model: 'claude-sonnet-4-5',
          usage: { input_tokens: 10, output_tokens: 5 },
        },
        requestId: 'child-r1',
        timestamp: '2026-06-15T12:00:00Z',
      }),
    )

    const modUrl = pathToFileURL(
      path.resolve('.vowen/scripts/spend/claude-usage.mts'),
    ).href
    const script = `
      import assert from 'node:assert/strict'
      import { readAccountIdentity, scanUsage } from ${JSON.stringify(modUrl)}
      const id = await readAccountIdentity()
      assert.equal(id?.billingType, 'metered')
      const scan = await scanUsage(Date.parse('2026-06-01T00:00:00Z'), Date.parse('2026-07-01T00:00:00Z'))
      assert.equal(scan.filesScanned, 1)
      assert.equal(scan.byProject.get('demo-proj')?.requests, 1)
    `
    const res = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', script],
      {
        encoding: 'utf8',
        env: { ...process.env, HOME: dir },
      },
    )
    assert.equal(res.status, 0, res.stderr)
  } finally {
    rmSync(dir, { force: true, recursive: true })
  }
})
