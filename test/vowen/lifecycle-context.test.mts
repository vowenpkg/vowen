import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { classifyCatalog } from '../../scripts/quality/classify.mts'
import { catalog, select } from '../../src/vowen/catalog.mts'

const read = (relative: string) =>
  JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8'))

test('maintained integration blocks archive their dependency closures while useful independent tools remain active', () => {
  const overrides = read('../../src/vowen/catalog/lifecycle-overrides.json')
  const result = classifyCatalog({
    audit: read('../../packages/check/quality/modules.json'),
    manifest: read('../../src/vowen/catalog/manifest.json'),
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

test('lifecycle classification covers archive reasons and review readiness', () => {
  const modules = [
    {
      id: 'retained.mjs',
      recommendation: 'Retain in archive',
      findings: [],
      rationale: 'Specialized infrastructure.',
      tests: [],
    },
    {
      id: 'adapted.mjs',
      recommendation: 'Promote selectively',
      findings: [],
      rationale: 'Needs local storage context.',
      tests: [],
      storageCoupling: true,
    },
    {
      id: 'tested.mjs',
      recommendation: 'Promote selectively',
      findings: [],
      rationale: 'Tested reusable behavior.',
      tests: [{ file: 'test.mts' }],
    },
    {
      id: 'defect.mjs',
      recommendation: 'Promote selectively',
      findings: ['known-defect'],
      rationale: 'Has a confirmed defect.',
      tests: [],
    },
  ]
  const result = classifyCatalog({
    audit: { modules },
    manifest: {
      entries: modules.map(module => ({
        id: `utility/${module.id.replace(/\.mjs$/, '')}`,
      })),
    },
    overrides: { schemaVersion: 1, entries: {} },
  })
  assert.equal(result.entries['utility/retained'].status, 'archived')
  assert.equal(
    result.entries['utility/retained'].readiness,
    'behavior review required',
  )
  assert.equal(
    result.entries['utility/adapted'].readiness,
    'context adaptation required',
  )
  assert.equal(
    result.entries['utility/tested'].readiness,
    'module behavior evidence',
  )
  assert.equal(
    result.entries['utility/defect'].reason,
    'Known defect; retain for repair before copying.',
  )
  assert.throws(
    () =>
      classifyCatalog({
        audit: { modules: [] },
        manifest: { entries: [{ id: 'known' }] },
        overrides: {
          schemaVersion: 1,
          entries: {
            missing: {
              status: 'archived',
              reason: 'Missing entry',
              readiness: 'review',
            },
          },
        },
      }),
    /Invalid lifecycle archive override: missing/,
  )
  assert.throws(
    () =>
      classifyCatalog({
        audit: { modules: [] },
        manifest: { entries: [{ id: 'entry', dependencies: ['missing'] }] },
        overrides: { schemaVersion: 1, entries: {} },
      }),
    /Unknown lifecycle dependency: entry -> missing/,
  )
})

test('lifecycle refuses override files from unsupported schema versions', () => {
  assert.throws(
    () =>
      classifyCatalog({
        audit: { modules: [] },
        manifest: { entries: [] },
        overrides: { schemaVersion: 2, entries: {} },
      }),
    /Unsupported lifecycle override version/,
  )
})
