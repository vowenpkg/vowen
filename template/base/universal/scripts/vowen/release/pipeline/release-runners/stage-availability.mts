import { errorMessage } from '../../../setup/lib/error-message.mjs'

import { isPublishedVersionChecked } from '../../../registry/npm/registry.mts'
import { listStagedPackages } from '../../../registry/npm/shared.mts'

import type { StageListEntry } from '../../../registry/npm/shared.mts'
import type { RunnerDeps, StageOutcome } from '../deps.mts'

export async function checkStageAvailability(config: {
  cwd: string
  dryRun: boolean
  targets: ReadonlyArray<{ name: string; version: string }>
  deps?: Pick<RunnerDeps, 'listStaged' | 'registryLive'> | undefined
}): Promise<StageOutcome> {
  if (config.dryRun) {
    return {
      status: 'passed',
      detail: '[dry-run] skipped registry stage availability check',
    }
  }
  const {
    registryLive: published = isPublishedVersionChecked,
    listStaged: list = listStagedPackages,
  } = { __proto__: null, ...config.deps } as NonNullable<typeof config.deps>
  const targets: Array<{ name: string; version: string }> = []
  try {
    for (const target of config.targets) {
      if (!(await published(target.name, target.version))) {
        targets.push(target)
      }
    }
  } catch (error) {
    return {
      status: 'blocked',
      detail: `Cannot inspect published versions.\n  Where: registry before staged publish.\n  Saw: ${errorMessage(error)}; wanted confirmed registry state.\n  Fix: resolve the registry request failure and retry.`,
    }
  }
  if (targets.length === 0) {
    return {
      status: 'passed',
      detail: 'Published versions need no staged availability check',
    }
  }
  let staged: StageListEntry[]
  try {
    staged = await list()
  } catch (error) {
    return {
      status: 'blocked',
      detail: `Cannot inspect staged uploads.\n  Where: npm staging before publish.\n  Saw: ${errorMessage(error)}; wanted authenticated staged state.\n  Fix: authenticate with npm browser login or verify the registry response, then retry.`,
    }
  }
  const matches = staged.filter(entry =>
    targets.some(
      target => entry.name === target.name && entry.version === target.version,
    ),
  )
  if (matches.length > 0) {
    const names = matches.map(entry => `${entry.name}@${entry.version}`)
    return {
      status: 'blocked',
      detail:
        `Matching npm stage already exists: ${names.join(', ')}.\n` +
        '  Fix: verify and resume that stage, or abandon it and reserve a higher version.',
    }
  }
  return {
    status: 'passed',
    detail: 'No matching npm stages exist',
  }
}
