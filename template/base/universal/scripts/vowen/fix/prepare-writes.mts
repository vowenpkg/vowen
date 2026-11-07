import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import type { FixContext, FixStep } from './plan.mts'

export async function prepareFixStepWrites(
  context: FixContext,
  step: FixStep,
): Promise<FixStep> {
  if (!step.prepareWrites) {
    return step
  }
  const writes = await step.prepareWrites(context)
  if (!Array.isArray(writes)) {
    throw new TypeError(
      `Invalid prepared writes. Where: ${step.id}. Saw a non-array result; wanted repository-relative paths. Fix: return the planned write paths.`,
    )
  }
  const normalized = writes.map(file => {
    if (
      typeof file !== 'string' ||
      !file ||
      path.isAbsolute(file) ||
      path.win32.isAbsolute(file)
    ) {
      throw new TypeError(
        `Invalid prepared write. Where: ${step.id}. Saw ${String(file)}; wanted a repository-relative path. Fix: return a planned path inside the checkout.`,
      )
    }
    const relative = normalizePath(file)
    if (
      relative === '.' ||
      relative.split('/').some(segment => segment === '' || segment === '..')
    ) {
      throw new TypeError(
        `Invalid prepared write. Where: ${step.id}. Saw ${file}; wanted a repository-relative path. Fix: return a planned path inside the checkout.`,
      )
    }
    return relative
  })
  return { ...step, writes: [...new Set(normalized)].toSorted() }
}
