/**
 * @file Detect related sibling modules without changing filenames.
 */

import path from 'node:path'

import { normalizePath } from '../paths/normalize.mts'

import { sourceStem } from './source.mts'
import {
  isGeneratedPath,
  NEVER_GATED_SEGMENTS,
} from '../constants/generated-globs.mts'

// Git defines these entrypoint names: https://git-scm.com/docs/githooks.
const GIT_HOOK_ENTRY_NAMES: ReadonlySet<string> = new Set([
  'applypatch-msg',
  'commit-msg',
  'fsmonitor-watchman',
  'p4-changelist',
  'p4-post-changelist',
  'p4-pre-submit',
  'p4-prepare-changelist',
  'post-applypatch',
  'post-checkout',
  'post-commit',
  'post-index-change',
  'post-merge',
  'post-receive',
  'post-rewrite',
  'post-update',
  'pre-applypatch',
  'pre-auto-gc',
  'pre-commit',
  'pre-merge-commit',
  'pre-push',
  'pre-rebase',
  'pre-receive',
  'prepare-commit-msg',
  'proc-receive',
  'push-to-checkout',
  'reference-transaction',
  'sendemail-validate',
  'update',
])

export type FilenamePrefixGroup = {
  parent: string
  prefix: string
  files: string[]
  logicalModules: string[]
  suggestedDirectory: string
  needsNamingReview: true
  collisions: string[]
}

interface CollectedPrefixGroup {
  readonly parent: string
  readonly prefix: string
  readonly files: string[]
  readonly logicalModules: Set<string>
  readonly suggestedDirectory: string
}

function normalizePathSet(files: readonly string[]): Set<string> {
  const knownPaths = new Set<string>()
  for (let i = 0, { length } = files; i < length; i += 1) {
    knownPaths.add(normalizePath(files[i]!))
  }
  return knownPaths
}

function isShadowedByLongerPrefix(
  group: CollectedPrefixGroup,
  siblings: readonly CollectedPrefixGroup[],
): boolean {
  const prefixDash = `${group.prefix}-`
  const longer: CollectedPrefixGroup[] = []
  for (let i = 0, { length } = siblings; i < length; i += 1) {
    const other = siblings[i]!
    if (other.prefix.startsWith(prefixDash)) {
      longer.push(other)
    }
  }
  if (longer.length === 0) {
    return false
  }
  for (const mod of group.logicalModules) {
    let covered = false
    for (let i = 0, { length } = longer; i < length; i += 1) {
      if (longer[i]!.logicalModules.has(mod)) {
        covered = true
        break
      }
    }
    if (!covered) {
      return false
    }
  }
  return true
}

export function findFilenamePrefixGroups(
  files: readonly string[],
): FilenamePrefixGroup[] {
  const knownPaths = normalizePathSet(files)
  const candidates: CollectedPrefixGroup[] = []
  const byParent = new Map<string, CollectedPrefixGroup[]>()
  for (const group of collectPrefixGroupsFromSet(knownPaths).values()) {
    if (group.logicalModules.size < 3) {
      continue
    }
    candidates.push(group)
    let siblings = byParent.get(group.parent)
    if (!siblings) {
      siblings = []
      byParent.set(group.parent, siblings)
    }
    siblings.push(group)
  }
  const results: FilenamePrefixGroup[] = []
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const group = candidates[i]!
    const siblings = byParent.get(group.parent)!
    if (isShadowedByLongerPrefix(group, siblings)) {
      continue
    }
    const collisions = new Set<string>()
    if (knownPaths.has(group.suggestedDirectory)) {
      collisions.add(group.suggestedDirectory)
    }
    const prefixLen = group.prefix.length + 1
    for (let j = 0, count = group.files.length; j < count; j += 1) {
      const target = path.posix.join(
        group.suggestedDirectory,
        path.posix.basename(group.files[j]!).slice(prefixLen),
      )
      if (knownPaths.has(target)) {
        collisions.add(target)
      }
    }
    results.push({
      __proto__: null,
      parent: group.parent,
      prefix: group.prefix,
      files: group.files.toSorted(),
      logicalModules: [...group.logicalModules].toSorted(),
      suggestedDirectory: group.suggestedDirectory,
      needsNamingReview: true,
      collisions: [...collisions].toSorted(),
    } as FilenamePrefixGroup)
  }
  return results.toSorted((left, right) =>
    left.suggestedDirectory.localeCompare(right.suggestedDirectory),
  )
}

function collectPrefixGroupsFromSet(
  knownPaths: ReadonlySet<string>,
): Map<string, CollectedPrefixGroup> {
  const groups = new Map<string, CollectedPrefixGroup>()
  for (const normalized of knownPaths) {
    const rawStem = sourceStem(normalized)
    if (!rawStem) {
      continue
    }
    const stem = rawStem.endsWith('.d') ? rawStem.slice(0, -2) : rawStem
    if (!stem.includes('-') || !isPrefixSource(normalized, stem, knownPaths)) {
      continue
    }
    const tokens = stem.split('-')
    if (tokens.some(token => token.length === 0)) {
      continue
    }
    const parent = path.posix.dirname(normalized)
    let prefix = tokens[0]!
    for (let length = 1; length < tokens.length; length += 1) {
      if (length > 1) {
        prefix = `${prefix}-${tokens[length - 1]!}`
      }
      const key = parent === '.' ? prefix : `${parent}/${prefix}`
      let group = groups.get(key)
      if (!group) {
        group = {
          parent,
          prefix,
          files: [],
          logicalModules: new Set<string>(),
          suggestedDirectory: key,
        }
        groups.set(key, group)
      }
      group.files.push(normalized)
      group.logicalModules.add(stem)
    }
  }
  return groups
}

// Only direct checker entry filenames are registered check identifiers.
const DIRECT_CHECK_ENTRY_RE = /(?:^|\/)scripts\/(?:vowen|repo)\/check\/[^/]+$/

function isPrefixSource(
  file: string,
  stem: string,
  files: ReadonlySet<string>,
): boolean {
  const runtimePath = file.replace(/\.d\.(cts|mts|ts)$/, '.$1')
  if (isGeneratedPath(runtimePath) || /\.(?:spec|test)$/.test(stem)) {
    return false
  }
  if (files.has(`template/base/universal/${file}`)) {
    return false
  }
  if (DIRECT_CHECK_ENTRY_RE.test(file)) {
    return false
  }
  const segments = file.split('/')
  if (
    segments.at(-3) === '.git-hooks' &&
    (segments.at(-2) === 'vowen' || segments.at(-2) === 'repo') &&
    GIT_HOOK_ENTRY_NAMES.has(stem)
  ) {
    return false
  }
  return !segments.some(
    segment =>
      segment === 'node_modules' ||
      (segment !== 'build' && NEVER_GATED_SEGMENTS.has(segment)),
  )
}

export type FilenamePrefixFinding = FilenamePrefixGroup & {
  status: 'new' | 'expanded' | 'existing'
  baselineModules: string[]
}

export function classifyFilenamePrefixGroups(
  files: readonly string[],
  baseline: readonly string[],
): FilenamePrefixFinding[] {
  const previous = collectPrefixGroupsFromSet(normalizePathSet(baseline))
  return findFilenamePrefixGroups(files).map(group => {
    const baselineSet = previous.get(group.suggestedDirectory)?.logicalModules
    const baselineSize = baselineSet?.size ?? 0
    let status: 'new' | 'expanded' | 'existing' = 'existing'
    if (baselineSize < 3) {
      status = 'new'
    } else if (group.logicalModules.some(module => !baselineSet!.has(module))) {
      status = 'expanded'
    }
    return {
      __proto__: null,
      ...group,
      status,
      baselineModules: baselineSet ? [...baselineSet].toSorted() : [],
    }
  })
}
