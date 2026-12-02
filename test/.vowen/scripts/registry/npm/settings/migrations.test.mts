import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'

import {
  applySettingsChange,
  createSettingsMigration,
  migrateTrustConfig,
  planSettingsMigration,
  PUBLISH_FIRST,
  restoreSettingsBinding,
  sameTrustConfig,
  SETTINGS_MIGRATIONS,
  trustConfigArgs,
  validateTrustConfig,
} from '../../../../../../.vowen/scripts/registry/npm/settings/migrations.mts'
import type {
  SettingsChange,
  SettingsMigrationDependencies,
  SettingsMigrationPlan,
  SettingsMigrationRule,
} from '../../../../../../.vowen/scripts/registry/npm/settings/migrations.mts'
import type { TrustConfig } from '../../../../../../.vowen/scripts/registry/npm/settings/trust-sweep.mts'

function makeConfig(overrides: Partial<TrustConfig> = {}): TrustConfig {
  return {
    environment: 'npm-publish',
    file: 'npm-publish.yml',
    id: 'pub-1',
    permissions: ['createPackage'],
    repository: 'example-org/repo',
    type: 'github',
    ...overrides,
  }
}

function makeDeps(
  overrides: Partial<SettingsMigrationDependencies> = {},
): SettingsMigrationDependencies {
  return {
    async read() {
      return []
    },
    async verifyWorkflow() {},
    async write() {
      return { code: 0 }
    },
    ...overrides,
  }
}

test('PUBLISH_FIRST and SETTINGS_MIGRATIONS expose the publish-first rule', () => {
  assert.equal(PUBLISH_FIRST.id, 'publish-first')
  assert.deepEqual(SETTINGS_MIGRATIONS, [PUBLISH_FIRST])
  assert.equal(PUBLISH_FIRST.workflows['npm-publish.yml'], 'publish-npm.yml')
  assert.equal(PUBLISH_FIRST.environments['npm-publish'], 'publish-npm')
})

test('validateTrustConfig accepts valid bindings and rejects unsupported shapes', () => {
  assert.doesNotThrow(() =>
    validateTrustConfig(makeConfig({ permissions: ['createStagedPackage'] })),
  )
  assert.doesNotThrow(() =>
    validateTrustConfig(makeConfig({ permissions: [] })),
  )

  assert.throws(
    () => validateTrustConfig(makeConfig({ type: 'gitlab' })),
    /Unsupported publisher settings/,
  )
  assert.throws(
    () => validateTrustConfig(makeConfig({ repository: '' })),
    /Unsupported publisher settings/,
  )
  assert.throws(
    () => validateTrustConfig(makeConfig({ file: undefined })),
    /Unsupported publisher settings/,
  )
  assert.throws(
    () =>
      validateTrustConfig(
        makeConfig({ permissions: undefined as unknown as string[] }),
      ),
    /Unsupported publisher settings/,
  )
  assert.throws(
    () => validateTrustConfig(makeConfig({ permissions: ['manageDistTags'] })),
    /Unsupported publisher settings/,
  )
})

test('sameTrustConfig compares bindings independent of permission order and undefined env', () => {
  const base = makeConfig({
    environment: undefined,
    permissions: ['createStagedPackage', 'createPackage'],
  })
  assert.equal(sameTrustConfig(undefined, base), false)
  assert.equal(
    sameTrustConfig(
      makeConfig({
        environment: '',
        permissions: ['createPackage', 'createStagedPackage'],
      }),
      base,
    ),
    true,
  )
  assert.equal(
    sameTrustConfig(
      {
        file: 'npm-publish.yml',
        repository: 'example-org/repo',
        type: 'github',
      },
      {
        environment: '',
        file: 'npm-publish.yml',
        permissions: [],
        repository: 'example-org/repo',
        type: 'github',
      },
    ),
    true,
  )
  assert.equal(
    sameTrustConfig(makeConfig({ file: 'other.yml' }), makeConfig()),
    false,
  )
  assert.equal(
    sameTrustConfig(
      makeConfig({ permissions: ['createStagedPackage'] }),
      makeConfig({ permissions: ['createPackage'] }),
    ),
    false,
  )
})

test('migrateTrustConfig maps legacy workflows/environments and preserves unmigrated permissions', () => {
  const migrated = migrateTrustConfig(makeConfig(), PUBLISH_FIRST)
  assert.deepEqual(migrated, {
    environment: 'publish-npm',
    file: 'publish-npm.yml',
    id: 'pub-1',
    permissions: ['createStagedPackage'],
    repository: 'example-org/repo',
    type: 'github',
  })

  const alreadyCanonical = migrateTrustConfig(
    makeConfig({
      environment: undefined,
      file: 'publish-npm.yml',
      permissions: ['createPackage'],
    }),
    PUBLISH_FIRST,
  )
  assert.deepEqual(alreadyCanonical.permissions, ['createPackage'])
  assert.equal(alreadyCanonical.environment, undefined)
  assert.equal(alreadyCanonical.file, 'publish-npm.yml')

  const envOnlyRule: SettingsMigrationRule = {
    environments: { staging: 'prod' },
    id: 'env-only',
    workflows: {},
  }
  const envMigrated = migrateTrustConfig(
    makeConfig({ environment: 'staging', file: 'custom.yml' }),
    envOnlyRule,
  )
  assert.equal(envMigrated.file, 'custom.yml')
  assert.equal(envMigrated.environment, 'prod')
  assert.deepEqual(envMigrated.permissions, ['createStagedPackage'])
})

test('planSettingsMigration deduplicates, sorts, skips already-migrated, and rejects ambiguous rows', async () => {
  const legacyA = makeConfig({ id: 'a-1' })
  const legacyB = makeConfig({
    environment: 'publish-npm',
    file: 'npm-publish-napi.yml',
    id: 'b-1',
  })
  const targetB = migrateTrustConfig(legacyB, PUBLISH_FIRST)
  const canonicalC = migrateTrustConfig(
    makeConfig({ id: 'c-1' }),
    PUBLISH_FIRST,
  )

  const plan = await planSettingsMigration(
    ['pkg-b', 'pkg-a', 'pkg-b', 'pkg-c'],
    PUBLISH_FIRST,
    async pkg => {
      if (pkg === 'pkg-a') {
        return [legacyA]
      }
      if (pkg === 'pkg-b') {
        return [legacyB, targetB]
      }
      return [canonicalC]
    },
  )

  assert.equal(plan.rule, 'publish-first')
  assert.deepEqual(
    plan.changes.map(c => c.pkg),
    ['pkg-a', 'pkg-b'],
  )
  assert.deepEqual(plan.changes[0]?.after.file, 'publish-npm.yml')
  assert.deepEqual(plan.changes[1]?.after.file, 'publish-npm-addons.yml')

  await assert.rejects(
    () =>
      planSettingsMigration(['dup-src'], PUBLISH_FIRST, async () => [
        makeConfig({ id: '1' }),
        makeConfig({ file: 'npm-publish-packages.yml', id: '2' }),
      ]),
    /Saw 2 legacy bindings/,
  )

  const afterDup = migrateTrustConfig(legacyA, PUBLISH_FIRST)
  await assert.rejects(
    () =>
      planSettingsMigration(['dup-target'], PUBLISH_FIRST, async () => [
        legacyA,
        afterDup,
        { ...afterDup, id: 'dup-2' },
      ]),
    /Saw unrelated or duplicate target bindings/,
  )

  await assert.rejects(
    () =>
      planSettingsMigration(['unrelated'], PUBLISH_FIRST, async () => [
        legacyA,
        makeConfig({
          environment: 'other',
          file: 'other.yml',
          id: 'unrelated-1',
        }),
      ]),
    /Saw unrelated or duplicate target bindings/,
  )
})

test('trustConfigArgs builds CLI args with optional environment and allow-publish flags', () => {
  assert.deepEqual(trustConfigArgs('my-pkg', makeConfig()), [
    'github',
    'my-pkg',
    '--file',
    'npm-publish.yml',
    '--repo',
    'example-org/repo',
    '--env',
    'npm-publish',
    '--allow-publish',
    '--yes',
  ])

  assert.deepEqual(
    trustConfigArgs(
      'my-pkg',
      makeConfig({
        environment: undefined,
        permissions: ['createStagedPackage'],
      }),
    ),
    [
      'github',
      'my-pkg',
      '--file',
      'npm-publish.yml',
      '--repo',
      'example-org/repo',
      '--yes',
    ],
  )
})

test('applySettingsChange migrates source to target and handles idempotency and recovery', async () => {
  const before = makeConfig({ id: 'src-1' })
  const after = migrateTrustConfig(before, PUBLISH_FIRST)
  const change: SettingsChange = { after, before, pkg: 'pkg-one' }

  // Full create + revoke + verify cycle
  const calls: string[][] = []
  let state: TrustConfig[] = [before]
  await applySettingsChange(
    change,
    makeDeps({
      read: async () => state,
      write: async args => {
        calls.push(args)
        if (args[0] === 'github') {
          state = [before, { ...after, id: 'tgt-1' }]
        } else if (args[0] === 'revoke') {
          state = [{ ...after, id: 'tgt-1' }]
        }
        return { code: 0 }
      },
    }),
  )
  assert.equal(calls.length, 2)
  assert.equal(calls[0]?.[0], 'github')
  assert.deepEqual(calls[1], ['revoke', 'pkg-one', '--id=src-1'])

  // Already migrated -> no write
  let wrote = false
  await applySettingsChange(
    change,
    makeDeps({
      read: async () => [{ ...after, id: 'tgt-1' }],
      write: async () => {
        wrote = true
        return { code: 0 }
      },
    }),
  )
  assert.equal(wrote, false)

  // Recovering when both source and target are missing creates target directly
  const recoverCalls: string[][] = []
  let recoverState: TrustConfig[] = []
  await applySettingsChange(
    change,
    makeDeps({
      read: async () => recoverState,
      write: async args => {
        recoverCalls.push(args)
        recoverState = [{ ...after, id: 'tgt-2' }]
        return { code: 0 }
      },
    }),
    { recovering: true },
  )
  assert.equal(recoverCalls.length, 1)
  assert.equal(recoverCalls[0]?.[0], 'github')
})

test('applySettingsChange fails closed on missing rows, missing IDs, drift, and write/verify failures', async () => {
  const before = makeConfig({ id: 'src-1' })
  const after = migrateTrustConfig(before, PUBLISH_FIRST)
  const change: SettingsChange = { after, before, pkg: 'pkg-fail' }

  // Disappeared without recovering flag
  await assert.rejects(
    () => applySettingsChange(change, makeDeps({ read: async () => [] })),
    /Publisher disappeared/,
  )

  // Drifted rows (duplicate sources or unrelated row)
  await assert.rejects(
    () =>
      applySettingsChange(
        change,
        makeDeps({
          read: async () => [before, { ...before, id: 'src-2' }],
        }),
      ),
    /Publisher drifted/,
  )

  // Source missing ID
  await assert.rejects(
    () =>
      applySettingsChange(
        change,
        makeDeps({
          read: async () => [makeConfig({ id: undefined })],
        }),
      ),
    /Missing publisher ID/,
  )

  // Create write returns non-zero
  await assert.rejects(
    () =>
      applySettingsChange(
        change,
        makeDeps({
          read: async () => [before],
          write: async () => ({ code: 1 }),
        }),
      ),
    /Saw an unverified replacement/,
  )

  // Create write exits 0, but re-read lacks target
  await assert.rejects(
    () =>
      applySettingsChange(
        change,
        makeDeps({
          read: async () => [before],
          write: async () => ({ code: 0 }),
        }),
      ),
    /Saw no verified target after create/,
  )

  // Revoke write returns non-zero (target already present)
  await assert.rejects(
    () =>
      applySettingsChange(
        change,
        makeDeps({
          read: async () => [before, after],
          write: async () => ({ code: 1 }),
        }),
      ),
    /Publisher revoke failed/,
  )

  // Cleanup check fails when source remains after revoke exits 0
  await assert.rejects(
    () =>
      applySettingsChange(
        change,
        makeDeps({
          read: async () => [before, after],
          write: async () => ({ code: 0 }),
        }),
      ),
    /Publisher cleanup failed/,
  )
})

test('restoreSettingsBinding restores only when empty and throws if recovery cannot be verified', async () => {
  const before = makeConfig({ id: 'src-1' })
  const after = migrateTrustConfig(before, PUBLISH_FIRST)
  const change: SettingsChange = { after, before, pkg: 'pkg-restore' }

  // Non-empty registry does not write
  let writeCount = 0
  await restoreSettingsBinding(
    change,
    makeDeps({
      read: async () => [after],
      write: async () => {
        writeCount += 1
        return { code: 0 }
      },
    }),
  )
  assert.equal(writeCount, 0)

  // Empty registry restores source and verifies
  let reads = 0
  await restoreSettingsBinding(
    change,
    makeDeps({
      read: async () => {
        reads += 1
        return reads === 1 ? [] : [before]
      },
      write: async args => {
        assert.equal(args[0], 'github')
        return { code: 0 }
      },
    }),
  )

  // Recovery fails if write exits non-zero or re-read does not match
  await assert.rejects(
    () =>
      restoreSettingsBinding(
        change,
        makeDeps({
          read: async () => [],
          write: async () => ({ code: 1 }),
        }),
      ),
    /Publisher recovery failed/,
  )

  let mismatchReads = 0
  await assert.rejects(
    () =>
      restoreSettingsBinding(
        change,
        makeDeps({
          read: async () => {
            mismatchReads += 1
            return mismatchReads === 1 ? [] : [after]
          },
          write: async () => ({ code: 0 }),
        }),
      ),
    /Publisher recovery failed/,
  )
})

test('createSettingsMigration validates plan integrity and builds inspect/apply steps', async () => {
  const before = makeConfig({ id: 'src-1' })
  const after = migrateTrustConfig(before, PUBLISH_FIRST)
  const plan: SettingsMigrationPlan = {
    changes: [{ after, before, pkg: 'pkg-step' }],
    rule: 'publish-first',
  }

  // Rule mismatch
  assert.throws(
    () => createSettingsMigration({ ...plan, rule: 'other-rule' }, makeDeps()),
    /Migration rule differs/,
  )

  // Repository or authority mismatch
  assert.throws(
    () =>
      createSettingsMigration(
        {
          ...plan,
          changes: [
            {
              after: { ...after, repository: 'other/repo' },
              before,
              pkg: 'pkg-step',
            },
          ],
        },
        makeDeps(),
      ),
    /Publisher authority changed/,
  )

  assert.throws(
    () =>
      createSettingsMigration(
        {
          ...plan,
          changes: [
            {
              after: { ...after, permissions: ['createPackage'] },
              before,
              pkg: 'pkg-step',
            },
          ],
        },
        makeDeps(),
      ),
    /Publisher authority changed/,
  )

  let rows: TrustConfig[] = [before]
  const verified: TrustConfig[] = []
  const migration = createSettingsMigration(
    plan,
    makeDeps({
      read: async () => rows,
      verifyWorkflow: async cfg => {
        verified.push(cfg)
      },
      write: async args => {
        if (args[0] === 'github') {
          rows = [before, after]
        } else if (args[0] === 'revoke') {
          rows = [after]
        }
        return { code: 0 }
      },
    }),
  )

  assert.equal(migration.id, 'npm-settings/publish-first')
  assert.equal(
    migration.revision,
    crypto.createHash('sha256').update(JSON.stringify(plan)).digest('hex'),
  )
  assert.equal(migration.steps.length, 1)
  const step = migration.steps[0]!
  assert.equal(step.id, 'pkg-step')

  assert.equal(await step.inspect(), 'pending')
  await step.apply()
  assert.equal(await step.inspect(), 'complete')
  assert.equal(verified.length, 2)

  // Missing rows without activeStep throws on inspect
  rows = []
  await assert.rejects(() => step.inspect(), /Publisher disappeared/)

  // Missing rows with matching activeStep returns pending and applies in recovery mode
  const recoveringMigration = createSettingsMigration(
    plan,
    makeDeps({
      read: async () => rows,
      write: async () => {
        rows = [after]
        return { code: 0 }
      },
    }),
    { activeStep: 'pkg-step' },
  )
  const recoveringStep = recoveringMigration.steps[0]!
  assert.equal(await recoveringStep.inspect(), 'pending')
  await recoveringStep.apply()
  assert.equal(await recoveringStep.inspect(), 'complete')
})
