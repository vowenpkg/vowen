import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import path from 'node:path'
import { classifyCatalog } from '../../../scripts/quality/classify.mts'

const lifecycleFile = new URL(
  '../../../src/vowen/src/vowen/catalog/lifecycle.json',
  import.meta.url,
)
const classifyScript = fileURLToPath(
  new URL('../../../scripts/quality/classify.mts', import.meta.url),
)

test('catalog classification records archive evidence and active readiness', () => {
  const result = classifyCatalog({
    audit: {
      modules: [
        {
          id: 'ready.mjs',
          recommendation: 'Keep',
          findings: [],
          rationale: 'Small and portable.',
          brandCoupling: false,
          storageCoupling: false,
          tests: ['behavior'],
        },
        {
          id: 'adapt.mjs',
          recommendation: 'Keep',
          findings: [],
          rationale: 'Needs repository context.',
          brandCoupling: true,
          storageCoupling: false,
          tests: [],
        },
        {
          id: 'defect.mjs',
          recommendation: 'Keep',
          findings: [{ id: 'bug' }],
          rationale: 'Known failure.',
          brandCoupling: false,
          storageCoupling: false,
          tests: [],
        },
        {
          id: 'archive.mjs',
          recommendation: 'Retain in archive',
          findings: [],
          rationale: 'Retained for reference.',
          brandCoupling: false,
          storageCoupling: false,
          tests: [],
        },
      ],
    },
    manifest: {
      entries: [
        { id: 'utility/ready', dependencies: [] },
        { id: 'utility/adapt', dependencies: [] },
        { id: 'utility/defect', dependencies: [] },
        { id: 'utility/archive', dependencies: [] },
        { id: 'module/replacement', dependencies: [] },
      ],
    },
    overrides: { schemaVersion: 1, entries: {} },
  })

  assert.equal(result.entries['utility/ready']?.status, 'active')
  assert.equal(
    result.entries['utility/ready']?.readiness,
    'module behavior evidence',
  )
  assert.equal(
    result.entries['utility/adapt']?.readiness,
    'context adaptation required',
  )
  assert.deepEqual(result.entries['utility/defect'], {
    status: 'archived',
    reason: 'Known defect; retain for repair before copying.',
    readiness: 'repair required',
  })
  assert.equal(result.entries['utility/archive']?.status, 'archived')
  assert.equal(result.entries['module/replacement']?.status, 'active')
})

test('catalog overrides propagate through integration dependencies and validate inputs', () => {
  const result = classifyCatalog({
    audit: {
      modules: [
        {
          id: 'base.mjs',
          recommendation: 'Keep',
          findings: [],
          rationale: 'Base.',
          brandCoupling: false,
          storageCoupling: false,
          tests: [],
        },
      ],
    },
    manifest: {
      entries: [
        { id: 'utility/base', dependencies: [] },
        { id: 'utility/consumer', dependencies: ['utility/base'] },
        { id: 'module/independent', dependencies: [] },
      ],
    },
    overrides: {
      schemaVersion: 1,
      entries: {
        'utility/base': {
          status: 'archived',
          reason: 'Requires porting.',
          readiness: 'context adaptation required',
        },
      },
    },
  })
  assert.deepEqual(result.entries['utility/consumer']?.blockedBy, [
    'utility/base',
  ])
  assert.equal(result.modules['base.mjs']?.status, 'archived')
  assert.equal(result.entries['module/independent']?.status, 'active')

  assert.throws(
    () =>
      classifyCatalog({
        audit: { modules: [] },
        manifest: { entries: [] },
        overrides: { schemaVersion: 2, entries: {} },
      }),
    /Unsupported lifecycle override version/u,
  )
  assert.throws(
    () =>
      classifyCatalog({
        audit: { modules: [] },
        manifest: {
          entries: [{ id: 'utility/x', dependencies: ['utility/missing'] }],
        },
        overrides: { schemaVersion: 1, entries: {} },
      }),
    /Unknown lifecycle dependency/u,
  )
  assert.throws(
    () =>
      classifyCatalog({
        audit: { modules: [] },
        manifest: { entries: [{ id: 'utility/x', dependencies: [] }] },
        overrides: {
          schemaVersion: 1,
          entries: {
            'utility/x': { status: 'active', reason: '', readiness: '' },
          },
        },
      }),
    /Invalid lifecycle archive override/u,
  )
})

test('catalog classification archives by recommendation and handles source suffixes', () => {
  const result = classifyCatalog({
    audit: {
      modules: [
        {
          id: 'legacy.cts',
          recommendation: 'Archive by default',
          findings: [],
          rationale: 'The maintained replacement is preferred.',
          brandCoupling: false,
          storageCoupling: false,
          tests: [],
        },
        {
          id: 'portable.cjs',
          recommendation: 'Keep',
          findings: [],
          rationale: 'Portable module.',
          brandCoupling: false,
          storageCoupling: false,
          tests: ['unit'],
        },
      ],
    },
    manifest: {
      entries: [
        { id: 'utility/legacy', dependencies: [] },
        { id: 'utility/portable', dependencies: [] },
      ],
    },
    overrides: { schemaVersion: 1, entries: {} },
  })

  assert.deepEqual(result.entries['utility/legacy'], {
    status: 'archived',
    reason: 'The maintained replacement is preferred.',
    readiness: 'behavior review required',
  })
  assert.equal(result.entries['utility/portable']?.status, 'active')
  assert.equal(
    result.entries['utility/portable']?.readiness,
    'module behavior evidence',
  )
})

test('classification CLI writes a complete lifecycle report', () => {
  const previous = readFileSync(lifecycleFile)
  try {
    const result = spawnSync(process.execPath, [classifyScript], {
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /active: \d+/u)
    assert.match(result.stdout, /archived: \d+/u)
    const report = JSON.parse(readFileSync(lifecycleFile, 'utf8'))
    assert.equal(report.schemaVersion, 1)
    assert.ok(Object.keys(report.entries).length > 0)
  } finally {
    writeFileSync(lifecycleFile, previous)
  }
})
