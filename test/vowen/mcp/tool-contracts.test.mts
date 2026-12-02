import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { stateStore } from '../../../src/vowen/mcp/state.mts'
import { service } from '../../../src/vowen/mcp/tools.mts'

function fixture(t, now = () => 100) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-contract-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const store = stateStore(home, now)
  return { home, store, api: service(store, now) }
}

test('MCP validates numeric, string and collection boundaries before recording any events', t => {
  const { store, api } = fixture(t)
  const before = readdirSync(store.directory).toSorted()
  const invalid: Array<[string, unknown]> = [
    ['usage_stats', true],
    ['usage_stats', 42],
    ['usage_stats', () => ({})],
    ['suggest_snippets', Object.create({ query: 'utility' })],
    ['suggest_snippets', { query: undefined }],
    ['suggest_snippets', { query: '   ' }],
    ['suggest_snippets', { query: 'utility', limit: 0 }],
    ['suggest_snippets', { query: 'utility', limit: Number.NaN }],
    ['suggest_snippets', { query: 'utility', limit: Infinity }],
    [
      'suggest_snippets',
      { query: 'utility', limit: Number.MAX_SAFE_INTEGER + 1 },
    ],
    ['record_use', { id: 'utility/sha256', eventId: '' }],
    ['record_use', { id: 'utility/sha256', eventId: 'x'.repeat(1001) }],
    ['set_status', { id: 'utility/sha256', status: '' }],
    ['set_status', { id: 'utility/sha256', status: 'x'.repeat(1001) }],
    ['review_lifecycle', { inactiveDays: 0 }],
    ['review_lifecycle', { inactiveDays: 3651 }],
    ['review_lifecycle', { restoreUses: 0 }],
    ['review_lifecycle', { restoreUses: 101 }],
    ['review_lifecycle', { pinned: false }],
    ['review_lifecycle', { pinned: [''] }],
    ['review_lifecycle', { pinned: [1] }],
    [
      'review_lifecycle',
      { pinned: Array.from({ length: 1001 }, () => 'utility/sha256') },
    ],
  ]
  for (const [name, args] of invalid) {
    assert.throws(() => api.call(name, args), undefined, name)
  }
  assert.deepEqual(readdirSync(store.directory).toSorted(), before)
  assert.deepEqual(api.call('usage_stats').entries, [])
  assert.doesNotThrow(() =>
    api.call('suggest_snippets', { query: 'x'.repeat(1000) }),
  )
  assert.doesNotThrow(() =>
    api.call('review_lifecycle', {
      inactiveDays: 3650,
      restoreUses: 100,
      pinned: [],
    }),
  )
  assert.doesNotThrow(() =>
    api.call('review_lifecycle', {
      inactiveDays: 1,
      restoreUses: 1,
      pinned: Array.from({ length: 1000 }, () => 'utility/sha256'),
    }),
  )
  assert.equal(
    api.call('record_use', { id: 'utility/sha256', eventId: 'x'.repeat(1000) })
      .recorded,
    true,
  )
  assert.equal(store.stats().get('utility/sha256').copied, 1)
})

test('MCP suggestions honor inclusive limits, deterministic ranking and recoverable removed status', t => {
  const { store, api } = fixture(t)
  const one = api.call(
    'suggest_snippets',
    Object.freeze({ query: 'UTILITY', limit: 1 }),
  )
  const normal = api.call('suggest_snippets', { query: 'utility' })
  const many = api.call('suggest_snippets', { query: 'utility', limit: 30 })
  assert.equal(one.snippets.length, 1)
  assert.equal(normal.snippets.length, 10)
  assert.equal(many.snippets.length, 30)
  assert.equal(one.snippets[0].id, normal.snippets[0].id)
  assert.deepEqual(
    normal.snippets.map(item => item.id),
    many.snippets.slice(0, 10).map(item => item.id),
  )
  for (let index = 1; index < many.snippets.length; index += 1) {
    const previous = many.snippets[index - 1]
    const current = many.snippets[index]
    assert.ok(previous.score >= current.score)
    if (previous.score === current.score) {
      assert.ok(previous.id.localeCompare(current.id) <= 0)
    }
  }
  const id = one.snippets[0].id
  assert.equal(store.stats().get(id).copied, 0)
  api.call('set_status', { id, status: 'removed' })
  const removed = api.call('get_snippet', { id })
  assert.equal(removed.status, 'removed')
  assert.ok(removed.sources.length > 0)
  assert.equal(
    api
      .call('suggest_snippets', { query: 'utility', limit: 30 })
      .snippets.some(item => item.id === id),
    false,
  )
  api.call('set_status', { id, status: 'active' })
  assert.equal(api.call('get_snippet', { id }).status, 'active')
  assert.equal(
    api.call('suggest_snippets', { query: 'utility', limit: 1 }).snippets[0].id,
    id,
  )
})

test('MCP preview reports conflicts and dependency context while preserving caller files and arguments', t => {
  const { store, api } = fixture(t)
  const repo = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-preview-')),
  )
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const custom = 'caller-owned settings\n'
  writeFileSync(path.join(repo, '.editorconfig'), custom)
  const ids = Object.freeze(['settings/editorconfig', 'utility/read-json'])
  const input = Object.freeze({ root: repo, ids })
  const result = api.call('preview_inline', input)
  assert.equal(result.root, repo)
  assert.ok(
    result.changes.some(
      change => change.file === '.editorconfig' && change.status === 'conflict',
    ),
  )
  assert.ok(result.changes.some(change => change.file.endsWith('.test.mts')))
  assert.deepEqual(
    result.context.map(entry => entry.id),
    [...ids],
  )
  assert.equal(readFileSync(path.join(repo, '.editorconfig'), 'utf8'), custom)
  assert.deepEqual(readdirSync(repo), ['.editorconfig'])
  assert.deepEqual(input, {
    root: repo,
    ids: ['settings/editorconfig', 'utility/read-json'],
  })
  for (const id of ids) {
    assert.equal(store.stats().get(id).previewed, 1)
    assert.equal(store.stats().get(id).copied, 0)
  }
  const saved = readdirSync(store.directory)
    .map(file => readFileSync(path.join(store.directory, file), 'utf8'))
    .join('')
  assert.equal(saved.includes(repo), false)
  assert.equal(saved.includes(custom), false)
})

test('MCP snippet inspection supplies executable project-owned source without counting a copy', async t => {
  const { home, store, api } = fixture(t)
  const result = api.call('get_snippet', { id: 'utility/sha256' })
  assert.equal(result.referenceOnly, false)
  assert.equal(result.functionOnly, false)
  assert.equal(
    result.command,
    'vowen inline utility/sha256 --root <repo> --dry-run',
  )
  const source = result.sources.find(
    item => item.target === '.vowen/scripts/lib/sha256.mjs',
  )
  assert.ok(source)
  const consumer = path.join(home, 'owned-hash.mjs')
  writeFileSync(consumer, source.source)
  const { sha256 } = await import(pathToFileURL(consumer).href)
  assert.equal(
    sha256('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  )
  assert.equal(store.stats().get(result.id).inspected, 1)
  assert.equal(store.stats().get(result.id).copied, 0)
})

test('MCP lifecycle review uses inclusive time boundaries, reset status time, pins and active dependencies', t => {
  const day = 86_400_000
  let now = 100
  const { store, api } = fixture(t, () => now)
  const id = 'utility/sha256'
  now += day
  api.call('record_use', { id, eventId: 'observed-copy' })
  now += day - 1
  const recommendation = options =>
    api
      .call('review_lifecycle', options)
      .recommendations.find(entry => entry.id === id)
  assert.equal(recommendation({ inactiveDays: 1 }), undefined)
  now += 1
  assert.equal(recommendation({ inactiveDays: 1 }).to, 'archived')
  api.call('set_status', { id, status: 'active' })
  now += day - 1
  assert.equal(recommendation({ inactiveDays: 1 }), undefined)
  now += 1
  assert.equal(recommendation({ inactiveDays: 1 }).to, 'archived')
  assert.equal(recommendation({ inactiveDays: 1, pinned: [id] }), undefined)
  api.call('set_status', { id: 'utility/read-json', status: 'removed' })
  const before = readdirSync(store.directory).toSorted()
  const result = api.call('review_lifecycle', { inactiveDays: 1 })
  assert.equal(
    result.recommendations.some(entry => entry.id === 'utility/read-json'),
    false,
  )
  assert.equal(
    result.recommendations.some(entry => entry.id === 'utility/run-check'),
    false,
  )
  assert.deepEqual(readdirSync(store.directory).toSorted(), before)
})

test('MCP legacy store counts restore archives while explicit reset counts remain authoritative', () => {
  const id = 'utility/promises/debounce'
  for (const [record, restored] of [
    [{ copied: 2 }, true],
    [{ copied: 20, copiesSinceStatus: 0 }, false],
    [{ copied: 20, copiesSinceStatus: 1 }, false],
    [{ copied: 20, copiesSinceStatus: 2 }, true],
  ] as const) {
    const usage = Object.freeze({
      suggested: 0,
      inspected: 0,
      previewed: 0,
      status: 'archived',
      ...record,
    })
    const records = new Map([[id, usage]])
    const api = service(
      {
        startedAt: 100,
        stats: () => records,
        record() {
          throw new Error('Review must not write to the legacy store')
        },
      },
      () => 500,
    )
    const result = api
      .call('review_lifecycle')
      .recommendations.find(entry => entry.id === id)
    assert.equal(Boolean(result), restored)
    if (restored) {
      assert.equal(result.to, 'active')
      assert.equal(result.usage, usage)
    }
    assert.equal(
      api
        .call('review_lifecycle', { restoreUses: 3 })
        .recommendations.some(entry => entry.id === id),
      false,
    )
    assert.equal(
      api
        .call('review_lifecycle', { pinned: [id] })
        .recommendations.some(entry => entry.id === id),
      false,
    )
    assert.deepEqual([...records], [[id, usage]])
  }
})
