import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  CommentReviewCache,
  commentReviewCacheKey,
} from '../../../../.vowen/scripts/comment-review/cache.mts'
import type {
  CommentCandidate,
  CommentUnit,
} from '../../../../.vowen/scripts/comment-review/types.mts'

function makeUnit(overrides?: Partial<CommentUnit>): CommentUnit {
  return {
    attachment: 'declaration',
    column: 1,
    endColumn: 20,
    endLine: 3,
    endOffset: 40,
    extraction: 'ast',
    kind: 'line',
    language: 'typescript',
    line: 3,
    offset: 20,
    path: 'src/example.mts',
    protected: false,
    snapshotHash: 'abc123',
    text: 'Keep values sorted.',
    ...overrides,
  }
}

function makeCandidate(
  overrides?: Partial<CommentCandidate>,
): CommentCandidate {
  return {
    accuracy: 'contradicted',
    contradictionProbability: 0.96,
    evidence: ['L3'],
    model: 'test-model',
    sufficientContextProbability: 0.98,
    unit: makeUnit(),
    usefulness: 'adds-context',
    usefulnessProbability: 0.8,
    usage: { input: 10, output: 5 },
    verified: true,
    ...overrides,
  }
}

test('CommentReviewCache stores and retrieves candidates with valid schema version', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-comment-cache-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const nestedDir = path.join(dir, 'nested', 'cache')
  const cache = new CommentReviewCache(nestedDir)
  const candidate = makeCandidate()

  assert.equal(cache.get('missing-key'), undefined)

  cache.set('k1', candidate)
  assert.deepEqual(cache.get('k1'), candidate)

  const storedStat = statSync(path.join(nestedDir, 'k1.json'))
  assert.equal(storedStat.mode & 0o777, 0o600)
})

test('CommentReviewCache ignores corrupt JSON, wrong schema version, and write failures', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-comment-cache-err-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const cache = new CommentReviewCache(dir)
  writeFileSync(path.join(dir, 'bad-json.json'), '{not-valid', 'utf8')
  writeFileSync(
    path.join(dir, 'old-schema.json'),
    JSON.stringify({ candidate: makeCandidate(), schemaVersion: '999' }),
    'utf8',
  )

  assert.equal(cache.get('bad-json'), undefined)
  assert.equal(cache.get('old-schema'), undefined)

  const blockingFile = path.join(dir, 'not-a-directory')
  writeFileSync(blockingFile, 'blocker', 'utf8')
  const brokenCache = new CommentReviewCache(blockingFile)
  assert.doesNotThrow(() => {
    brokenCache.set('k2', makeCandidate())
  })
  assert.equal(brokenCache.get('k2'), undefined)

  const defaultCache = new CommentReviewCache()
  assert.equal(
    defaultCache.get(`nonexistent-${crypto.randomUUID()}`),
    undefined,
  )
})

test('commentReviewCacheKey computes deterministic SHA-256 over unit, source, and model', () => {
  const unit = makeUnit()
  const source = 'const x = 1\n// Keep values sorted.\n'
  const modelId = 'model-v1'

  const expected = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        extractor: unit.extraction,
        modelId,
        policyVersion: '1',
        questionsVersion: '1',
        snapshotHash: unit.snapshotHash,
        source,
        text: unit.text,
      }),
    )
    .digest('hex')

  const key = commentReviewCacheKey(unit, source, modelId)
  assert.equal(key, expected)
  assert.notEqual(commentReviewCacheKey(unit, source, 'model-v2'), key)
  assert.notEqual(
    commentReviewCacheKey(
      makeUnit({ extraction: 'fallback' }),
      source,
      modelId,
    ),
    key,
  )
  assert.notEqual(
    commentReviewCacheKey(
      makeUnit({ text: 'Different text' }),
      source,
      modelId,
    ),
    key,
  )
})
