import { getScriptArgs, scriptStdio } from './process/script-output.mts'
import { existsSync } from 'node:fs'
import path from 'node:path'

import { getScriptLogger } from './process/script-output.mts'

import { normalizePath } from './paths/normalize.mts'
import { spawnSync } from './process/child-process.mts'
import { gitSync } from './git/exec.mts'

import {
  GENERATED_PATTERNS,
  isGenerated,
  isUnmerged,
} from '../../packages/ai/catalog/hooks/vowen/shared/landable.mts'
import { acquireGitMutex } from './git/mutex.mts'
import { commitPaths, reportCommitFailure } from './git/staged-commit.mts'
import type { StagedCommitResult } from './git/staged-commit.mts'
import { gitPorcelain } from './git/porcelain.mts'
import { aiahSubjects, summarizeGroups } from './land-work/ai-summary.mts'
import { commitMessage } from './land-work/message.mts'
import { expandStagedRenameSources } from './land-work/renames.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import { REPO_ROOT } from './paths.mts'

import type { ScriptMeta } from './process/main/run.mts'
import { UNTRACKED_BY_DEFAULT_PREFIXES } from '../../packages/ai/catalog/hooks/vowen/shared/peer-paths/shell.mts'

const logger = getScriptLogger()

const SOURCE_AREA_PREFIXES = [
  '.claude/',
  '.config/',
  '.github/',
  'docs/',
  'packages/',
  'scripts/',
  'src/',
  'template/',
  'test/',
]

export interface DirtyPath {
  readonly path: string
  readonly status: string
}

export interface CommitGroup {
  readonly paths: readonly string[]
  readonly scope: string
  readonly type: string
}

interface GitRun {
  readonly ok: boolean
  readonly out: string
}

function isUntrackedByDefault(p: string): boolean {
  const np = normalizePath(p)
  for (
    let i = 0, { length } = UNTRACKED_BY_DEFAULT_PREFIXES;
    i < length;
    i += 1
  ) {
    const prefix = UNTRACKED_BY_DEFAULT_PREFIXES[i]!
    if (np.startsWith(prefix)) {
      return true
    }
  }
  // A path segment (anchored at start or after `/`) ending in `-bundled` or
  // `-vendored`, followed by `/` or end-of-string.
  return /(?:^|\/)[^/]+-(?:bundled|vendored)(?:\/|$)/.test(np)
}

export function isSourceArea(p: string): boolean {
  const np = normalizePath(p)
  for (let i = 0, { length } = SOURCE_AREA_PREFIXES; i < length; i += 1) {
    const prefix = SOURCE_AREA_PREFIXES[i]!
    if (np.startsWith(prefix)) {
      return true
    }
  }
  return false
}

export { parsePorcelain } from './git/porcelain.mts'

export function deriveScope(p: string): string {
  let rest = normalizePath(p)
  if (rest.startsWith('template/base/universal/')) {
    rest = rest.slice('template/base/universal/'.length)
  }
  if (rest.startsWith('.claude/hooks/')) {
    return 'hooks'
  }
  if (rest.startsWith('.claude/skills/')) {
    return 'skills'
  }
  if (rest.startsWith('.claude/')) {
    return 'claude'
  }
  if (rest.startsWith('.config/')) {
    return 'config'
  }
  if (rest.startsWith('.github/')) {
    return 'ci'
  }
  if (rest.startsWith('docs/')) {
    return 'docs'
  }
  if (rest.startsWith('.vowen/scripts/')) {
    return 'vowen'
  }
  if (rest.startsWith('scripts/')) {
    return 'scripts'
  }
  if (rest.startsWith('test/')) {
    return 'test'
  }
  const pkg = /^packages\/((?:@[^/]+\/)?[^/]+)\//.exec(rest)
  if (pkg) {
    return pkg[1]!
  }
  if (!rest.includes('/')) {
    return 'repo'
  }
  const seg = rest.split('/')[0]!
  return seg.replace(/\.[^.]+$/, '') || 'repo'
}

export function deriveType(paths: readonly string[]): string {
  const isTest = (p: string): boolean =>
    /(?:^|\/)test\//.test(p) || /\.test\.[cm]?[jt]s$/.test(p)
  const isDoc = (p: string): boolean =>
    p.endsWith('.md') || /(?:^|\/)docs\//.test(p)
  if (paths.every(isTest)) {
    return 'test'
  }
  if (paths.every(isDoc)) {
    return 'docs'
  }
  return 'chore'
}

export function groupPaths(paths: readonly string[]): CommitGroup[] {
  const byScope = new Map<string, string[]>()
  for (const p of paths) {
    const scope = deriveScope(p)
    const list = byScope.get(scope)
    if (list) {
      list.push(p)
    } else {
      byScope.set(scope, [p])
    }
  }
  const groups: CommitGroup[] = []
  const scopes = [...byScope.keys()].toSorted()
  for (let i = 0, { length } = scopes; i < length; i += 1) {
    const scope = scopes[i]!
    const sorted = byScope.get(scope)!.slice().toSorted()
    groups.push({ paths: sorted, scope, type: deriveType(sorted) })
  }
  return groups
}

const DELETION_FLOOR = 50

export function splitGroupsPastDeletionFloor(
  groups: readonly CommitGroup[],
  deletedPaths: ReadonlySet<string>,
): CommitGroup[] {
  const out: CommitGroup[] = []
  for (const group of groups) {
    let chunk: string[] = []
    let chunkDeletions = 0
    for (const p of group.paths) {
      if (deletedPaths.has(p) && chunkDeletions >= DELETION_FLOOR - 1) {
        out.push({ paths: chunk, scope: group.scope, type: group.type })
        chunk = []
        chunkDeletions = 0
      }
      if (deletedPaths.has(p)) {
        chunkDeletions += 1
      }
      chunk.push(p)
    }
    if (chunk.length > 0) {
      out.push({ paths: chunk, scope: group.scope, type: group.type })
    }
  }
  return out
}

export interface PartitionedTree {
  readonly landable: string[]
  readonly skippedPeerTree: string[]
  readonly skippedGenerated: string[]
  readonly skippedOutsideSource: string[]
}

export function partitionTree(entries: readonly DirtyPath[]): PartitionedTree {
  const landable: string[] = []
  const skippedPeerTree: string[] = []
  const skippedGenerated: string[] = []
  const skippedOutsideSource: string[] = []
  for (const { path: filePath } of entries) {
    if (isUntrackedByDefault(filePath)) {
      skippedPeerTree.push(filePath)
    } else if (isGenerated(filePath)) {
      skippedGenerated.push(filePath)
    } else if (isSourceArea(filePath)) {
      landable.push(filePath)
    } else {
      skippedOutsideSource.push(filePath)
    }
  }
  return {
    landable,
    skippedPeerTree,
    skippedGenerated,
    skippedOutsideSource,
  }
}

export type LandScopeMode = 'restricted' | 'whole-tree'

export function reportSkippedPartition(
  partition: PartitionedTree,
  mode: LandScopeMode,
): void {
  const { skippedPeerTree } = partition
  if (skippedPeerTree.length) {
    logger.info(
      `Skipping ${skippedPeerTree.length} vendored/build path(s) (expected dirty).`,
    )
  }
  if (partition.skippedGenerated.length) {
    logger.info(
      `Skipping ${partition.skippedGenerated.length} generated path(s) (lockfile/bundle/build).`,
    )
  }
  if (mode === 'whole-tree' && partition.skippedOutsideSource.length) {
    logger.warn(
      `${partition.skippedOutsideSource.length} dirty path(s) outside source areas — NOT landed, review manually:`,
    )
    const ps = partition.skippedOutsideSource.slice(0, 10)
    for (let i = 0, { length } = ps; i < length; i += 1) {
      const p = ps[i]!
      logger.warn(`  ${p}`)
    }
  }
}

function git(cwd: string, args: readonly string[]): GitRun {
  const r = gitSync(args, {
    cwd,
    stdioString: false,
    timeout: 60_000,
  })
  return {
    ok: r.status === 0,
    out: `${String(r.stdout ?? '')}${String(r.stderr ?? '')}`,
  }
}

export { GENERATED_PATTERNS, isGenerated, isUnmerged }

function inProgressOp(cwd: string): string | undefined {
  const gitDir = git(cwd, ['rev-parse', '--git-dir'])
  if (!gitDir.ok) {
    return undefined
  }
  const dir = path.resolve(cwd, gitDir.out.trim())
  if (
    existsSync(path.join(dir, 'rebase-merge')) ||
    existsSync(path.join(dir, 'rebase-apply'))
  ) {
    return 'rebase'
  }
  if (existsSync(path.join(dir, 'MERGE_HEAD'))) {
    return 'merge'
  }
  if (existsSync(path.join(dir, 'CHERRY_PICK_HEAD'))) {
    return 'cherry-pick'
  }
  return undefined
}

export function runFix(paths: readonly string[]): boolean {
  if (paths.length === 0) {
    return true
  }
  logger.log(
    `land-work: format + lint-fix pass over ${paths.length} path(s)...`,
  )
  const r = spawnSync(
    process.execPath,
    ['.vowen/scripts/lint.mts', '--fix', ...paths],
    { cwd: REPO_ROOT, stdio: scriptStdio('inherit') },
  )
  if (r.status !== 0) {
    logger.fail(
      `land-work: format + lint-fix failed (exit ${r.status}) — land by hand.`,
    )
    return false
  }
  return true
}

export function runsync(): boolean {
  logger.log('land-work: dogfood sync (template → live)...')
  const r = spawnSync(process.execPath, ['scripts/repo/dogfood/fix.mts'], {
    cwd: REPO_ROOT,
    stdio: scriptStdio('inherit'),
  })
  if (r.status !== 0) {
    logger.warn(
      `land-work: dogfood sync exited ${r.status} (a WIP template dir is preserved, not swept) — the next sync ships it once committed.`,
    )
    return false
  }
  return true
}

async function landGroup(
  cwd: string,
  group: CommitGroup,
  options?:
    | {
        aiSummary?: string | undefined
        aiSubject?: string | undefined
        results?: StagedCommitResult[] | undefined
      }
    | undefined,
): Promise<boolean> {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const { aiSummary, aiSubject, results } = opts
  const message = commitMessage(group, aiSummary, aiSubject)
  const [subject = message, ...bodyLines] = message.split(/\r?\n/)
  const result = await commitPaths(cwd, {
    body: bodyLines.join('\n').trim() || undefined,
    message: subject,
    mutexHeldByCaller: true,
    paths: group.paths,
  })
  results?.push(result)
  if (!result.committed || !result.committedSha || !result.committedTree) {
    reportCommitFailure(result, group.paths)
    return false
  }
  if (result.fixedPaths.length > 0) {
    logger.info(
      `lint-fixed ${result.fixedPaths.length} path(s) before landing ${group.scope}`,
    )
  }
  logger.success(`landed ${subject}`)
  return true
}

export interface LandGroupsConfig {
  readonly aiSubjects: ReadonlyMap<string, string>
  readonly aiSummaries: ReadonlyMap<string, string>
  readonly cwd: string
  readonly groups: readonly CommitGroup[]
  readonly results?: StagedCommitResult[] | undefined
}

export async function landGroupsUnderMutex(
  config: LandGroupsConfig,
): Promise<boolean> {
  const { aiSubjects, aiSummaries, cwd, groups } = config
  const release = await acquireGitMutex(cwd)
  if (!release) {
    logger.warn(
      'land-work: another session holds the landing mutex for this repo — ' +
        'skipped this pass; the work stays dirty and lands on the next turn end.',
    )
    return false
  }
  let failed = 0
  try {
    for (let i = 0, { length } = groups; i < length; i += 1) {
      const group = groups[i]!
      const landed = await landGroup(cwd, group, {
        aiSummary: aiSummaries.get(group.scope),
        aiSubject: aiSubjects.get(group.scope),
        results: config.results,
      })
      if (!landed) {
        failed += 1
      }
    }
  } finally {
    await release()
  }
  return failed === 0
}

export async function main(
  cwd: string = REPO_ROOT,
  results: StagedCommitResult[] = [],
): Promise<number> {
  const argv = getScriptArgs()
  let restrictTo = new Set(argv.filter(a => !a.startsWith('-')))
  const scopeMode: LandScopeMode =
    restrictTo.size > 0 ? 'restricted' : 'whole-tree'
  const status = gitPorcelain(cwd, { noRenames: true, untrackedAll: true })
  if (!status.ok) {
    logger.fail('git status failed — not a git repo, or git unavailable.')
    return 1
  }
  const op = inProgressOp(cwd)
  if (op) {
    logger.info(
      `A ${op} is in progress — landing its fresh source files; unmerged conflicts are skipped.`,
    )
  }
  const allEntries = status.entries
  if (allEntries.length === 0) {
    logger.log('Working tree clean — nothing to land.')
    return 0
  }
  const unmerged = allEntries.filter(e => isUnmerged(e.status))
  if (unmerged.length) {
    logger.warn(
      `Skipping ${unmerged.length} unmerged/conflicted path(s) — resolve by hand.`,
    )
  }
  const entries = allEntries.filter(e => !isUnmerged(e.status))
  const partition = partitionTree(entries)
  if (scopeMode === 'restricted') {
    const expanded = expandStagedRenameSources(cwd, restrictTo)
    if (!expanded) {
      logger.fail(
        'land-work: cannot read staged renames. Expected a readable index. Repair the index and retry.',
      )
      return 1
    }
    restrictTo = expanded
  }
  const landable =
    scopeMode === 'restricted'
      ? partition.landable.filter(p => restrictTo.has(p))
      : partition.landable
  reportSkippedPartition(partition, scopeMode)
  if (landable.length === 0) {
    logger.log('No landable source changes.')
    return 0
  }
  const deletedPaths = new Set(
    entries.filter(e => e.status.includes('D')).map(e => e.path),
  )
  const groups = splitGroupsPastDeletionFloor(
    groupPaths(landable),
    deletedPaths,
  )
  process.env['VOWEN_LAND_WORK_ACTIVE'] = '1'
  const summaries = await summarizeGroups(cwd, groups)
  const subjects = await aiahSubjects(cwd, groups)
  const groupedPaths = groups.flatMap(g => g.paths)
  if (!runFix(groupedPaths)) {
    return 1
  }
  const landed = await landGroupsUnderMutex({
    aiSubjects: subjects,
    aiSummaries: summaries,
    cwd,
    groups,
    results,
  })
  if (landed) {
    runsync()
  }
  return landed ? 0 : 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'groups the selected working-tree paths into signed commits in the current checkout',
  help: `Usage: node .vowen/scripts/land.mts [flags] [paths...]

  [paths...]  restrict landing to exactly these repo-relative paths`,
  json: 'result',
  intents: [
    'land working tree into signed commits',
    'group and commit changes',
  ],
}

if (isMainModule(import.meta.url)) {
  runMain(async () => {
    const commits: StagedCommitResult[] = []
    const exitCode = await main(REPO_ROOT, commits)
    return { __proto__: null, exitCode, data: { commits } }
  }, SCRIPT_META)
}
