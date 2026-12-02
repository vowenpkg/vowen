/**
 * @file Pure version comparison, warning formatting, touched-file collection,
 *   and structured `BumpResult` assembly helpers extracted from `run.mts`.
 */

import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  BUMP_USAGE,
  resolveBumpInvocation,
  unrecognizedFlagsMessage,
} from '../../bump/invocation.mts'
import { UNRELEASED_HEADING } from '../../changelog/compose.mts'

import type {
  BackupBranchGitExec,
  BackupBranchUnreleased,
} from '../../backup/branches/naming.mts'
import type { ConventionalCommit } from '../../changelog/commits.mts'
import type { ReleaseDerivation } from '../../lib/release-anchor.mts'
import type { NpmWorkspaceLayout } from '../../registry/npm/workspace.mts'
import type { BumpResult, BumpResultPackage } from './release-plan.mts'
import type { BumpSubjectResolution } from './subject.mts'

export interface BumpWarnLogger {
  warn(message: string): void
}

export type BumpRunCapture = (
  command: string,
  args: string[],
  cwd: string,
) => Promise<{ readonly code: number; readonly stdout: string }>

// Commit types a release treats as invisible: they carry no user-facing
// change, so a release made only of these needs an operator-named entry.
export const DERIVATION_INVISIBLE_TYPES = new Set(['chore', 'style', 'test'])

export function isLaterVersion(candidate: string, current: string): boolean {
  const parse = (version: string) => {
    const match =
      /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u.exec(
        version,
      )
    if (!match) {
      return undefined
    }
    const core = [Number(match[1]), Number(match[2]), Number(match[3])]
    const pre = match[4]?.split('.') ?? []
    if (
      core.some(value => !Number.isSafeInteger(value)) ||
      pre.some(
        part =>
          /^\d+$/u.test(part) &&
          ((part.length > 1 && part.startsWith('0')) ||
            !Number.isSafeInteger(Number(part))),
      )
    ) {
      return undefined
    }
    return { core, pre }
  }
  const left = parse(candidate)
  const right = parse(current)
  if (!left || !right) {
    return false
  }
  for (let i = 0; i < 3; i += 1) {
    if (left.core[i] !== right.core[i]) {
      return left.core[i]! > right.core[i]!
    }
  }
  if (left.pre.length === 0 || right.pre.length === 0) {
    return left.pre.length === 0 && right.pre.length > 0
  }
  for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i += 1) {
    const a = left.pre[i]
    const b = right.pre[i]
    if (a === undefined || b === undefined) {
      return b === undefined
    }
    if (a === b) {
      continue
    }
    const an = /^\d+$/u.test(a)
    const bn = /^\d+$/u.test(b)
    if (an && bn) {
      return BigInt(a) > BigInt(b)
    }
    if (an !== bn) {
      return !an
    }
    return a > b
  }
  return false
}

export function filterInvisibleSrcCommits(
  commits: readonly ConventionalCommit[],
  touchedFiles: ReadonlyMap<string, readonly string[]>,
  srcDir = 'src',
): ConventionalCommit[] {
  const prefix = `${srcDir}/`
  const out: ConventionalCommit[] = []
  for (let i = 0, { length } = commits; i < length; i += 1) {
    const commit = commits[i]!
    if (!DERIVATION_INVISIBLE_TYPES.has(commit.type) || commit.breaking) {
      continue
    }
    const files = touchedFiles.get(commit.hash)
    if (files?.some(file => file.startsWith(prefix))) {
      out.push(commit)
    }
  }
  return out
}

export async function collectCommitTouchedFiles(
  hashes: readonly string[],
  cwd: string,
  execCapture: BumpRunCapture,
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  for (const hash of hashes) {
    const result = await execCapture(
      'git',
      ['diff-tree', '--no-commit-id', '--name-only', '-r', hash],
      cwd,
    )
    out.set(
      hash,
      result.code === 0
        ? result.stdout
            .split(/\r?\n/u)
            .map(line => line.trim())
            .filter(Boolean)
        : [],
    )
  }
  return out
}

function appendBumpStepSummary(
  logger: BumpWarnLogger,
  heading: string,
  body: string,
): void {
  const summaryPath = process.env['GITHUB_STEP_SUMMARY']
  if (!summaryPath) {
    return
  }
  try {
    appendFileSync(summaryPath, `### ${heading}\n\n${body}\n`)
  } catch (error) {
    logger.warn(`Could not append the CI job summary: ${error}`)
  }
}

export function emitDerivationInvisibleWarning(
  invisible: readonly ConventionalCommit[],
  anchorLabel: string,
  logger: BumpWarnLogger,
): void {
  if (invisible.length === 0) {
    return
  }
  const named = invisible.map(
    commit =>
      `  ${commit.hash.slice(0, 7)} ${commit.type}${commit.scope ? `(${commit.scope})` : ''}: ${commit.description}`,
  )
  const body =
    `${invisible.length} commit(s) since ${anchorLabel} touch src/ but are ` +
    `typed chore/style/test — invisible to changelog derivation. If they ` +
    `carry user-facing work, add bullets under "${UNRELEASED_HEADING}" in ` +
    `CHANGELOG.md or retype the commits:\n${named.join('\n')}`
  logger.warn(body)
  appendBumpStepSummary(
    logger,
    'bump warning: derivation-invisible commits',
    body,
  )
}

export async function emitBackupBranchesWarning(
  baseRef: string,
  exec: BackupBranchGitExec,
  findBranches: (
    ref: string,
    gitExec: BackupBranchGitExec,
  ) => Promise<BackupBranchUnreleased[]>,
  logger: BumpWarnLogger,
): Promise<void> {
  let found: BackupBranchUnreleased[]
  try {
    found = await findBranches(baseRef, exec)
  } catch {
    return
  }
  if (found.length === 0) {
    return
  }
  const detail = found
    .map(
      branch =>
        `  ${branch.branch} — ${branch.commits.length} commit(s) not on ${baseRef}:\n` +
        branch.commits.map(commit => `      ${commit}`).join('\n'),
    )
    .join('\n')
  const body =
    `${found.length} backup branch(es) carry commit(s) NOT reachable from ` +
    `${baseRef} — a release cut now would SILENTLY OMIT that parked work:\n` +
    `${detail}\n` +
    `  Fix: land the backup branch (merge / cherry-pick into ${baseRef}) or ` +
    `discard it before releasing — the bump never auto-merges backup work.`
  logger.warn(body)
  appendBumpStepSummary(
    logger,
    'bump warning: backup branches with unreleased commits',
    body,
  )
}

export function buildBumpResult(config: {
  readonly changelogPath: string
  readonly dryRun: boolean
  readonly layout: NpmWorkspaceLayout
  readonly level: 'major' | 'minor' | 'patch' | undefined
  readonly manifestVersion: string
  readonly nextVersion: string
  readonly pkgName: string | undefined
  readonly releaseAs: string | undefined
  readonly reservationVersion: string | undefined
  readonly rootPath: string
  readonly writeOnly: boolean
}): BumpResult {
  const rel = (filePath: string): string =>
    path.relative(config.rootPath, filePath).split(path.sep).join('/') || '.'
  const packages: BumpResultPackage[] =
    config.layout.kind === 'multi'
      ? config.layout.packages.map(member => ({
          name: member.name,
          ecosystem: 'npm',
          dir: rel(member.dir),
          publish: true,
        }))
      : [
          {
            name: config.pkgName ?? config.layout.versionSource.name ?? 'root',
            ecosystem: 'npm',
            dir: rel(
              path.dirname(
                path.join(
                  config.rootPath,
                  config.layout.versionSource.relManifestPath,
                ),
              ),
            ),
            publish: true,
          },
        ]
  const files = [
    ...(config.layout.kind === 'multi'
      ? config.layout.packages.map(member => member.relManifestPath)
      : [config.layout.versionSource.relManifestPath]),
    rel(config.changelogPath),
  ].toSorted()
  const type =
    config.releaseAs && !config.level ? 'exact' : (config.level ?? 'minor')
  return {
    dryRun: config.dryRun,
    type,
    commit: undefined,
    message:
      config.dryRun || config.writeOnly
        ? undefined
        : `chore: bump version to ${config.nextVersion}`,
    units: [
      {
        name: undefined,
        type,
        tag: `v${config.nextVersion}`,
        from: config.manifestVersion,
        to: config.nextVersion,
        reason: config.reservationVersion ? 'reserved' : 'changed',
        packages,
      },
    ],
    ranges: [],
    files,
  }
}

export async function resolveCommittedBumpInfo(config: {
  readonly execCapture: BumpRunCapture
  readonly fallbackFiles: readonly string[]
  readonly rootPath: string
  readonly written: 'committed' | 'written-only'
}): Promise<{
  readonly commit: string | undefined
  readonly files: readonly string[]
}> {
  if (config.written !== 'committed') {
    return { commit: undefined, files: config.fallbackFiles }
  }
  const head = await config.execCapture(
    'git',
    ['rev-parse', 'HEAD'],
    config.rootPath,
  )
  const commit = head.code === 0 ? head.stdout.trim() || undefined : undefined
  if (!commit) {
    return { commit: undefined, files: config.fallbackFiles }
  }
  const committedFiles = await config.execCapture(
    'git',
    ['show', '--format=', '--name-only', commit],
    config.rootPath,
  )
  const files =
    committedFiles.code === 0
      ? committedFiles.stdout
          .split(/\r?\n/u)
          .map(line => line.trim())
          .filter(Boolean)
          .toSorted()
      : config.fallbackFiles
  return { commit, files: files.length > 0 ? files : config.fallbackFiles }
}

export async function resolveBumpMainContextWith(deps: {
  readonly deriveReleaseCommits: (config: {
    manifestPath: string
    manifestVersion: string
    packageName: string | undefined
    reservedVersion: string | undefined
  }) => Promise<ReleaseDerivation | undefined>
  readonly describeAnchor: (anchor: ReleaseDerivation['anchor']) => string
  readonly execCapture: BumpRunCapture
  readonly getArgs: () => string[]
  readonly logger: {
    fail(message: string): void
    log(message: string): void
    warn(message: string): void
  }
  readonly reservedBumpVersion: (config: {
    changelog: string
    manifestVersion: string
    releaseAs: string | undefined
    writeOnly: boolean
  }) => string | undefined
  readonly resolveBumpSubject: (root: string) => BumpSubjectResolution
  readonly rootPath: string
  readonly setExitCode: (code: number) => void
  readonly warnBackupBranches: (
    baseRef: string,
    exec: BackupBranchGitExec,
  ) => Promise<void>
}) {
  const invocation = resolveBumpInvocation(deps.getArgs())
  if (invocation.kind === 'usage') {
    deps.logger.log(BUMP_USAGE)
    return undefined
  }
  if (invocation.kind === 'refuse') {
    deps.logger.fail(unrecognizedFlagsMessage(invocation.unknownFlags))
    deps.setExitCode(1)
    return undefined
  }
  const { dryRun, emptyChangelogEntry, nightlyVersion, releaseAs, writeOnly } =
    invocation

  const subject = deps.resolveBumpSubject(deps.rootPath)
  if (subject.kind === 'refuse') {
    deps.logger.fail(subject.message)
    deps.setExitCode(1)
    return undefined
  }
  const { layout, manifestVersion, packageJsonRaw: pkgRaw, pkg } = subject

  await deps.warnBackupBranches('HEAD', args =>
    deps.execCapture('git', args, deps.rootPath),
  )

  const { changelogPath } = subject
  const originalChangelog = existsSync(changelogPath)
    ? readFileSync(changelogPath, 'utf8')
    : '# Changelog\n'
  const reservedVersion = deps.reservedBumpVersion({
    changelog: originalChangelog,
    manifestVersion,
    releaseAs,
    writeOnly,
  })
  const derivation = await deps.deriveReleaseCommits({
    reservedVersion,
    manifestPath: subject.manifestPath,
    manifestVersion,
    packageName: pkg.name,
  })
  if (!derivation) {
    deps.logger.fail(
      `Cannot anchor the changelog range: the registry is unreachable, or the previous ` +
        `release's v-tag / bump commit / publish time is missing.\n` +
        `  Fix: re-run online, or restore the previous release's tag ` +
        `(git tag v<version> <release-commit> && git push origin --tags).`,
    )
    deps.setExitCode(1)
    return undefined
  }
  const { anchor, base, commits } = derivation
  const anchorDescription = deps.describeAnchor(anchor)
  const candidates = commits.filter(
    commit => DERIVATION_INVISIBLE_TYPES.has(commit.type) && !commit.breaking,
  )
  emitDerivationInvisibleWarning(
    filterInvisibleSrcCommits(
      candidates,
      await collectCommitTouchedFiles(
        candidates.map(commit => commit.hash),
        deps.rootPath,
        deps.execCapture,
      ),
    ),
    anchorDescription,
    deps.logger,
  )
  return {
    __proto__: null,
    anchor,
    anchorDescription,
    base,
    changelogPath,
    commits,
    derivation,
    dryRun,
    emptyChangelogEntry,
    layout,
    manifestVersion,
    nightlyVersion,
    originalChangelog,
    pkg,
    pkgRaw,
    releaseAs,
    reservedVersion,
    writeOnly,
  }
}
