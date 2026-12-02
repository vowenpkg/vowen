/**
 * @file Vowen doctor — git hygiene probes (GAP 3/5/6/10). Runs the git
 *   commands doctor.mts needs to detect unsigned commits, a diverged default
 *   branch, removable sync worktrees, and stranded sync artifacts, then
 *   hands each raw output to the shared git-gap / stranded-sync-gap
 *   detectors. The caller invokes this phase automatically, and this module
 *   returns immediately outside an actual Git checkout.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { spawnSync } from '../../process/child-process.mts'
import { splitLines } from '../../strings/lines.mts'

import { gitSync } from '../../git/exec.mts'

import {
  applyGhDefaultRepoFix,
  detectGhDefaultRepoGap,
} from '../../check/gh-default-repo-matches-origin.mts'
import type { DoctorFinding } from '../catalog/gap.mts'
import {
  detectDivergedMain,
  detectRemovableWorktrees,
  detectUnsignedCommits,
} from './gap.mts'
import {
  detectStrandedSync,
  formatStrandedSyncFinding,
  strandedBailReason,
} from '../stranded-sync/gap.mts'

// True when the repo at `cwd` is on the `squash-history` cadence — its roster
// entry (`.claude/skills/vowen/_shared/vowen-repos.json`) lists
// `squash-history` in `optIns`. Such a repo squashes local history and
// force-pushes over origin, so a diverged (behind > 0) local main is the
// intended state, not a defect. Resolves the repo name from the origin remote,
// falling back to the directory name. Any read/parse error yields false (the
// divergence probe then behaves as before).
export function isSquashHistoryRepo(cwd: string): boolean {
  const rosterPath = path.join(
    cwd,
    '.claude/skills/vowen/_shared/vowen-repos.json',
  )
  if (!existsSync(rosterPath)) {
    return false
  }
  let repoName = path.basename(cwd)
  const remoteR = gitSync(['config', '--get', 'remote.origin.url'], {
    cwd,
    timeout: 5000,
  })
  if (remoteR.status === 0 && typeof remoteR.stdout === 'string') {
    const slug = remoteR.stdout
      .trim()
      .replace(/\.git$/, '')
      .split(/[/:]/)
      .pop()
    if (slug) {
      repoName = slug
    }
  }
  try {
    const roster = JSON.parse(readFileSync(rosterPath, 'utf8')) as {
      repos?:
        | Array<{ name?: string | undefined; optIns?: string[] | undefined }>
        | undefined
    }
    const entry = roster.repos?.find(r => r.name === repoName)
    return Boolean(entry?.optIns?.includes('squash-history'))
  } catch {
    return false
  }
}

// Resolve the default branch name for git probes. Falls back to 'main'.
export function resolveDefaultBranch(cwd: string): string {
  const r = spawnSync(
    'git',
    ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'],
    { cwd, stdioString: true, timeout: 10_000 },
  )
  if (r.status === 0 && typeof r.stdout === 'string') {
    const ref = r.stdout.trim()
    const slash = ref.lastIndexOf('/')
    return slash >= 0 ? ref.slice(slash + 1) : ref
  }
  return 'main'
}

/**
 * Whether a probe run may repair what it finds, or only report it.
 */
export type DoctorProbeMode = 'fix' | 'report'

/**
 * GAP 5: unsigned commits on the default branch. Undefined when the log cannot
 * be read — an unreadable log is not evidence of an unsigned commit.
 */
function probeUnsignedCommits(
  cwd: string,
  defaultBranch: string,
): DoctorFinding | undefined {
  const logR = spawnSync(
    'git',
    ['log', '--format=%H\t%G?', `origin/${defaultBranch}..HEAD`],
    { cwd, stdioString: true, timeout: 30_000 },
  )
  if (logR.status !== 0 || typeof logR.stdout !== 'string') {
    return undefined
  }
  return detectUnsignedCommits(logR.stdout)
}

/**
 * GAP 6: the default branch diverged from origin. Reads the LOCAL ref only —
 * no `git fetch` runs here, so the ref may be stale but the probe never
 * touches the network.
 */
function probeDivergedDefaultBranch(
  cwd: string,
  defaultBranch: string,
): DoctorFinding | undefined {
  const rlrR = spawnSync(
    'git',
    ['rev-list', '--left-right', '--count', `origin/${defaultBranch}...HEAD`],
    { cwd, stdioString: true, timeout: 30_000 },
  )
  if (rlrR.status !== 0 || typeof rlrR.stdout !== 'string') {
    return undefined
  }
  const parts = rlrR.stdout.trim().split(/\s+/)
  const behind = parseInt(parts[0] ?? '0', 10)
  const ahead = parseInt(parts[1] ?? '0', 10)
  if (Number.isNaN(behind) || Number.isNaN(ahead)) {
    return undefined
  }
  return detectDivergedMain(ahead, behind, {
    squashHistory: isSquashHistoryRepo(cwd),
  })
}

/**
 * GAP 12: gh's default repo is not origin. In a fork checkout, bare gh
 * commands resolve the fork PARENT unless `gh repo set-default` was run —
 * workflow dispatches 404 and issue/PR queries read the wrong repo. Local-only
 * probe; in `fix` mode it marks origin as gh's default and reports nothing.
 */
function probeGhDefaultRepo(
  cwd: string,
  mode: DoctorProbeMode,
): DoctorFinding | undefined {
  const ghGap = detectGhDefaultRepoGap(cwd)
  if (!ghGap || (mode === 'fix' && applyGhDefaultRepoFix(cwd))) {
    return undefined
  }
  return {
    fix: ghGap.fix,
    fixable: true,
    saw: ghGap.reason,
    what: 'gh default repo does not match origin',
    wanted: `bare gh commands targeting origin (${ghGap.origin})`,
    where: `${cwd}/.git/config`,
  }
}

/**
 * The sync worktrees named in `git worktree list --porcelain` output, one
 * `<branch>  <path>` entry each.
 */
function strandedWorktreeEntries(worktreeOutput: string | undefined): string[] {
  if (worktreeOutput === undefined) {
    return []
  }
  return worktreeOutput
    .split('\n\n')
    .filter(block => /branch refs\/heads\/chore\/vowen-/.test(block))
    .map(block => {
      const branchLine = block.match(/branch refs\/heads\/(.+)/)?.[1] ?? ''
      const pathLine = block.match(/worktree (.+)/)?.[1] ?? ''
      return `${branchLine}  ${pathLine}`
    })
    .filter(entry => entry.trim() !== '  ')
}

/**
 * The `<sha>\t<subject>` lines for every commit local main holds above origin.
 */
function localAheadSubjects(cwd: string, defaultBranch: string): string[] {
  const logSubjectR = spawnSync(
    'git',
    ['log', '--format=%H\t%s', `origin/${defaultBranch}..HEAD`],
    { cwd, stdioString: true, timeout: 30_000 },
  )
  const localAhead: string[] = []
  if (logSubjectR.status !== 0 || typeof logSubjectR.stdout !== 'string') {
    return localAhead
  }
  const logLines = splitLines(logSubjectR.stdout)
  for (let i = 0, { length } = logLines; i < length; i += 1) {
    const trimmed = logLines[i]!.trim()
    if (trimmed) {
      localAhead.push(trimmed)
    }
  }
  return localAhead
}

/**
 * GAP 3 in a vowen member, where `cleanup-stranded.mts` is vowen-only:
 * detect the same `chore(vowen): sync template@<sha>` pattern inline,
 * without the destructive apply side.
 *
 * A non-sync commit among the local-ahead set means the remedy
 * (`reset --hard origin/<base>`) would destroy real work, so nothing is
 * reported — the same rail cleanup-stranded's planner enforces.
 */
function probeStrandedSyncInline(config: {
  cwd: string
  defaultBranch: string
  worktreeOutput: string | undefined
}): DoctorFinding | undefined {
  const { cwd, defaultBranch, worktreeOutput } = config
  const localAhead = localAheadSubjects(cwd, defaultBranch)
  const bailReason = strandedBailReason(localAhead)
  const strandedCommits = bailReason
    ? []
    : localAhead.filter(entry =>
        /chore\(vowen\): sync template@[0-9a-f]+/.test(entry),
      )
  const strandedWorktrees = strandedWorktreeEntries(worktreeOutput)
  if (strandedCommits.length === 0 && strandedWorktrees.length === 0) {
    return undefined
  }
  return formatStrandedSyncFinding({
    bailReason: undefined,
    strandedCommits,
    strandedWorktrees,
  })
}

/**
 * GAP 3: stranded sync artifacts — local-only sync commits and
 * superseded sync worktrees. Prefers `cleanup-stranded --dry-run` when the
 * vowen-owned script is present, and falls back to inline detection in a
 * vowen member, where `scripts/repo/` is not synced. A missing script that
 * silently reported healthy would be a fail-open violation of the fail-LOUD
 * rule, so the fallback is a real probe rather than a skip.
 */
function probeStrandedSync(config: {
  cwd: string
  defaultBranch: string
  worktreeOutput: string | undefined
}): DoctorFinding | undefined {
  const { cwd, defaultBranch, worktreeOutput } = config
  const cleanupScriptPath = path.join(
    cwd,
    'scripts',
    'repo',
    'cleanup-stranded.mts',
  )
  if (!existsSync(cleanupScriptPath)) {
    return probeStrandedSyncInline({ cwd, defaultBranch, worktreeOutput })
  }
  // Vowen checkout: shell to the authoritative implementation.
  const strandedR = spawnSync(
    process.execPath,
    ['scripts/repo/cleanup-stranded.mts', '--target', '.', '--dry-run'],
    { cwd, stdioString: true, timeout: 60_000 },
  )
  const strandedOut = [
    typeof strandedR.stdout === 'string' ? strandedR.stdout : '',
    typeof strandedR.stderr === 'string' ? strandedR.stderr : '',
  ]
    .join('\n')
    .trim()
  if (!strandedOut) {
    return undefined
  }
  return detectStrandedSync(strandedOut)
}

// GAP 3/5/6/10: cheap, read-only Git hygiene probes run in every Git repo.
export function runGitHygieneProbes(config: {
  cwd: string
  doFix: boolean
}): DoctorFinding[] {
  const cfg = Object.assign(Object.create(null), config) as typeof config
  const findings: DoctorFinding[] = []
  const gitDir = path.join(cfg.cwd, '.git')
  if (!existsSync(gitDir)) {
    return findings
  }
  const { cwd } = cfg
  const defaultBranch = resolveDefaultBranch(cwd)
  const mode: DoctorProbeMode = cfg.doFix ? 'fix' : 'report'

  // GAP 10's worktree listing is collected once and reused by GAP 3.
  const wtR = gitSync(['worktree', 'list', '--porcelain'], {
    cwd,
    timeout: 15_000,
  })
  const worktreeOutput =
    wtR.status === 0 && typeof wtR.stdout === 'string' ? wtR.stdout : undefined

  // Probe order IS the reporting order, and each entry runs as it is built —
  // the gh probe repairs under `fix` mode, so the sequence is load-bearing.
  const probed: Array<DoctorFinding | undefined> = [
    probeUnsignedCommits(cwd, defaultBranch),
    probeDivergedDefaultBranch(cwd, defaultBranch),
    probeGhDefaultRepo(cwd, mode),
    worktreeOutput === undefined
      ? undefined
      : detectRemovableWorktrees(worktreeOutput),
    probeStrandedSync({ cwd, defaultBranch, worktreeOutput }),
  ]
  for (let i = 0, { length } = probed; i < length; i += 1) {
    const finding = probed[i]
    if (finding) {
      findings.push(finding)
    }
  }

  return findings
}
