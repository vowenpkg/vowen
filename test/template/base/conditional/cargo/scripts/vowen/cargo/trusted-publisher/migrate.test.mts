import assert from 'node:assert/strict'
import test from 'node:test'

import {
  migrateCargoPublisher,
  type CargoMigrationRegistry,
  type CargoPublisherBinding,
} from '../../../../../../../../../template/base/conditional/cargo/scripts/vowen/cargo/trusted-publisher/migrate.mts'

function makeBinding(
  overrides: Partial<CargoPublisherBinding> = {},
): CargoPublisherBinding {
  return {
    crate: 'demo-crate',
    environment: 'release',
    id: 1,
    repository_name: 'demo',
    repository_owner: 'acme',
    workflow_filename: 'release.yml',
    ...overrides,
  }
}

function makeRegistry(initial: CargoPublisherBinding[]): {
  created: CargoPublisherBinding[]
  removed: number[]
  registry: CargoMigrationRegistry
} {
  let rows = [...initial]
  const created: CargoPublisherBinding[] = []
  const removed: number[] = []
  let nextId = Math.max(0, ...rows.map(row => row.id)) + 1
  return {
    created,
    removed,
    registry: {
      async list() {
        return rows
      },
      async create(binding) {
        created.push(binding)
        rows = [...rows, { ...binding, id: nextId++ }]
      },
      async remove(id) {
        removed.push(id)
        rows = rows.filter(row => row.id !== id)
      },
    },
  }
}

test('migrateCargoPublisher validates workflow filenames', async () => {
  const { registry } = makeRegistry([makeBinding()])
  await assert.rejects(
    migrateCargoPublisher(
      {
        crate: 'demo-crate',
        from: '.github/workflows/release.yml',
        to: 'publish.yml',
      },
      registry,
    ),
    /YAML basename/,
  )
  await assert.rejects(
    migrateCargoPublisher(
      { crate: 'demo-crate', from: 'release.yml', to: 'publish.txt' },
      registry,
    ),
    /YAML basename/,
  )
})

test('migrateCargoPublisher validates registry bindings', async () => {
  await assert.rejects(
    migrateCargoPublisher(
      { crate: 'demo-crate', from: 'release.yml', to: 'publish.yml' },
      makeRegistry([
        makeBinding({ id: 1 }),
        makeBinding({ id: 1, workflow_filename: 'other.yml' }),
      ]).registry,
    ),
    /duplicate identities/,
  )

  await assert.rejects(
    migrateCargoPublisher(
      { crate: 'demo-crate', from: 'release.yml', to: 'publish.yml' },
      makeRegistry([makeBinding({ id: 0 })]).registry,
    ),
    /identity is incomplete/,
  )

  await assert.rejects(
    migrateCargoPublisher(
      { crate: 'demo-crate', from: 'release.yml', to: 'publish.yml' },
      makeRegistry([makeBinding({ repository_owner: '' })]).registry,
    ),
    /identity is incomplete/,
  )

  const restricted = {
    ...makeBinding(),
    extra_restriction: true,
  } as CargoPublisherBinding
  await assert.rejects(
    migrateCargoPublisher(
      { crate: 'demo-crate', from: 'release.yml', to: 'publish.yml' },
      makeRegistry([restricted]).registry,
    ),
    /unsupported restrictions/,
  )

  await assert.rejects(
    migrateCargoPublisher(
      { crate: 'demo-crate', from: 'release.yml', to: 'publish.yml' },
      makeRegistry([makeBinding({ crate: 'other-crate' })]).registry,
    ),
    /returned another crate/,
  )
})

test('migrateCargoPublisher handles absent, ambiguous, current, and planned states', async () => {
  await assert.rejects(
    migrateCargoPublisher(
      { crate: 'demo-crate', from: 'missing.yml', to: 'publish.yml' },
      makeRegistry([makeBinding()]).registry,
    ),
    /source is absent or ambiguous/,
  )

  await assert.rejects(
    migrateCargoPublisher(
      { crate: 'demo-crate', from: 'release.yml', to: 'publish.yml' },
      makeRegistry([makeBinding({ id: 1 }), makeBinding({ id: 2 })]).registry,
    ),
    /source is absent or ambiguous/,
  )

  assert.deepEqual(
    await migrateCargoPublisher(
      { crate: 'demo-crate', from: 'release.yml', to: 'release.yml' },
      makeRegistry([makeBinding()]).registry,
    ),
    { status: 'current', from: 'release.yml', to: 'release.yml' },
  )

  await assert.rejects(
    migrateCargoPublisher(
      { crate: 'demo-crate', from: 'release.yml', to: 'publish.yaml' },
      makeRegistry([
        makeBinding({ id: 1, workflow_filename: 'release.yml' }),
        makeBinding({ id: 2, workflow_filename: 'publish.yaml' }),
        makeBinding({ id: 3, workflow_filename: 'publish.yaml' }),
      ]).registry,
    ),
    /destination is ambiguous/,
  )

  const dryRun = makeRegistry([makeBinding({ environment: null })])
  assert.deepEqual(
    await migrateCargoPublisher(
      { crate: 'demo-crate', from: 'release.yml', to: 'publish.yml' },
      dryRun.registry,
    ),
    { status: 'planned', from: 'release.yml', to: 'publish.yml' },
  )
  assert.equal(dryRun.created.length, 0)
  assert.equal(dryRun.removed.length, 0)
})

test('migrateCargoPublisher enforces configuration limit and performs full migration', async () => {
  await assert.rejects(
    migrateCargoPublisher(
      {
        apply: true,
        crate: 'demo-crate',
        from: 'release.yml',
        to: 'publish.yml',
      },
      makeRegistry([
        makeBinding({ id: 1, workflow_filename: 'release.yml' }),
        makeBinding({ id: 2, workflow_filename: 'a.yml' }),
        makeBinding({ id: 3, workflow_filename: 'b.yml' }),
        makeBinding({ id: 4, workflow_filename: 'c.yml' }),
        makeBinding({ id: 5, workflow_filename: 'd.yml' }),
      ]).registry,
    ),
    /configuration limit/,
  )

  const state = makeRegistry([
    makeBinding({
      id: 10,
      environment: undefined,
      workflow_filename: 'release.yml',
    }),
  ])
  assert.deepEqual(
    await migrateCargoPublisher(
      {
        apply: true,
        crate: 'demo-crate',
        from: 'release.yml',
        to: 'publish.yml',
      },
      state.registry,
    ),
    { status: 'migrated', from: 'release.yml', to: 'publish.yml' },
  )
  assert.equal(state.created.length, 1)
  assert.equal(state.created[0]?.workflow_filename, 'publish.yml')
  assert.deepEqual(state.removed, [10])

  const preExisting = makeRegistry([
    makeBinding({
      id: 10,
      environment: null,
      workflow_filename: 'release.yml',
    }),
    makeBinding({
      id: 11,
      environment: undefined,
      workflow_filename: 'publish.yml',
    }),
  ])
  assert.deepEqual(
    await migrateCargoPublisher(
      {
        apply: true,
        crate: 'demo-crate',
        from: 'release.yml',
        to: 'publish.yml',
      },
      preExisting.registry,
    ),
    { status: 'migrated', from: 'release.yml', to: 'publish.yml' },
  )
  assert.equal(preExisting.created.length, 0)
  assert.deepEqual(preExisting.removed, [10])
})

test('migrateCargoPublisher detects post-create and post-remove verification failures', async () => {
  const source = makeBinding({ id: 1, workflow_filename: 'release.yml' })
  const dest = makeBinding({ id: 2, workflow_filename: 'publish.yml' })

  await assert.rejects(
    migrateCargoPublisher(
      {
        apply: true,
        crate: 'demo-crate',
        from: 'release.yml',
        to: 'publish.yml',
      },
      {
        async list() {
          return [source]
        },
        async create() {},
        async remove() {},
      },
    ),
    /replacement did not verify/,
  )

  let step = 0
  await assert.rejects(
    migrateCargoPublisher(
      {
        apply: true,
        crate: 'demo-crate',
        from: 'release.yml',
        to: 'publish.yml',
      },
      {
        async list() {
          step += 1
          if (step === 1) {
            return [source]
          }
          return [source, dest]
        },
        async create() {},
        async remove() {},
      },
    ),
    /migration did not verify/,
  )
})
