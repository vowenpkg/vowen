import assert from 'node:assert/strict'
import test from 'node:test'

import {
  parseWebHits,
  toSourceItem,
} from '../../../../../../.vowen/scripts/researching-recency/lib/sources/web.mts'

test('toSourceItem maps full WebHit fields', () => {
  const item = toSourceItem(
    {
      title: 'Release Notes',
      url: 'https://example.com/release',
      snippet: 'Summary of changes',
      publishedAt: '2026-11-01T00:00:00Z',
      source: 'Example Blog',
    },
    0,
  )

  assert.deepEqual(item, {
    itemId: 'https://example.com/release',
    source: 'web',
    title: 'Release Notes',
    body: 'Summary of changes',
    url: 'https://example.com/release',
    container: 'Example Blog',
    publishedAt: '2026-11-01T00:00:00Z',
    engagement: {},
    snippet: 'Summary of changes',
    metadata: {},
  })
})

test('toSourceItem applies fallbacks for missing or empty optional fields', () => {
  const item = toSourceItem(
    {
      title: 'Fallback Title',
      url: '',
      snippet: '',
      publishedAt: '',
      source: '',
    },
    3,
  )

  assert.deepEqual(item, {
    itemId: 'web:3',
    source: 'web',
    title: 'Fallback Title',
    body: '',
    url: '',
    container: 'Web',
    publishedAt: undefined,
    engagement: {},
    snippet: 'Fallback Title',
    metadata: {},
  })

  const empty = toSourceItem({}, 7)
  assert.deepEqual(empty, {
    itemId: 'web:7',
    source: 'web',
    title: '',
    body: '',
    url: '',
    container: 'Web',
    publishedAt: undefined,
    engagement: {},
    snippet: '',
    metadata: {},
  })
})

test('parseWebHits parses a bare array and drops malformed or url-less hits', () => {
  const input = JSON.stringify([
    null,
    'not-an-object',
    { title: 'No URL' },
    { title: 'Empty URL', url: '' },
    {
      title: 'Valid Hit',
      url: 'https://example.com/a',
      snippet: 'Details',
    },
  ])

  const items = parseWebHits(input)
  assert.equal(items.length, 1)
  assert.equal(items[0]?.itemId, 'https://example.com/a')
  assert.equal(items[0]?.title, 'Valid Hit')
  assert.equal(items[0]?.container, 'Web')
})

test('parseWebHits parses a { hits: [...] } wrapper', () => {
  const input = JSON.stringify({
    hits: [
      { title: 'Wrapped', url: 'https://example.com/wrapped', source: 'Docs' },
    ],
  })

  const items = parseWebHits(input)
  assert.equal(items.length, 1)
  assert.equal(items[0]?.url, 'https://example.com/wrapped')
  assert.equal(items[0]?.container, 'Docs')
  assert.equal(items[0]?.snippet, 'Wrapped')
})

test('parseWebHits returns empty array for invalid JSON or unsupported shapes', () => {
  assert.deepEqual(parseWebHits('{invalid json'), [])
  assert.deepEqual(parseWebHits('null'), [])
  assert.deepEqual(parseWebHits('"hello"'), [])
  assert.deepEqual(parseWebHits('123'), [])
  assert.deepEqual(parseWebHits('{}'), [])
  assert.deepEqual(parseWebHits('{"hits": "not-an-array"}'), [])
})
