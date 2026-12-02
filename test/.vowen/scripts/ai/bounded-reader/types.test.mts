import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  READER_CACHE_TTL_MS,
  READER_MAX_DIGEST_BYTES,
  READER_MAX_INPUT_BYTES,
  READER_PROMPT_VERSION,
} from '../../../../../.vowen/scripts/ai/bounded-reader/types.mts'
import type {
  ReaderDigest,
  ReaderIdentity,
  ReaderSource,
} from '../../../../../.vowen/scripts/ai/bounded-reader/types.mts'

describe('bounded-reader/types', () => {
  it('exports expected bounded reader constants', () => {
    assert.equal(READER_PROMPT_VERSION, 1)
    assert.equal(READER_MAX_DIGEST_BYTES, 8192)
    assert.equal(READER_MAX_INPUT_BYTES, 262_144)
    assert.equal(READER_CACHE_TTL_MS, 86_400_000)
  })

  it('supports ReaderSource, ReaderDigest, and ReaderIdentity shapes', () => {
    const source: ReaderSource = {
      path: 'README.md',
      content: '# Hello',
      sha256: 'abc123',
    }
    const digest: ReaderDigest = {
      summary: 'Summary text',
      citations: [{ path: source.path, startLine: 1, endLine: 1 }],
      limitations: ['none'],
    }
    const identity: ReaderIdentity = {
      repository: '/repo',
      question: 'What does this do?',
      provider: 'anthropic',
      model: 'claude',
      sources: [{ path: source.path, sha256: source.sha256 }],
      maxDigestBytes: READER_MAX_DIGEST_BYTES,
    }

    assert.equal(digest.citations[0]?.path, 'README.md')
    assert.equal(identity.sources[0]?.sha256, 'abc123')
    assert.equal(identity.maxDigestBytes, READER_MAX_DIGEST_BYTES)
  })
})
