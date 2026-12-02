import assert from 'node:assert/strict'
import test from 'node:test'

import {
  LOW_SIGNAL_QUERY_TOKENS,
  normalizePhrase,
  prepareQuery,
  STOPWORDS,
  SYNONYMS,
  tokenOverlapRelevance,
  tokenize,
} from '../../../../../.vowen/scripts/researching-recency/lib/relevance.mts'

test('exports STOPWORDS, SYNONYMS, and LOW_SIGNAL_QUERY_TOKENS sets/maps', () => {
  assert.ok(STOPWORDS.has('the'))
  assert.ok(LOW_SIGNAL_QUERY_TOKENS.has('review'))
  assert.deepEqual(SYNONYMS.ts, ['typescript'])
})

test('tokenize strips punctuation, stopwords, single chars, expands synonyms, and ignores Object.prototype keys', () => {
  const tokens = tokenize('The a x TS + React, and constructor toString!')
  assert.ok(tokens.has('ts'))
  assert.ok(tokens.has('typescript'))
  assert.ok(tokens.has('react'))
  assert.ok(tokens.has('reactjs'))
  assert.ok(tokens.has('constructor'))
  assert.ok(tokens.has('tostring'))
  assert.ok(!tokens.has('the'))
  assert.ok(!tokens.has('a'))
  assert.ok(!tokens.has('x'))
})

test('normalizePhrase collapses punctuation and extra whitespace', () => {
  assert.equal(
    normalizePhrase('  Hello,  TypeScript-5.8!!  World  '),
    'hello typescript 5 8 world',
  )
})

test('prepareQuery separates informative tokens and falls back when all tokens are low-signal', () => {
  const mixed = prepareQuery('Best TypeScript 5.8 review')
  assert.equal(mixed.raw, 'Best TypeScript 5.8 review')
  assert.ok(mixed.informativeQueryTokens.has('typescript'))
  assert.ok(mixed.informativeQueryTokens.has('ts'))
  assert.ok(!mixed.informativeQueryTokens.has('best'))
  assert.ok(!mixed.informativeQueryTokens.has('review'))

  const genericOnly = prepareQuery('best review guide')
  assert.deepEqual(genericOnly.informativeQueryTokens, genericOnly.queryTokens)
})

test('tokenOverlapRelevance handles empty/stopword queries and zero-overlap documents', () => {
  assert.equal(tokenOverlapRelevance('', 'anything here'), 0.5)
  assert.equal(tokenOverlapRelevance('the and of', 'anything here'), 0.5)
  assert.equal(
    tokenOverlapRelevance('rust compiler', 'python packaging guide'),
    0,
  )
})

test('tokenOverlapRelevance scores exact single-word and multi-word phrase matches, synonyms, and prepared queries', () => {
  const prepared = prepareQuery('typescript compiler')
  const exactMulti = tokenOverlapRelevance(
    prepared,
    'New TypeScript compiler benchmark',
  )
  const nonContiguous = tokenOverlapRelevance(
    prepared,
    'Compiler improvements in TypeScript',
  )
  assert.ok(exactMulti > nonContiguous)
  assert.ok(exactMulti <= 1)

  const singleWord = tokenOverlapRelevance('claude', 'Claude release notes')
  assert.ok(singleWord >= 0.9)

  const viaSynonym = tokenOverlapRelevance('typescript', 'TS 5.8 release')
  assert.ok(viaSynonym > 0.5)
})

test('tokenOverlapRelevance expands concatenated hashtags and caps generic-only matches below 0.25', () => {
  const withTag = tokenOverlapRelevance('claude code', 'New release today', [
    'claudecode',
    'claude',
  ])
  const withoutTag = tokenOverlapRelevance('claude code', 'New release today')
  assert.equal(withoutTag, 0)
  assert.ok(withTag > 0.5)

  const emptyTags = tokenOverlapRelevance('claude', 'Claude update', [])
  assert.ok(emptyTags > 0.5)

  // Only low-signal query words match -> capped at <= 0.24
  const genericHit = tokenOverlapRelevance(
    'claude code review guide',
    'Complete review guide for beginners',
  )
  assert.ok(genericHit > 0)
  assert.ok(genericHit <= 0.24)
})
