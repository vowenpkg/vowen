import { existsSync, lstatSync, readFileSync } from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { isCascadeMirrorPath } from '../fs/cascade-mirror-scope.mts'
import { collectTrackedFiles } from '../fs/tracked-globs.mts'
import { isNeverGated } from '../lint/format-scope.mts'
import { metadataRepairFiles } from './steps.mts'
import type { FixContext, FixStep } from './plan.mts'

const BASE_SOURCE_REPAIR_IDS = new Set([
  'format:repair',
  'lint:repair',
  'metadata:repair',
])
const MISSING_FIX_FINGERPRINT = 'missing'

export async function prepareBaseFixWrites(
  context: FixContext,
  steps: readonly FixStep[],
): Promise<FixStep[]> {
  if (context.dryRun) {
    return [...steps]
  }
  if (!steps.some(step => BASE_SOURCE_REPAIR_IDS.has(step.id))) {
    return [...steps]
  }
  const files =
    context.all || context.repoOnly
      ? await collectTrackedFiles(['**/*'], { cwd: context.root, dot: true })
      : context.files
  const writes = files.filter(
    file => !isCascadeMirrorPath(file) && !isNeverGated(file),
  )
  const metadata = new Set(
    metadataRepairFiles(context.root).map(file =>
      normalizePath(path.relative(context.root, file)),
    ),
  )
  return steps.map(step => {
    if (step.writes !== undefined || !BASE_SOURCE_REPAIR_IDS.has(step.id)) {
      return step
    }
    const selected =
      step.id === 'metadata:repair'
        ? writes.filter(file => metadata.has(file))
        : writes
    return selected.length ? { ...step, writes: selected } : step
  })
}

export function snapshotFixWrites(
  context: FixContext,
  step: FixStep,
  dirty: ReadonlySet<string>,
): Map<string, string | undefined> {
  const result = new Map<string, string | undefined>()
  for (const file of step.writes ?? []) {
    if (!dirty.has(file)) {
      result.set(file, fixFileFingerprint(context.root, file))
    }
  }
  return result
}

export function changedFixWrites(
  context: FixContext,
  before: ReadonlyMap<string, string | undefined>,
): Map<string, string> {
  const result = new Map<string, string>()
  for (const [file, digest] of before) {
    const next = fixFileFingerprint(context.root, file)
    if (next !== digest) {
      result.set(file, next ?? MISSING_FIX_FINGERPRINT)
    }
  }
  return result
}

export function changedOwnedFixFile(context: FixContext): string | undefined {
  return Object.entries(context.ownedFileHashes ?? {}).find(
    ([file, digest]) => {
      const current = fixFileFingerprint(context.root, file)
      return (
        (digest === MISSING_FIX_FINGERPRINT && current !== undefined) ||
        (digest !== MISSING_FIX_FINGERPRINT && current !== digest)
      )
    },
  )?.[0]
}

function fixFileFingerprint(root: string, file: string): string | undefined {
  const target = path.join(root, file)
  if (!existsSync(target)) {
    return undefined
  }
  const stats = lstatSync(target)
  return crypto
    .createHash('sha256')
    .update(`${stats.mode}:${stats.isFile() ? 'file' : 'other'}\0`)
    .update(readFileSync(target))
    .digest('hex')
}
