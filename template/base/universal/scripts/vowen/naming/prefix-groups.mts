/**
 * @file Detect related sibling modules without changing filenames.
 */

import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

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

export function findFilenamePrefixGroups(
  files: readonly string[],
): FilenamePrefixGroup[] {
  const candidates = collectPrefixGroups(files).filter(
    group => group.logicalModules.length >= 3,
  )
  const knownPaths = new Set(files.map(normalizePath))
  return candidates
    .filter(
      group =>
        !group.logicalModules.every(module =>
          candidates.some(
            other =>
              other.parent === group.parent &&
              other.prefix.startsWith(`${group.prefix}-`) &&
              other.logicalModules.includes(module),
          ),
        ),
    )
    .map(group => {
      const targets = group.files.map(file =>
        path.posix.join(
          group.suggestedDirectory,
          path.posix.basename(file).slice(group.prefix.length + 1),
        ),
      )
      return {
        __proto__: null,
        ...group,
        files: group.files.toSorted(),
        logicalModules: group.logicalModules.toSorted(),
        collisions: [
          ...new Set(
            [group.suggestedDirectory, ...targets].filter(target =>
              knownPaths.has(target),
            ),
          ),
        ].toSorted(),
      }
    })
    .toSorted((left, right) =>
      left.suggestedDirectory.localeCompare(right.suggestedDirectory),
    )
}

function collectPrefixGroups(files: readonly string[]): FilenamePrefixGroup[] {
  const groups = new Map<string, FilenamePrefixGroup>()
  const knownPaths = new Set(files.map(normalizePath))
  for (const normalized of knownPaths) {
    const stem = sourceStem(normalized)?.replace(/\.d$/, '')
    if (!stem || !isPrefixSource(normalized, stem, knownPaths)) {
      continue
    }
    const tokens = stem.split('-')
    if (tokens.some(token => token.length === 0)) {
      continue
    }
    const parent = path.posix.dirname(normalized)
    for (let length = 1; length < tokens.length; length += 1) {
      const prefix = tokens.slice(0, length).join('-')
      const key = path.posix.join(parent, prefix)
      let group = groups.get(key)
      if (!group) {
        group = {
          parent,
          prefix,
          files: [],
          logicalModules: [],
          suggestedDirectory: key,
          needsNamingReview: true,
          collisions: [],
        }
        groups.set(key, group)
      }
      group.files.push(normalized)
      if (!group.logicalModules.includes(stem)) {
        group.logicalModules.push(stem)
      }
    }
  }
  return [...groups.values()]
}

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
  if (
    // Only direct checker entry filenames are registered check identifiers.
    /(?:^|\/)scripts\/(?:keel|repo)\/check\/[^/]+$/.test(normalizePath(file))
  ) {
    return false
  }
  const segments = normalizePath(file).split('/')
  if (
    segments.at(-3) === '.git-hooks' &&
    (segments.at(-2) === 'keel' || segments.at(-2) === 'repo') &&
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
  const previous = new Map(
    collectPrefixGroups(baseline).map(group => [
      group.suggestedDirectory,
      group.logicalModules,
    ]),
  )
  return findFilenamePrefixGroups(files).map(group => {
    const baselineModules = previous.get(group.suggestedDirectory) ?? []
    const status =
      baselineModules.length < 3
        ? 'new'
        : group.logicalModules.some(module => !baselineModules.includes(module))
          ? 'expanded'
          : 'existing'
    return {
      __proto__: null,
      ...group,
      status,
      baselineModules: [...baselineModules].toSorted(),
    }
  })
}
