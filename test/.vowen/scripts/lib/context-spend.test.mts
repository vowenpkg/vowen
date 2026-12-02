import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  DEFAULT_WINDOW_DAYS,
  bytesForMonthlyBudget,
  countAssistantTurns,
  defaultTranscriptDir,
  listTranscriptFiles,
  monthlyCost,
  monthlyCostPerByte,
  readTrackedUsage,
  weeklyToMonthly,
} from '../../../../.vowen/scripts/lib/context-spend.mts'

const SAMPLE_PRICING = {
  cacheRead: 0.1,
  cacheWrite: 1.25,
  inputPerMtok: 3,
}

test('defaultTranscriptDir uses provided homeDir or falls back to os.homedir()', () => {
  assert.equal(
    defaultTranscriptDir({ homeDir: '/tmp/custom-home' }),
    path.join('/tmp/custom-home', '.claude', 'projects'),
  )
  assert.equal(
    defaultTranscriptDir(),
    path.join(os.homedir(), '.claude', 'projects'),
  )
})

test('listTranscriptFiles returns empty for missing root and skips non-walkable, non-jsonl, broken symlinks, and stale files', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-ctx-spend-list-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  assert.deepEqual(
    listTranscriptFiles(path.join(root, 'does-not-exist'), 30, Date.now()),
    [],
  )

  const transcripts = path.join(root, 'projects')
  mkdirSync(transcripts, { recursive: true })

  // Non-walkable dirs (dotdir and opaque dir)
  mkdirSync(path.join(transcripts, '.hidden'), { recursive: true })
  writeFileSync(
    path.join(transcripts, '.hidden', 'ignored.jsonl'),
    '"role":"assistant"\n',
  )
  mkdirSync(path.join(transcripts, 'node_modules'), { recursive: true })
  writeFileSync(
    path.join(transcripts, 'node_modules', 'ignored.jsonl'),
    '"role":"assistant"\n',
  )

  // Top-level regular file (readdirSync fails with ENOTDIR)
  writeFileSync(path.join(transcripts, 'not-a-dir.txt'), 'nope')

  // Walkable project directory
  const projectDir = path.join(transcripts, 'my-repo')
  mkdirSync(projectDir, { recursive: true })
  writeFileSync(path.join(projectDir, 'notes.txt'), '"role":"assistant"\n')

  // Broken symlink ending with .jsonl (statSync throws ENOENT)
  symlinkSync(
    path.join(projectDir, 'missing-target.jsonl'),
    path.join(projectDir, 'broken.jsonl'),
  )

  const now = 1_700_000_000_000
  const freshFile = path.join(projectDir, 'fresh.jsonl')
  writeFileSync(freshFile, '{"role":"assistant"}\n')
  utimesSync(freshFile, new Date(now - 1000), new Date(now - 1000))

  const staleFile = path.join(projectDir, 'stale.jsonl')
  writeFileSync(staleFile, '{"role":"assistant"}\n')
  const staleMs = now - 31 * 86_400_000
  utimesSync(staleFile, new Date(staleMs), new Date(staleMs))

  const found = listTranscriptFiles(transcripts, 30, now)
  assert.equal(found.length, 1)
  assert.equal(found[0]!.file, freshFile)
  assert.ok(found[0]!.size > 0)
})

test('countAssistantTurns handles missing files, directories, small files, and chunk-boundary splits', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-ctx-spend-count-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  assert.equal(countAssistantTurns(path.join(root, 'missing.jsonl')), 0)

  // Directory triggers readSync error inside try/finally and closes fd cleanly.
  const dirPath = path.join(root, 'dir')
  mkdirSync(dirPath)
  assert.equal(countAssistantTurns(dirPath), 0)

  const small = path.join(root, 'small.jsonl')
  writeFileSync(
    small,
    [
      '{"role":"user","content":"hi"}',
      '{"role":"assistant","content":"hello"}',
      '{"role":"assistant","content":"again"}',
    ].join('\n'),
  )
  assert.equal(countAssistantTurns(small), 2)

  // Place a marker straddling the 4 MiB chunk boundary (CHUNK_BYTES = 4 << 20 = 4194304).
  const chunkBytes = 4 << 20
  const marker = '"role":"assistant"'
  const prefixLen = chunkBytes - 7
  const buf = Buffer.alloc(prefixLen + marker.length + 128, 0x20)
  Buffer.from(marker, 'utf8').copy(buf, 10)
  Buffer.from(marker, 'utf8').copy(buf, prefixLen)
  const boundaryFile = path.join(root, 'boundary.jsonl')
  writeFileSync(boundaryFile, buf)
  assert.equal(countAssistantTurns(boundaryFile), 2)
})

test('readTrackedUsage counts turns, reuses and updates cache, and tolerates bad/unwritable cache', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-ctx-spend-usage-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const transcripts = path.join(root, 'projects')
  const projectDir = path.join(transcripts, 'repo-a')
  mkdirSync(projectDir, { recursive: true })

  const now = Date.now()
  const session1 = path.join(projectDir, 's1.jsonl')
  writeFileSync(
    session1,
    '{"role":"assistant"}\n{"role":"user"}\n{"role":"assistant"}\n',
  )
  utimesSync(session1, new Date(now - 5000), new Date(now - 5000))

  // Without options (uses defaults, no cacheFile)
  const noCacheUsage = readTrackedUsage(transcripts)
  assert.deepEqual(noCacheUsage, {
    sessions: 1,
    turns: 2,
    windowDays: DEFAULT_WINDOW_DAYS,
  })

  // With cacheFile: writes cache on first pass, hits cache on second pass
  const cacheFile = path.join(root, 'nested', 'cache.json')
  const first = readTrackedUsage(transcripts, {
    cacheFile,
    now,
    windowDays: 14,
  })
  assert.deepEqual(first, { sessions: 1, turns: 2, windowDays: 14 })

  // Corrupt cached turns value to prove second call reads from cache instead of recounting
  const cachedRaw = JSON.parse(readFileSync(cacheFile, 'utf8')) as {
    version: number
    files: Record<string, { key: string; turns: number }>
  }
  cachedRaw.files[session1]!.turns = 99
  writeFileSync(cacheFile, JSON.stringify(cachedRaw), 'utf8')

  const hit = readTrackedUsage(transcripts, { cacheFile, now, windowDays: 14 })
  assert.deepEqual(hit, { sessions: 1, turns: 99, windowDays: 14 })

  // Invalid JSON cache falls back to recounting and rewrites cache
  writeFileSync(cacheFile, '{not-json', 'utf8')
  const afterCorrupt = readTrackedUsage(transcripts, {
    cacheFile,
    now,
    windowDays: 14,
  })
  assert.deepEqual(afterCorrupt, { sessions: 1, turns: 2, windowDays: 14 })

  // Wrong cache version falls back to recounting
  writeFileSync(cacheFile, JSON.stringify({ version: 999, files: {} }), 'utf8')
  const afterWrongVersion = readTrackedUsage(transcripts, {
    cacheFile,
    now,
    windowDays: 14,
  })
  assert.deepEqual(afterWrongVersion, { sessions: 1, turns: 2, windowDays: 14 })

  // Unwritable cacheFile (path under an existing regular file) does not throw
  const blocker = path.join(root, 'file-blocker')
  writeFileSync(blocker, 'x')
  const unwritableCache = path.join(blocker, 'cache.json')
  const afterUnwritable = readTrackedUsage(transcripts, {
    cacheFile: unwritableCache,
    now,
    windowDays: 14,
  })
  assert.deepEqual(afterUnwritable, { sessions: 1, turns: 2, windowDays: 14 })
})

test('cost math helpers calculate monthly costs, budgets, and weekly conversion', () => {
  assert.equal(
    monthlyCostPerByte(
      { sessions: 1, turns: 0, windowDays: 30 },
      SAMPLE_PRICING,
      4,
    ),
    0,
  )
  assert.equal(
    monthlyCostPerByte(
      { sessions: 1, turns: 5, windowDays: 0 },
      SAMPLE_PRICING,
      4,
    ),
    0,
  )

  // Normal window: 15 days -> scale = 2, writes = 4, reads = (10 - 2) * 2 = 16
  const usage = { sessions: 2, turns: 10, windowDays: 15 }
  const rate = monthlyCostPerByte(usage, SAMPLE_PRICING, 4)
  const expectedRate = (0.25 / 1e6) * 3 * (4 * 1.25 + 16 * 0.1)
  assert.ok(Math.abs(rate - expectedRate) < 1e-15)

  // Turns < sessions clamps reads to 0
  const lowTurnRate = monthlyCostPerByte(
    { sessions: 5, turns: 2, windowDays: 30 },
    SAMPLE_PRICING,
    4,
  )
  assert.ok(Math.abs(lowTurnRate - (0.25 / 1e6) * 3 * (5 * 1.25)) < 1e-15)

  assert.ok(
    Math.abs(
      monthlyCost(1000, usage, SAMPLE_PRICING, 4) - 1000 * expectedRate,
    ) < 1e-12,
  )
  assert.equal(
    bytesForMonthlyBudget(
      10,
      { sessions: 0, turns: 0, windowDays: 30 },
      SAMPLE_PRICING,
      4,
    ),
    undefined,
  )
  assert.equal(
    bytesForMonthlyBudget(1, usage, SAMPLE_PRICING, 4),
    Math.floor(1 / expectedRate),
  )
  assert.equal(weeklyToMonthly(7), 30)
})
