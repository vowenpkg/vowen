import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { classifyCatalog } from '../../scripts/quality/classify.mjs'
import { catalog, select } from '../../src/vowen/catalog.mjs'

const read = (relative: string) =>
  JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8'))

test('maintained integration blocks archive their dependency closures while useful independent tools remain active', () => {
  const overrides = read('../../catalog/lifecycle-overrides.json')
  const result = classifyCatalog({
    audit: read('../../catalog/quality/modules.json'),
    manifest: read('../../catalog/manifest.json'),
    overrides,
  })
  for (const id of Object.keys(overrides.entries)) {
    assert.equal(result.entries[id].status, 'archived', id)
    assert.ok(result.entries[id].blockedBy.includes(id), id)
  }
  for (const id of [
    'utility/dlx/detect',
    'utility/dlx/paths',
    'utility/fs/shared',
    'utility/fs/allowed-dirs-cache',
  ]) {
    assert.equal(result.entries[id].status, 'archived', id)
    assert.ok(result.entries[id].blockedBy.includes('utility/paths/socket'), id)
  }
  for (const id of [
    'utility/arrays/unique',
    'utility/strings/transform',
    'utility/paths/normalize',
    'utility/paths/predicates',
    'utility/cache/ttl/browser',
    'utility/fs/read-json-cache',
    'utility/process/spawn/timeout',
    'utility/process/spawn/kill-tree',
  ]) {
    assert.equal(result.entries[id].status, 'active', id)
    assert.equal(result.entries[id].blockedBy, undefined, id)
  }
  const active = catalog({ status: 'active' })
  for (const entry of active) {
    const closure = select([entry.id])
    assert.ok(
      closure.every(dependency => !overrides.entries[dependency.id]),
      entry.id,
    )
  }
})

test('archived utilities remain discoverable and explicitly selectable with their local dependency closure', () => {
  const archived = catalog({ status: 'archived' })
  assert.ok(archived.some(entry => entry.id === 'utility/dlx/paths'))
  const selected = select(['utility/dlx/paths'])
  const dlx = selected.find(entry => entry.id === 'utility/dlx/paths')
  assert.ok(dlx)
  assert.equal(dlx.status, 'archived')
  assert.equal(dlx.readiness, 'context adaptation required')
  assert.ok(Object.keys(dlx.files).includes('utilities/dlx/paths.mjs'))
  assert.ok(
    selected.some(
      entry =>
        entry.id === 'utility/paths/socket' && entry.status === 'archived',
    ),
  )
})

test('only explicit integration blocks propagate, including through dependency cycles', () => {
  const result = classifyCatalog({
    audit: {
      modules: [
        {
          id: 'defect.mjs',
          recommendation: '',
          findings: ['defect'],
          rationale: '',
          tests: [],
        },
      ],
    },
    manifest: {
      entries: [
        { id: 'integration' },
        { id: 'a', dependencies: ['b', 'integration'] },
        { id: 'b', dependencies: ['a'] },
        { id: 'utility/defect' },
        { id: 'independent', dependencies: ['utility/defect'] },
      ],
    },
    overrides: {
      schemaVersion: 1,
      entries: {
        integration: {
          status: 'archived',
          reason: 'Needs configured service.',
          readiness: 'context adaptation required',
        },
      },
    },
  })
  assert.equal(result.entries.a.status, 'archived')
  assert.equal(result.entries.b.status, 'archived')
  assert.deepEqual(result.entries.b.blockedBy, ['integration'])
  assert.equal(result.entries['utility/defect'].status, 'archived')
  assert.equal(result.entries.independent.status, 'active')
  assert.equal(result.modules['defect.mjs'].readiness, 'repair required')
})
