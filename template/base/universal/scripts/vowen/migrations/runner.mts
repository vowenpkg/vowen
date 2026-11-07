export interface MigrationStep {
  id: string
  inspect(): Promise<'complete' | 'pending'>
  apply(): Promise<void>
}

export interface Migration {
  id: string
  revision: string
  steps: readonly MigrationStep[]
}

export interface MigrationCheckpoint {
  migrationId: string
  revision: string
  completed: string[]
  active?: string | undefined
}

export interface MigrationRunConfig {
  apply: boolean
  checkpoint?: MigrationCheckpoint | undefined
  save?: ((checkpoint: MigrationCheckpoint) => Promise<void>) | undefined
}

export function createMigrationCheckpoint(
  migration: Migration,
  completed: ReadonlySet<string>,
  options?: { active?: string | undefined } | undefined,
): MigrationCheckpoint {
  const settings = { __proto__: null, ...options }
  const { active } = settings
  const checkpoint = {
    __proto__: null,
    migrationId: migration.id,
    revision: migration.revision,
    completed: migration.steps
      .filter(step => completed.has(step.id))
      .map(step => step.id),
    ...(active !== undefined && !completed.has(active) ? { active } : {}),
  }
  return checkpoint
}

export async function inspectMigrationStep(
  step: MigrationStep,
): Promise<'complete' | 'pending'> {
  const state = await step.inspect()
  if (state !== 'complete' && state !== 'pending') {
    throw new Error(
      `Invalid migration state. Where: step ${step.id}. Saw ${String(state)}, wanted complete or pending. Fix: correct the step inspector.`,
    )
  }
  return state
}

export async function runMigration(
  migration: Migration,
  config: MigrationRunConfig,
): Promise<MigrationCheckpoint> {
  const settings = { __proto__: null, ...config }
  const { apply, checkpoint, save } = settings
  validateMigrationCheckpoint(migration, { checkpoint })
  if (apply && typeof save !== 'function') {
    throw new Error(
      `Missing migration checkpoint sink. Where: migration ${migration.id}. Saw apply without save, wanted durable checkpoint storage. Fix: supply save before applying.`,
    )
  }
  const completed = new Set<string>()
  const recorded = new Set(checkpoint?.completed)
  for (const step of migration.steps) {
    const state = await inspectMigrationStep(step)
    if (state === 'complete') {
      completed.add(step.id)
    } else if (recorded.has(step.id)) {
      throw new Error(
        `Completed migration step drifted. Where: ${migration.id}/${step.id}. Saw pending, wanted recorded completion. Fix: investigate the changed state before resuming.`,
      )
    }
  }
  if (!apply) {
    return createMigrationCheckpoint(migration, completed, {
      active: checkpoint?.active,
    })
  }
  await save!(
    createMigrationCheckpoint(migration, completed, {
      active: checkpoint?.active,
    }),
  )
  for (const step of migration.steps) {
    if (completed.has(step.id)) {
      continue
    }
    if ((await inspectMigrationStep(step)) === 'pending') {
      await save!(
        createMigrationCheckpoint(migration, completed, { active: step.id }),
      )
      await step.apply()
      if ((await inspectMigrationStep(step)) !== 'complete') {
        throw new Error(
          `Migration step did not complete. Where: ${migration.id}/${step.id}. Saw pending after apply, wanted complete. Fix: inspect the partial effect before resuming.`,
        )
      }
    }
    completed.add(step.id)
    await save!(createMigrationCheckpoint(migration, completed))
  }
  return createMigrationCheckpoint(migration, completed)
}

export function validMigrationActiveStep(
  ids: readonly string[],
  checkpoint: MigrationCheckpoint,
): boolean {
  return (
    checkpoint.active === undefined ||
    (ids.includes(checkpoint.active) &&
      !checkpoint.completed.includes(checkpoint.active))
  )
}

export function validateMigrationCheckpoint(
  migration: Migration,
  options?: { checkpoint?: MigrationCheckpoint | undefined } | undefined,
): void {
  const settings = { __proto__: null, ...options }
  const { checkpoint } = settings
  const ids = migration.steps.map(step => step.id)
  if (
    typeof migration.id !== 'string' ||
    !migration.id.trim() ||
    typeof migration.revision !== 'string' ||
    !migration.revision.trim() ||
    ids.some(id => typeof id !== 'string' || !id.trim()) ||
    new Set(ids).size !== ids.length
  ) {
    throw new Error(
      'Invalid migration plan. Where: migration identity or steps. Saw missing identity or duplicate step IDs, wanted nonempty identity and unique nonempty IDs. Fix: correct the plan before running.',
    )
  }
  if (
    checkpoint &&
    (checkpoint.migrationId !== migration.id ||
      checkpoint.revision !== migration.revision ||
      !Array.isArray(checkpoint.completed) ||
      new Set(checkpoint.completed).size !== checkpoint.completed.length ||
      checkpoint.completed.some(id => !ids.includes(id)) ||
      !validMigrationActiveStep(ids, checkpoint))
  ) {
    throw new Error(
      `Migration checkpoint does not match. Where: migration ${migration.id}. Saw different identity, revision, or completed IDs, wanted this exact plan. Fix: select the matching checkpoint and revision.`,
    )
  }
}
