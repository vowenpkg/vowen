import type { WorktreeSafetyReason } from './safety.mts'

const MS_PER_DAY = 86_400_000

export interface WorktreeEntry {
  readonly branch?: string | undefined
  readonly head?: string | undefined
  readonly locked: boolean
  readonly path: string
  readonly prunable: boolean
}

export type KeepReason =
  | WorktreeSafetyReason
  | 'current'
  | 'dirty'
  | 'locked'
  | 'primary'
  | 'prunable'
  | 'target'
  | 'too-fresh'
  | 'unmerged'

export interface WorktreeVerdict {
  readonly entry: WorktreeEntry
  readonly keep?: KeepReason | undefined
}

export function verdictFor(config: {
  ageMs: number
  entry: WorktreeEntry
  isDirty: boolean
  isMerged: boolean
  isPrimary: boolean
  staleDays: number
  statusVerified?: boolean | undefined
}): WorktreeVerdict {
  const { entry } = config
  if (config.isPrimary) {
    return { entry, keep: 'primary' }
  }
  if (entry.locked) {
    return { entry, keep: 'locked' }
  }
  if (entry.prunable) {
    return { entry, keep: 'prunable' }
  }
  if (config.statusVerified === false) {
    return { entry, keep: 'unverified' }
  }
  if (config.isDirty) {
    return { entry, keep: 'dirty' }
  }
  if (!config.isMerged) {
    return { entry, keep: 'unmerged' }
  }
  if (
    !Number.isFinite(config.ageMs) ||
    config.ageMs < config.staleDays * MS_PER_DAY
  ) {
    return { entry, keep: 'too-fresh' }
  }
  return { entry }
}

export function describeKeep(reason: KeepReason): string {
  return {
    active: 'a process or Git operation is active',
    current: 'the current working directory',
    'dependency-linked': 'another checkout uses its dependencies',
    dirty: 'has uncommitted changes',
    'ignored-content':
      'contains ignored content that is not classified as generated',
    locked: 'locked',
    primary: 'the primary checkout',
    prunable: 'missing directory; preserve its registration',
    'recently-edited': 'edited within five minutes',
    target: 'the retained target branch checkout',
    'too-fresh': 'newer than --stale-days or age is unavailable',
    unmerged: 'not merged into the local target branch',
    unverified: 'a safety check could not complete',
  }[reason]
}
