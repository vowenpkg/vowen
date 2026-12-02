import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  LIFECYCLE_STATUS,
  USAGE_EVENT_KIND,
  applyUsageEvent,
  stateStore,
} from '../../../src/vowen/mcp/state.mts'
import { catalog, SOURCE } from '../../../src/vowen/catalog.mts'
import { readFileSync } from 'node:fs'
import { service } from '../../../src/vowen/mcp/tools.mts'

function fixture(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-state-errors-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return home
}

test('state store defaults to VOWEN_HOME when no home argument is supplied', t => {
  const home = fixture(t)
  const previous = process.env.VOWEN_HOME
  process.env.VOWEN_HOME = home
  t.after(() => {
    if (previous === undefined) {
      delete process.env.VOWEN_HOME
    } else {
      process.env.VOWEN_HOME = previous
    }
  })
  assert.equal(stateStore().directory, path.join(home, 'state/mcp'))
})

test('state store falls back to the OS home when VOWEN_HOME is empty', t => {
  const home = fixture(t)
  const previousVowenHome = process.env.VOWEN_HOME
  const previousHome = process.env.HOME
  process.env.VOWEN_HOME = ''
  process.env.HOME = home
  t.after(() => {
    if (previousVowenHome === undefined) {
      delete process.env.VOWEN_HOME
    } else {
      process.env.VOWEN_HOME = previousVowenHome
    }
    if (previousHome === undefined) {
      delete process.env.HOME
    } else {
      process.env.HOME = previousHome
    }
  })
  assert.equal(stateStore().directory, path.join(home, '.vowen/state/mcp'))
})

test('tracking metadata rejects invalid timestamps and non-file records', t => {
  for (const value of [null, 'yesterday', undefined]) {
    const home = fixture(t)
    const directory = path.join(home, 'state/mcp')
    mkdirSync(directory, { recursive: true })
    writeFileSync(
      path.join(directory, 'started.json'),
      JSON.stringify({ startedAt: value }),
    )
    assert.throws(() => stateStore(home), /tracking start time/)
  }
  const home = fixture(t)
  mkdirSync(path.join(home, 'state/mcp/started.json'), { recursive: true })
  assert.throws(() => stateStore(home), /tracking metadata/)
})

test('usage state rejects unknown writes, ignores unrelated files and rejects symlink events', t => {
  const home = fixture(t)
  const store = stateStore(home, () => 10)
  const before = readdirSync(store.directory)
  assert.throws(() => store.record('utility/sha256', 'unknown', 'event'))
  assert.deepEqual(readdirSync(store.directory), before)
  writeFileSync(path.join(store.directory, 'notes.txt'), 'not usage data')
  assert.deepEqual([...store.stats()], [])
  const external = path.join(home, 'external.json')
  writeFileSync(external, '{}')
  symlinkSync(
    external,
    path.join(store.directory, '00000000-0000-0000-0000-000000000001.json'),
  )
  assert.throws(() => store.stats(), /usage file/)
})

test('legacy usage events retain stable counters and status ordering', t => {
  const store = stateStore(fixture(t), () => 10)
  const events = [
    { id: 'utility/sha256', kind: 'copied', at: 11 },
    { id: 'utility/sha256', kind: 'archived', at: 12, order: '1' },
    { id: 'utility/sha256', kind: 'copied', at: 12, order: '2' },
    { id: 'utility/sha256', kind: 'unrecognized', at: 13 },
  ]
  events.forEach((event, index) =>
    writeFileSync(
      path.join(
        store.directory,
        `00000000-0000-0000-0000-${String(index).padStart(12, '0')}.json`,
      ),
      JSON.stringify(event),
    ),
  )
  const stats = store.stats().get('utility/sha256')
  assert.equal(stats.copied, 2)
  assert.equal(stats.status, 'archived')
  assert.equal(stats.copiesSinceStatus, 1)
  assert.equal(stats.lastUsedAt, 12)
})

test('invalid MCP tool arguments never create usage events', t => {
  const store = stateStore(fixture(t))
  const api = service(store)
  const before = readdirSync(store.directory)
  const cases = [
    ['unknown', {}],
    ['suggest_snippets', null],
    ['suggest_snippets', []],
    ['suggest_snippets', {}],
    ['suggest_snippets', { query: '' }],
    ['suggest_snippets', { query: '!!!' }],
    ['suggest_snippets', { query: 42 }],
    ['suggest_snippets', { query: 'x'.repeat(1001) }],
    ['suggest_snippets', { query: 'cache', limit: 31 }],
    ['suggest_snippets', { query: 'cache', limit: 1.5 }],
    ['set_status', { id: 'utility/sha256', status: 'other' }],
    ['preview_inline', { root: '/unused', ids: [] }],
    ['preview_inline', { root: '/unused', ids: 'utility/sha256' }],
    [
      'preview_inline',
      {
        root: '/unused',
        ids: Array.from({ length: 31 }, () => 'utility/sha256'),
      },
    ],
    ['preview_inline', { root: '/unused', ids: [false] }],
  ]
  for (const [name, args] of cases) {
    assert.throws(() => api.call(name, args))
  }
  assert.deepEqual(readdirSync(store.directory), before)
})

test('MCP distinguishes copyable functions, hook source and reference-only material', t => {
  const store = stateStore(fixture(t), () => 100)
  const api = service(store)
  const snippets = new Set(catalog().map(entry => entry.id))
  const audit = JSON.parse(
    readFileSync(
      path.join(SOURCE, 'packages/check/quality/modules.json'),
      'utf8',
    ),
  )
  const reference = audit.modules.find(
    entry => !snippets.has('utility/' + entry.id.slice(0, -4)),
  )
  assert.ok(reference)
  const referenceId = 'reference/' + reference.id
  const result = api.call('get_snippet', { id: referenceId })
  assert.equal(result.referenceOnly, true)
  assert.equal(result.command, null)
  assert.ok(result.sources.length > 0)
  const functionResult = api.call('get_snippet', { id: 'function/array-chunk' })
  assert.equal(functionResult.functionOnly, true)
  assert.equal(
    functionResult.command,
    'vowen codemod array-chunk --file <relative-file> --root <repo> --dry-run',
  )
  const hook = api.call('get_snippet', { id: 'hook/check' })
  assert.equal(hook.referenceOnly, false)
  assert.ok(hook.sources.length > 0)
  const aiArchive = api.call('get_snippet', { id: 'reference/cli/prim-ai' })
  assert.equal(aiArchive.status, 'archived')
  assert.equal(aiArchive.referenceOnly, true)
  assert.equal(aiArchive.command, null)
  assert.equal(aiArchive.sources.length, 2)
  assert.ok(
    api
      .call('suggest_snippets', { query: 'prim-ai' })
      .snippets.some(entry => entry.id === aiArchive.id),
  )
  const root = fixture(t)
  assert.throws(() => api.call('preview_inline', { root, ids: [referenceId] }))
  assert.throws(() => api.call('preview_inline', { root, ids: [aiArchive.id] }))
  api.call('set_status', { id: 'utility/sha256', status: 'removed' })
  assert.throws(() =>
    api.call('preview_inline', { root, ids: ['utility/sha256'] }),
  )
  assert.throws(() => api.call('review_lifecycle', { pinned: ['unknown'] }))
  assert.deepEqual(readdirSync(root), [])
  const stats = api.call('usage_stats')
  assert.equal(stats.trackingSince, 100)
  assert.equal(
    stats.entries.find(entry => entry.id === referenceId).inspected,
    1,
  )
  assert.equal(stats.entries.find(entry => entry.id === referenceId).copied, 0)
})

test('usage state exports frozen lifecycle/event enums and applyUsageEvent reducer', () => {
  assert.equal(Object.isFrozen(LIFECYCLE_STATUS), true)
  assert.equal(Object.isFrozen(USAGE_EVENT_KIND), true)
  assert.deepEqual(LIFECYCLE_STATUS, {
    ACTIVE: 'active',
    ARCHIVED: 'archived',
    REMOVED: 'removed',
  })
  assert.deepEqual(USAGE_EVENT_KIND, {
    SUGGESTED: 'suggested',
    INSPECTED: 'inspected',
    PREVIEWED: 'previewed',
    COPIED: 'copied',
    ACTIVE: 'active',
    ARCHIVED: 'archived',
    REMOVED: 'removed',
  })

  let stats = applyUsageEvent(undefined, {
    kind: USAGE_EVENT_KIND.SUGGESTED,
    at: 10,
  })
  stats = applyUsageEvent(stats, { kind: USAGE_EVENT_KIND.INSPECTED, at: 11 })
  stats = applyUsageEvent(stats, { kind: USAGE_EVENT_KIND.PREVIEWED, at: 12 })
  stats = applyUsageEvent(stats, { kind: USAGE_EVENT_KIND.COPIED, at: 13 })
  assert.deepEqual(stats, {
    suggested: 1,
    inspected: 1,
    previewed: 1,
    copied: 1,
    lastUsedAt: 13,
    copiesSinceStatus: 1,
  })

  stats = applyUsageEvent(stats, { kind: LIFECYCLE_STATUS.ARCHIVED, at: 14 })
  assert.equal(stats.status, 'archived')
  assert.equal(stats.statusAt, 14)
  assert.equal(stats.copiesSinceStatus, 0)

  // Unrecognized or non-counter event kinds (including 'status') do not mutate stats
  const before = { ...stats }
  applyUsageEvent(stats, { kind: 'status', at: 15 })
  applyUsageEvent(stats, { kind: 'unrecognized', at: 16 })
  assert.deepEqual(stats, before)
})
