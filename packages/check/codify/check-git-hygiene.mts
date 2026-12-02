#!/usr/bin/env node
/**
 * @file Enforce Git repository hygiene under code-is-law: single root
 *   `.gitignore` (no nested `.gitignore` outside templates/upstreams),
 *   `.gitmodules` entries rooted under `upstream/<name>` with `branch` and
 *   `shallow = true`, and zero tracked `upstream/` gitlinks (mode 160000).
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  getGitTrackedFiles,
  getGitUpstreamGitlinks,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface GitHygieneViolation {
  file: string
  rule:
    | 'nested-gitignore'
    | 'submodule-outside-upstream'
    | 'submodule-missing-branch'
    | 'submodule-missing-shallow'
    | 'tracked-upstream-gitlink'
  target?: string
  message: string
}

export interface GitHygieneSummary {
  ok: boolean
  checkedSubmodules: number
  violations: GitHygieneViolation[]
}

export interface ParsedSubmodule {
  name: string
  path?: string
  branch?: string
  shallow?: string
}

export function parseGitmodules(text: string): ParsedSubmodule[] {
  const blocks = text
    .split(/(?=^\[submodule\s)/mu)
    .filter(block => block.trimStart().startsWith('[submodule '))
  const submodules: ParsedSubmodule[] = []
  for (const block of blocks) {
    const nameMatch = /^\[submodule\s+"([^"]+)"\]/mu.exec(block)
    if (!nameMatch?.[1]) {
      continue
    }
    const pathMatch = /^\s*path\s*=\s*(.+)$/mu.exec(block)
    const branchMatch = /^\s*branch\s*=\s*(.+)$/mu.exec(block)
    const shallowMatch = /^\s*shallow\s*=\s*(.+)$/mu.exec(block)
    submodules.push({
      name: nameMatch[1],
      ...(pathMatch?.[1] ? { path: pathMatch[1].trim() } : {}),
      ...(branchMatch?.[1] ? { branch: branchMatch[1].trim() } : {}),
      ...(shallowMatch?.[1] ? { shallow: shallowMatch[1].trim() } : {}),
    })
  }
  return submodules
}

export function checkGitmodulesText(text: string): {
  checkedSubmodules: number
  violations: GitHygieneViolation[]
} {
  const submodules = parseGitmodules(text)
  const violations: GitHygieneViolation[] = []
  for (const sub of submodules) {
    const subPath = sub.path ?? ''
    if (
      !subPath.startsWith('upstream/') ||
      subPath.slice('upstream/'.length).includes('/')
    ) {
      violations.push({
        file: '.gitmodules',
        rule: 'submodule-outside-upstream',
        target: sub.name,
        message: `Submodule "${sub.name}" has path "${subPath || '(missing)'}"; submodules must live directly under upstream/<name>.`,
      })
    }
    if (!sub.branch) {
      violations.push({
        file: '.gitmodules',
        rule: 'submodule-missing-branch',
        target: sub.name,
        message: `Submodule "${sub.name}" is missing a branch pin in .gitmodules.`,
      })
    }
    if (sub.shallow !== 'true') {
      violations.push({
        file: '.gitmodules',
        rule: 'submodule-missing-shallow',
        target: sub.name,
        message: `Submodule "${sub.name}" must set "shallow = true" in .gitmodules.`,
      })
    }
  }
  return { checkedSubmodules: submodules.length, violations }
}

function isAllowedGitignorePath(relPath: string): boolean {
  return (
    relPath === '.gitignore' ||
    relPath.startsWith('template/') ||
    relPath.startsWith('upstream/')
  )
}

function listGitignoreCandidates(rootDir: string): readonly string[] {
  const index = getActiveRepoFileIndex(rootDir)
  if (index) {
    const trackedSet = index.gitSnapshot?.trackedSet
    const hits = index.byBase.get('.gitignore') ?? []
    return trackedSet ? hits.filter(p => trackedSet.has(p)) : hits
  }
  const tracked = getGitTrackedFiles(rootDir)
  if (tracked) {
    return tracked
  }
  const files: string[] = []
  collectFiles(rootDir, rootDir, name => name === '.gitignore', files, true)
  return files.toSorted()
}

export function checkGitHygiene(
  rootDir = REPO_ROOT,
  options: {
    files?: readonly string[]
    gitlinks?: readonly string[]
  } = {},
): GitHygieneSummary {
  const violations: GitHygieneViolation[] = []
  const trackedFiles = options.files
    ? [...options.files].map(toPosix)
    : listGitignoreCandidates(rootDir)

  for (const relPath of trackedFiles) {
    if (
      (relPath === '.gitignore' || relPath.endsWith('/.gitignore')) &&
      !isAllowedGitignorePath(relPath)
    ) {
      violations.push({
        file: relPath,
        rule: 'nested-gitignore',
        message: `Nested "${relPath}" violates the single root .gitignore policy; consolidate ignore rules in root .gitignore.`,
      })
    }
  }

  let checkedSubmodules = 0
  const index = getActiveRepoFileIndex(rootDir)
  const hasGitmodules = index
    ? index.fileSet.has('.gitmodules')
    : existsSync(path.resolve(rootDir, '.gitmodules'))
  if (hasGitmodules) {
    const gmResult = checkGitmodulesText(readTextCached(rootDir, '.gitmodules'))
    checkedSubmodules = gmResult.checkedSubmodules
    violations.push(...gmResult.violations)
  }

  const gitlinks = options.gitlinks
    ? [...options.gitlinks].map(toPosix)
    : getGitUpstreamGitlinks(rootDir)
  for (const linkPath of gitlinks) {
    violations.push({
      file: linkPath,
      rule: 'tracked-upstream-gitlink',
      message: `Tracked upstream gitlink "${linkPath}" (mode 160000) is forbidden; keep upstream references in .gitmodules only.`,
    })
  }

  return {
    ok: violations.length === 0,
    checkedSubmodules,
    violations,
  }
}

export function runCheckGitHygieneCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkGitHygiene(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Git hygiene check passed (${summary.checkedSubmodules} submodule(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Enforce single root .gitignore, shallow single-branch upstream/* .gitmodules, and zero tracked upstream gitlinks',
  help: 'Usage: node check-git-hygiene.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckGitHygieneCli, meta)
}
