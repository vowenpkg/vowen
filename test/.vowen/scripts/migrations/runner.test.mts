import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createMigrationCheckpoint,
  inspectMigrationStep,
  runMigration,
  validateMigrationCheckpoint,
  validMigrationActiveStep,
  type Migration,
  type MigrationCheckpoint,
  type MigrationStep,
} from '../../../../.vowen/scripts/migrations/runner.mts'

function makeStep(
  id: string,
  inspectStates: Array<'complete' | 'pending'>,
  applyFn?: () => Promise<void>,
): {
  step: MigrationStep
  inspectCount: () => number
  applyCount: () => number
} {
  let inspects = 0
  let applies = 0
  return {
    step: {
      id,
      async inspect() {
        const index = Math.min(inspects, inspectStates.length - 1)
        inspects += 1
        return inspectStates[index]!
      },
      async apply() {
        applies += 1
        if (applyFn) {
          await applyFn()
        }
      },
    },
    inspectCount: () => inspects,
    applyCount: () => applies,
  }
}

function makeMigration(
  steps: MigrationStep[],
  overrides: Partial<Omit<Migration, 'steps'>> = {},
): Migration {
  return {
    id: 'mig-001',
    revision: 'rev-1',
    ...overrides,
    steps,
  }
}

test('createMigrationCheckpoint filters completed steps in plan order and handles active option', () => {
  const stepA = makeStep('a', ['complete']).step
  const stepB = makeStep('b', ['pending']).step
  const stepC = makeStep('c', ['pending']).step
  const migration = makeMigration([stepA, stepB, stepC])

  const withoutOptions = createMigrationCheckpoint(
    migration,
    new Set(['c', 'a']),
  )
  assert.equal(Object.getPrototypeOf(withoutOptions), null)
  assert.deepEqual(
    { ...withoutOptions },
    {
      migrationId: 'mig-001',
      revision: 'rev-1',
      completed: ['a', 'c'],
    },
  )
  assert.equal('active' in withoutOptions, false)

  const withPendingActive = createMigrationCheckpoint(
    migration,
    new Set(['a']),
    { active: 'b' },
  )
  assert.deepEqual(
    { ...withPendingActive },
    {
      migrationId: 'mig-001',
      revision: 'rev-1',
      completed: ['a'],
      active: 'b',
    },
  )

  const withCompletedActive = createMigrationCheckpoint(
    migration,
    new Set(['a', 'b']),
    { active: 'b' },
  )
  assert.equal('active' in withCompletedActive, false)
  assert.deepEqual(withCompletedActive.completed, ['a', 'b'])

  const withUndefinedActive = createMigrationCheckpoint(migration, new Set(), {
    active: undefined,
  })
  assert.equal('active' in withUndefinedActive, false)
})

test('inspectMigrationStep returns valid states and throws on invalid state', async () => {
  assert.equal(
    await inspectMigrationStep(makeStep('s1', ['complete']).step),
    'complete',
  )
  assert.equal(
    await inspectMigrationStep(makeStep('s2', ['pending']).step),
    'pending',
  )

  const badStep: MigrationStep = {
    id: 'bad-step',
    async inspect() {
      return 'broken' as 'complete'
    },
    async apply() {},
  }
  await assert.rejects(
    () => inspectMigrationStep(badStep),
    /Invalid migration state\. Where: step bad-step\. Saw broken, wanted complete or pending\./,
  )
})

test('validMigrationActiveStep validates undefined, known pending, unknown, and completed active steps', () => {
  const ids = ['a', 'b', 'c']
  const base: MigrationCheckpoint = {
    migrationId: 'mig-001',
    revision: 'rev-1',
    completed: ['a'],
  }

  assert.equal(validMigrationActiveStep(ids, base), true)
  assert.equal(validMigrationActiveStep(ids, { ...base, active: 'b' }), true)
  assert.equal(
    validMigrationActiveStep(ids, { ...base, active: 'missing' }),
    false,
  )
  assert.equal(validMigrationActiveStep(ids, { ...base, active: 'a' }), false)
})

test('validateMigrationCheckpoint accepts valid plans and checkpoints and rejects invalid ones', () => {
  const stepA = makeStep('a', ['pending']).step
  const stepB = makeStep('b', ['pending']).step
  const migration = makeMigration([stepA, stepB])

  assert.doesNotThrow(() => validateMigrationCheckpoint(migration))
  assert.doesNotThrow(() =>
    validateMigrationCheckpoint(migration, { checkpoint: undefined }),
  )
  assert.doesNotThrow(() =>
    validateMigrationCheckpoint(migration, {
      checkpoint: {
        migrationId: 'mig-001',
        revision: 'rev-1',
        completed: ['a'],
        active: 'b',
      },
    }),
  )

  const invalidMigrations: Migration[] = [
    makeMigration([stepA], { id: '' }),
    makeMigration([stepA], { id: '   ' }),
    makeMigration([stepA], { id: 123 as unknown as string }),
    makeMigration([stepA], { revision: '' }),
    makeMigration([stepA], { revision: ' \t ' }),
    makeMigration([stepA], { revision: null as unknown as string }),
    makeMigration([makeStep('', ['pending']).step]),
    makeMigration([makeStep('  ', ['pending']).step]),
    makeMigration([makeStep(42 as unknown as string, ['pending']).step]),
    makeMigration([stepA, makeStep('a', ['pending']).step]),
  ]

  for (const invalid of invalidMigrations) {
    assert.throws(
      () => validateMigrationCheckpoint(invalid),
      /Invalid migration plan\. Where: migration identity or steps\./,
    )
  }

  const invalidCheckpoints: MigrationCheckpoint[] = [
    {
      migrationId: 'other-mig',
      revision: 'rev-1',
      completed: [],
    },
    {
      migrationId: 'mig-001',
      revision: 'rev-2',
      completed: [],
    },
    {
      migrationId: 'mig-001',
      revision: 'rev-1',
      completed: 'a' as unknown as string[],
    },
    {
      migrationId: 'mig-001',
      revision: 'rev-1',
      completed: ['a', 'a'],
    },
    {
      migrationId: 'mig-001',
      revision: 'rev-1',
      completed: ['unknown'],
    },
    {
      migrationId: 'mig-001',
      revision: 'rev-1',
      completed: ['a'],
      active: 'a',
    },
    {
      migrationId: 'mig-001',
      revision: 'rev-1',
      completed: [],
      active: 'unknown',
    },
  ]

  for (const checkpoint of invalidCheckpoints) {
    assert.throws(
      () => validateMigrationCheckpoint(migration, { checkpoint }),
      /Migration checkpoint does not match\. Where: migration mig-001\./,
    )
  }
})

test('runMigration dry-run inspects steps without applying or saving and preserves active', async () => {
  const s1 = makeStep('s1', ['complete'])
  const s2 = makeStep('s2', ['pending'])
  const migration = makeMigration([s1.step, s2.step])

  let saveCalled = false
  const result = await runMigration(migration, {
    apply: false,
    checkpoint: {
      migrationId: 'mig-001',
      revision: 'rev-1',
      completed: ['s1'],
      active: 's2',
    },
    save: async () => {
      saveCalled = true
    },
  })

  assert.equal(saveCalled, false)
  assert.equal(s1.applyCount(), 0)
  assert.equal(s2.applyCount(), 0)
  assert.deepEqual(
    { ...result },
    {
      migrationId: 'mig-001',
      revision: 'rev-1',
      completed: ['s1'],
      active: 's2',
    },
  )
})

test('runMigration rejects apply without save and rejects drifted completed steps', async () => {
  const s1 = makeStep('s1', ['pending'])
  const migration = makeMigration([s1.step])

  await assert.rejects(
    () => runMigration(migration, { apply: true }),
    /Missing migration checkpoint sink\. Where: migration mig-001\./,
  )

  await assert.rejects(
    () =>
      runMigration(migration, {
        apply: false,
        checkpoint: {
          migrationId: 'mig-001',
          revision: 'rev-1',
          completed: ['s1'],
        },
      }),
    /Completed migration step drifted\. Where: mig-001\/s1\./,
  )
})

test('runMigration applies pending steps, skips completed ones, and saves checkpoints', async () => {
  const s1 = makeStep('s1', ['complete'])
  const s2 = makeStep('s2', ['pending', 'pending', 'complete'])
  // s3 starts pending during initial scan, then reports complete when loop reaches it
  const s3 = makeStep('s3', ['pending', 'complete'])
  const migration = makeMigration([s1.step, s2.step, s3.step])

  const saved: Array<Record<string, unknown>> = []
  const result = await runMigration(migration, {
    apply: true,
    checkpoint: {
      migrationId: 'mig-001',
      revision: 'rev-1',
      completed: ['s1'],
      active: 's2',
    },
    save: async cp => {
      saved.push({ ...cp })
    },
  })

  assert.equal(s1.applyCount(), 0)
  assert.equal(s2.applyCount(), 1)
  assert.equal(s3.applyCount(), 0)
  assert.deepEqual(
    { ...result },
    {
      migrationId: 'mig-001',
      revision: 'rev-1',
      completed: ['s1', 's2', 's3'],
    },
  )

  assert.deepEqual(saved, [
    {
      migrationId: 'mig-001',
      revision: 'rev-1',
      completed: ['s1'],
      active: 's2',
    },
    {
      migrationId: 'mig-001',
      revision: 'rev-1',
      completed: ['s1'],
      active: 's2',
    },
    {
      migrationId: 'mig-001',
      revision: 'rev-1',
      completed: ['s1', 's2'],
    },
    {
      migrationId: 'mig-001',
      revision: 'rev-1',
      completed: ['s1', 's2', 's3'],
    },
  ])
})

test('runMigration throws if a step remains pending after apply', async () => {
  const s1 = makeStep('s1', ['pending', 'pending', 'pending'])
  const migration = makeMigration([s1.step])
  const saved: Array<Record<string, unknown>> = []

  await assert.rejects(
    () =>
      runMigration(migration, {
        apply: true,
        save: async cp => {
          saved.push({ ...cp })
        },
      }),
    /Migration step did not complete\. Where: mig-001\/s1\. Saw pending after apply, wanted complete\./,
  )

  assert.equal(s1.applyCount(), 1)
  assert.equal(saved.length, 2)
  assert.deepEqual(saved[1], {
    migrationId: 'mig-001',
    revision: 'rev-1',
    completed: [],
    active: 's1',
  })
})
