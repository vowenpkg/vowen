import assert from 'node:assert/strict'
import crypto from 'node:crypto'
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
import test, { mock } from 'node:test'

import {
  clearReaderDigests,
  inspectReaderDigest,
  readerDigestCacheKey,
  readReaderDigest,
  validateReaderDigest,
  writeReaderDigest,
} from '../../../../../.vowen/scripts/ai/bounded-reader/cache.mts'
import {
  READER_CACHE_TTL_MS,
  READER_MAX_DIGEST_BYTES,
} from '../../../../../.vowen/scripts/ai/bounded-reader/types.mts'
import type {
  ReaderDigest,
  ReaderIdentity,
  ReaderSource,
} from '../../../../../.vowen/scripts/ai/bounded-reader/types.mts'
import {
  clearPath,
  setPath,
} from '../../../../../.vowen/scripts/paths/runtime.mts'

function makeIdentity(overrides: Partial<ReaderIdentity> = {}): ReaderIdentity {
  return {
    repository: '/repo/example',
    question: 'What does alpha do?',
    provider: 'fireworks-ai',
    model: 'accounts/fireworks/models/deepseek-v3',
    sources: [
      {
        path: 'src/a.ts',
        sha256: 'abc123',
      },
    ],
    maxDigestBytes: READER_MAX_DIGEST_BYTES,
    ...overrides,
  }
}

function makeSources(): ReaderSource[] {
  return [
    {
      path: 'src/a.ts',
      content: 'line 1\nline 2\nline 3',
      sha256: 'abc123',
    },
  ]
}

function makeDigest(overrides: Partial<ReaderDigest> = {}): ReaderDigest {
  return {
    summary: 'Function alpha returns 1.',
    citations: [{ path: 'src/a.ts', startLine: 1, endLine: 2 }],
    limitations: ['Only inspected src/a.ts.'],
    ...overrides,
  }
}

function setupTempVowenDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-reader-cache-'))
  setPath('socket-tool-cache-dir', dir)
  t.after(() => {
    clearPath('socket-tool-cache-dir')
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function cacheFilePathFor(vowenDir: string, identity: ReaderIdentity): string {
  const key = readerDigestCacheKey(identity)
  const hash = crypto.createHash('sha256').update(key).digest('hex')
  return path.join(vowenDir, 'cache', 'ai-bounded-reader', `${hash}.json`)
}

test('readerDigestCacheKey is deterministic and changes on identity differences', () => {
  const base = makeIdentity()
  const key1 = readerDigestCacheKey(base)
  const key2 = readerDigestCacheKey({ ...base })
  assert.ok(key1.startsWith('vowen:bounded-reader:'))
  assert.equal(key1, key2)

  assert.notEqual(
    key1,
    readerDigestCacheKey(makeIdentity({ question: 'Different?' })),
  )
  assert.notEqual(
    key1,
    readerDigestCacheKey(
      makeIdentity({ sources: [{ path: 'src/a.ts', sha256: 'def456' }] }),
    ),
  )
})

test('validateReaderDigest accepts valid digests and rejects invalid shapes or bounds', () => {
  const sources = makeSources()
  const valid = makeDigest()
  assert.deepEqual(
    validateReaderDigest(valid, sources, READER_MAX_DIGEST_BYTES),
    valid,
  )

  // Invalid maxBytes and root types
  for (const maxBytes of [0, -1, 1.5, READER_MAX_DIGEST_BYTES + 1]) {
    assert.throws(
      () => validateReaderDigest(valid, sources, maxBytes),
      TypeError,
    )
  }
  for (const invalid of [null, undefined, 'str', 42]) {
    assert.throws(
      () => validateReaderDigest(invalid, sources, READER_MAX_DIGEST_BYTES),
      TypeError,
    )
  }

  // Invalid top-level fields
  const badShapes: unknown[] = [
    { ...valid, summary: '   ' },
    { ...valid, summary: 123 },
    { ...valid, citations: 'not-array' },
    { ...valid, limitations: 'not-array' },
    { ...valid, limitations: [123] },
    { ...valid, extra: true },
  ]
  for (const bad of badShapes) {
    assert.throws(
      () => validateReaderDigest(bad, sources, READER_MAX_DIGEST_BYTES),
      TypeError,
    )
  }

  // Invalid citations
  const badCitations: unknown[] = [
    null,
    'bad',
    { path: 'src/missing.ts', startLine: 1, endLine: 1 },
    { path: 123, startLine: 1, endLine: 1 },
    { path: 'src/a.ts', startLine: '1', endLine: 1 },
    { path: 'src/a.ts', startLine: 1, endLine: '1' },
    { path: 'src/a.ts', startLine: 1.5, endLine: 2 },
    { path: 'src/a.ts', startLine: 1, endLine: 2.5 },
    { path: 'src/a.ts', startLine: 0, endLine: 1 },
    { path: 'src/a.ts', startLine: 3, endLine: 2 },
    { path: 'src/a.ts', startLine: 1, endLine: 2, extra: 1 },
  ]
  for (const citation of badCitations) {
    assert.throws(
      () =>
        validateReaderDigest(
          { ...valid, citations: [citation] },
          sources,
          READER_MAX_DIGEST_BYTES,
        ),
      TypeError,
    )
  }

  // Exceeds byte limit
  assert.throws(() => validateReaderDigest(valid, sources, 10), RangeError)

  // Exceeds source line count
  assert.throws(
    () =>
      validateReaderDigest(
        makeDigest({
          citations: [{ path: 'src/a.ts', startLine: 1, endLine: 4 }],
        }),
        sources,
        READER_MAX_DIGEST_BYTES,
      ),
    RangeError,
  )
})

test('writeReaderDigest, readReaderDigest, and inspectReaderDigest round-trip and handle invalid/expired cache entries', async t => {
  const vowenDir = setupTempVowenDir(t)
  const identity = makeIdentity()
  const digest = makeDigest()

  assert.equal(await readReaderDigest(identity), undefined)
  assert.equal(await inspectReaderDigest(identity), undefined)

  // Invalid digest fails validation and returns false without throwing
  assert.equal(
    await writeReaderDigest(identity, makeDigest({ summary: '' })),
    false,
  )

  assert.equal(await writeReaderDigest(identity, digest), true)
  const cacheFile = cacheFilePathFor(vowenDir, identity)
  assert.equal(existsSync(cacheFile), true)

  assert.deepEqual(await readReaderDigest(identity), digest)
  assert.deepEqual(await inspectReaderDigest(identity), digest)

  // Corrupt JSON removes entry and returns undefined
  writeFileSync(cacheFile, '{not json', 'utf8')
  assert.equal(await readReaderDigest(identity), undefined)
  assert.equal(existsSync(cacheFile), false)

  // Non-object or missing data string removes entry
  mkdirSync(path.dirname(cacheFile), { recursive: true })
  writeFileSync(cacheFile, JSON.stringify(null), 'utf8')
  assert.equal(await readReaderDigest(identity), undefined)
  assert.equal(existsSync(cacheFile), false)

  writeFileSync(
    cacheFile,
    JSON.stringify({ data: 123, storedAt: Date.now() }),
    'utf8',
  )
  assert.equal(await readReaderDigest(identity), undefined)
  assert.equal(existsSync(cacheFile), false)

  // Invalid storedAt / future storedAt / expired TTL / oversized data
  const now = 1_700_000_000_000
  mock.method(Date, 'now', () => now)

  const invalidEntries: unknown[] = [
    { data: JSON.stringify(digest), storedAt: 'nan' },
    { data: JSON.stringify(digest), storedAt: Number.POSITIVE_INFINITY },
    { data: JSON.stringify(digest), storedAt: now + 1 },
    { data: JSON.stringify(digest), storedAt: now - READER_CACHE_TTL_MS },
    {
      data: JSON.stringify(
        makeDigest({ summary: 'x'.repeat(READER_MAX_DIGEST_BYTES + 50) }),
      ),
      storedAt: now - 10,
    },
    { data: '{bad-inner-json', storedAt: now - 10 },
  ]
  for (const entry of invalidEntries) {
    writeFileSync(cacheFile, JSON.stringify(entry), 'utf8')
    assert.equal(await readReaderDigest(identity), undefined)
    assert.equal(existsSync(cacheFile), false)
  }
})

test('clearReaderDigests deletes the bounded-reader cache directory', async t => {
  const vowenDir = setupTempVowenDir(t)
  const identity = makeIdentity()
  const digest = makeDigest()

  assert.equal(await writeReaderDigest(identity, digest), true)
  const cacheDir = path.join(vowenDir, 'cache', 'ai-bounded-reader')
  assert.equal(readdirSync(cacheDir).length, 1)

  await clearReaderDigests()
  assert.equal(existsSync(cacheDir), false)
})
