import assert from 'node:assert/strict'
import test from 'node:test'

import {
  dedupeItems,
  getNgrams,
  hybridSimilarity,
  itemText,
  jaccardSimilarity,
  normalizeText,
  preparedSimilarity,
  prepareText,
  tokenJaccard,
} from '../../../../../.vowen/scripts/researching-recency/lib/dedupe.mts'
import type { SourceItem } from '../../../../../.vowen/scripts/researching-recency/lib/types.mts'

function makeItem(overrides: Partial<SourceItem> = {}): SourceItem {
  return {
    itemId: 'id-1',
    source: 'github',
    title: '',
    body: '',
    url: 'https://example.com/1',
    engagement: {},
    snippet: '',
    metadata: {},
    ...overrides,
  }
}

test('normalizeText lowercases, strips punctuation, and collapses whitespace', () => {
  assert.equal(normalizeText('  Hello,  WORLD!!  v1.2  '), 'hello world v1 2')
  assert.equal(normalizeText('---'), '')
})

test('getNgrams handles empty, short, custom-n, and normal strings', () => {
  assert.deepEqual([...getNgrams('')], [])
  assert.deepEqual([...getNgrams('!!!')], [])
  assert.deepEqual([...getNgrams('ab')], ['ab'])
  assert.deepEqual([...getNgrams('abc')], ['abc'])
  assert.deepEqual([...getNgrams('hello')], ['hel', 'ell', 'llo'])
  assert.deepEqual([...getNgrams('hello', 5)], ['hello'])
  assert.deepEqual([...getNgrams('hi', 5)], ['hi'])
})

test('jaccardSimilarity handles empty, disjoint, partial, and identical sets', () => {
  assert.equal(jaccardSimilarity(new Set(), new Set()), 0)
  assert.equal(jaccardSimilarity(new Set(['a']), new Set()), 0)
  assert.equal(jaccardSimilarity(new Set(), new Set(['a'])), 0)
  assert.equal(jaccardSimilarity(new Set(['a', 'b']), new Set(['c', 'd'])), 0)
  assert.equal(
    jaccardSimilarity(new Set(['a', 'b']), new Set(['b', 'c'])),
    1 / 3,
  )
  assert.equal(jaccardSimilarity(new Set(['a', 'b']), new Set(['a', 'b'])), 1)
})

test('tokenJaccard drops stopwords and single-char tokens', () => {
  assert.equal(
    tokenJaccard('the a of in rolldown bundler', 'bundler rolldown with a'),
    1,
  )
  assert.equal(tokenJaccard('the a in on', 'for with by'), 0)
  assert.equal(tokenJaccard('x y z', 'x y z'), 0)
})

test('hybridSimilarity returns max of trigram and token Jaccard', () => {
  const reorderedA = 'rolldown bundler release performance improvements'
  const reorderedB = 'improvements performance release bundler rolldown'
  assert.equal(hybridSimilarity(reorderedA, reorderedB), 1)
  assert.ok(
    hybridSimilarity('rolldown bundler', 'rolldown bundlers') >
      tokenJaccard('rolldown bundler', 'rolldown bundlers'),
  )
})

test('prepareText and preparedSimilarity match hybridSimilarity', () => {
  const a = prepareText('Vite 6 release notes and benchmarks')
  const b = prepareText('Vite 6 release notes benchmarks')
  assert.equal(
    preparedSimilarity(a, b),
    hybridSimilarity(
      'Vite 6 release notes and benchmarks',
      'Vite 6 release notes benchmarks',
    ),
  )
})

test('itemText joins title, body, author, and container', () => {
  assert.equal(
    itemText(
      makeItem({
        title: 'Title',
        body: 'Body',
        author: 'alice',
        container: 'r/rust',
      }),
    ),
    'Title Body alice r/rust',
  )
  assert.equal(itemText(makeItem({ title: 'Only title' })), 'Only title')
  assert.equal(itemText(makeItem()), '')
})

test('dedupeItems drops near-duplicates while keeping empty-text and distinct items', () => {
  const emptyA = makeItem({ itemId: 'empty-1' })
  const emptyB = makeItem({ itemId: 'empty-2' })
  const first = makeItem({
    itemId: 'first',
    title: 'Rolldown 1.0 beta release announcement',
    body: 'Fast Rust bundler for JavaScript',
    author: 'patak',
  })
  const duplicate = makeItem({
    itemId: 'dup',
    title: 'Rolldown 1.0 beta release announcement',
    body: 'Fast Rust bundler for JavaScript',
    author: 'patak',
  })
  const distinct = makeItem({
    itemId: 'distinct',
    title: 'Oxlint type-aware linting roadmap',
    body: 'Static analysis updates for TypeScript codebases',
    author: 'boshen',
  })

  const kept = dedupeItems([emptyA, first, emptyB, duplicate, distinct])
  assert.deepEqual(
    kept.map(item => item.itemId),
    ['empty-1', 'first', 'empty-2', 'distinct'],
  )

  const slightlyDifferent = makeItem({
    itemId: 'slight',
    title: 'Rolldown 1.0 beta release announcement!',
    body: 'Fast Rust bundler for JavaScript projects today',
    author: 'patak',
  })
  assert.equal(dedupeItems([first, slightlyDifferent], 0.99).length, 2)
  assert.equal(dedupeItems([first, slightlyDifferent], 0.5).length, 1)
})
