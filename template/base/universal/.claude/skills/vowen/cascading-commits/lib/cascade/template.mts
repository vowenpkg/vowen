#!/usr/bin/env node
/**
 * @file Keel cascade — propagate a keel/template/ SHA to every
 *   keel repo. Uses the KEEL_SYNC=1 sentinel to bypass the no-revert-guard /
 *   overeager-staging-guard hooks without per-repo Allow-bypass phrases. Usage:
 *   node .claude/skills/vowen/cascading-commits/lib/cascade/template.mts
 *   <template-sha> Cascades into EVERY member of the canonical roster
 *   `../vowen-repos.json`; narrow one run with `--target`, `--skip`, or
 *   `--only`. Each repo's worktree is created off `origin/<default-branch>`,
 *   the keel sync CLI runs the selected targets, the resulting changes
 *   are committed, and verified admins use the registered admin transaction.
 *   Other accounts retain direct pushes with a PR fallback.
 */

// prefer-async-spawn: sync-required — cascade orchestrator runs
// sequentially across repos with exit-code gating; async would
// complicate the linear pipeline for no real concurrency win.
// prefer-spawn-over-execsync: same — top-level sync CLI flow.
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { errorMessage } from '../../../../../../scripts/vowen/errors/message.mts'
import { getDefaultLogger } from '../../../_shared/scripts/runtime.mts'

import { runCascadePreflightOrAbort } from './preflight.mts'
import { loadCascadeRoster } from './roster.mts'
import {
  gitCascade as git,
  gitSilentCascade as gitSilent,
  logCascadeTail as logTail,
  pushCascadeDefaultBranch,
  resolveCascadeBase as resolveBase,
  resolveCascadeLocalCheckout as resolveLocalCheckout,
  runCascadeCommand as run,
} from './process.mts'
import {
  keelSyncTargetNames,
  parseCascadeOptions,
  parseCascadeSourceArgs,
} from './options.mts'
import { cascadeSourcePaths, resolveCascadeSourceRoot } from './source.mts'
import { reconcilePrimaryCheckout } from '../primary-convergence.mts'
import { hydrateCascadedMember } from './hydration.mts'
import {
  assertLiveCascadeSource,
  needsCascadePackHydration,
  verifiedCascadePackSource,
} from './pack-source.mts'

const logger = getDefaultLogger()

const LOG_PATH_PREFIX = '/tmp/cascade-'
const PROJECTS = process.env['PROJECTS'] || path.join(os.homedir(), 'projects')

function usage(): never {
  logger.error(
    `usage: ${process.argv[1]} [--dry-run] [--target <sync-target>] [--skip <repo>[,<repo>…]] [--only <repo>[,<repo>…]] <template-sha>`,
  )
  process.exit(2)
}

const ARGV = process.argv.slice(2)
const SOURCE_ARGS = parseCascadeSourceArgs(ARGV)
const EXPLICIT_SOURCE = SOURCE_ARGS.values['source-root']
const WH_DIR =
  EXPLICIT_SOURCE === undefined
    ? path.join(PROJECTS, 'keel')
    : resolveCascadeSourceRoot(EXPLICIT_SOURCE, SOURCE_ARGS.positionals[0]!)
const registryPath = path.join(
  WH_DIR,
  'scripts/repo/constants/sync-targets.mts',
)
const registryModule = createRequire(import.meta.url)(registryPath) as {
  SYNC_TARGETS: Readonly<Record<string, { scopes: readonly string[] }>>
}
const keelTargets = keelSyncTargetNames(
  new Map(Object.entries(registryModule.SYNC_TARGETS)),
)
let options: ReturnType<typeof parseCascadeOptions>
try {
  options = parseCascadeOptions(ARGV, keelTargets)
} catch (error) {
  logger.error(errorMessage(error))
  usage()
}
const {
  dryRun: DRY_RUN,
  onlyRepos: ONLY_REPOS,
  skipRepos: SKIP_REPOS,
  syncTargets: CASCADE_SYNC_TARGETS,
  templateSha: TEMPLATE_SHA,
} = options

const SCRIPT_DIR = path.dirname(import.meta.dirname)
// The ONE canonical member list: every name the wave cascades into, plus each
// member's GitHub owner for a cross-org member like decmpfs.
const KEEL_REPOS_JSON = path.join(SCRIPT_DIR, 'keel-repos.json')

const ROSTER = loadCascadeRoster(KEEL_REPOS_JSON)
const OWNER_MAP = ROSTER.owners
function ownerOf(repo: string): string {
  return OWNER_MAP.get(repo) ?? 'example-org'
}
const { syncScript: WH_SCRIPT, cleanupScript: CLEANUP_SCRIPT } =
  cascadeSourcePaths(WH_DIR)

// Prepend the RUNNING node's own bin dir so the `node` (and corepack-managed
// pnpm) spawned by the cascade matches the toolchain that launched this script.
// Do NOT use NVM_BIN — it can point at a DIFFERENT Node whose corepack pnpm is
// an old version (e.g. v22's pnpm 11.0.0), which then fails a downstream repo's
// `packageManager: pnpm@11.5.x` version check and makes the cascade's `pnpm
// install` abort — silently committing without the reconciled lockfile.
const NODE_BIN_DIR = path.dirname(process.execPath)
process.env['PATH'] = `${NODE_BIN_DIR}:${process.env['PATH'] || ''}`

if (!existsSync(KEEL_REPOS_JSON)) {
  logger.error(`canonical roster not found at ${KEEL_REPOS_JSON}`)
  process.exit(2)
}
if (!existsSync(WH_SCRIPT)) {
  logger.error(`keel sync CLI not found at ${WH_SCRIPT}`)
  logger.error('set PROJECTS=<dir containing keel> before retrying')
  process.exit(2)
}
// CLEANUP_SCRIPT is optional — older keel checkouts won't have it.
// When missing, skip auto-cleanup; the cascade still runs.

function verifyLiveCascadeSource(): void {
  assertLiveCascadeSource(
    TEMPLATE_SHA,
    git(WH_DIR, ['rev-parse', 'HEAD']),
    git(WH_DIR, ['status', '--porcelain', '--', 'template/']),
  )
}
const HYDRATE_PACK =
  (EXPLICIT_SOURCE !== undefined && !DRY_RUN) ||
  needsCascadePackHydration(CASCADE_SYNC_TARGETS, {
    dryRun: DRY_RUN,
  })
if (HYDRATE_PACK) {
  try {
    verifyLiveCascadeSource()
  } catch (error) {
    logger.error(errorMessage(error))
    process.exit(2)
  }
}
runCascadePreflightOrAbort(WH_DIR, { dryRun: DRY_RUN })

const PACK_SOURCE = HYDRATE_PACK
  ? (() => {
      try {
        return verifiedCascadePackSource(
          TEMPLATE_SHA,
          run('pnpm', ['run', 'keel-pack:status', '--json'], {
            cwd: WH_DIR,
          }),
        )
      } catch (error) {
        logger.error(errorMessage(error))
        process.exit(2)
      }
    })()
  : undefined

const LOG_FILE = `${LOG_PATH_PREFIX}${TEMPLATE_SHA}.log`
writeFileSync(LOG_FILE, '')

function log(line: string): void {
  logger.info(line)
  appendFileSync(LOG_FILE, `${line}\n`)
}

const RESULTS: string[] = []

function recordPrimaryResult(
  repo: string,
  source: string,
  base: string,
  remoteResult: string,
): void {
  const local = reconcilePrimaryCheckout(source, base, git)
  const detail = local.detail ? ` (${local.detail})` : ''
  log(`  local primary: ${local.status}${detail}`)
  let result = `${repo}|${remoteResult}|local:${local.status}`
  if (PACK_SOURCE) {
    if (local.status === 'current' || local.status === 'ff') {
      if (repo === 'keel') {
        try {
          verifyLiveCascadeSource()
          result += '|pack:producer'
        } catch (error) {
          log(`  keel-pack: ${errorMessage(error)}`)
          result += '|pack:failed'
        }
      } else {
        try {
          const hydrated = hydrateCascadedMember(source, PACK_SOURCE)
          log(
            `  keel-pack: verified ${hydrated.ref} (${hydrated.appliedFileCount} files)`,
          )
          result += '|pack:verified'
        } catch (error) {
          log(`  keel-pack: ${errorMessage(error)}`)
          result += '|pack:failed'
        }
      }
    } else {
      result += '|pack:blocked'
    }
  }
  RESULTS.push(result)
}

log(`══ Cascade ${TEMPLATE_SHA}${DRY_RUN ? ' (DRY RUN)' : ''} ══`)
log(`Log: ${LOG_FILE}`)
log('')

// The wave IS the roster. keel-repos.json is the one canonical member list;
// deriving the wave from it means a member can never be missing from a
// cascade because a second hand-maintained copy fell behind. A sibling list
// drifted to 13 of 28 that way, and the 15 it omitted silently stopped
// receiving cascades. Narrow a single run with --skip, never with a file.
const keelReposRaw = [...ROSTER.names].toSorted()

if (keelReposRaw.length === 0) {
  logger.error(
    `cascade-template: the canonical roster ${KEEL_REPOS_JSON} lists no members — ` +
      `refusing the wave rather than writing into nothing.`,
  )
  process.exit(2)
}

for (let i = 0, { length } = keelReposRaw; i < length; i += 1) {
  const rawLine = keelReposRaw[i]!
  const repo = rawLine.trim()
  if (!repo || repo.startsWith('#')) {
    continue
  }
  if (ONLY_REPOS.size > 0 && !ONLY_REPOS.has(repo)) {
    continue
  }
  if (SKIP_REPOS.has(repo)) {
    log(`── ${repo} ──`)
    RESULTS.push(`${repo}|skip:requested`)
    continue
  }

  if (HYDRATE_PACK) {
    try {
      verifyLiveCascadeSource()
    } catch (error) {
      log(`── ${repo} ──`)
      log(`  ${errorMessage(error)}`)
      RESULTS.push(`${repo}|fail:source-changed`)
      break
    }
  }

  const src = resolveLocalCheckout(PROJECTS, repo)
  const wt = path.join('/tmp', `cascade-${repo}-${process.pid}`)
  log(`── ${repo} ──`)

  if (!src) {
    RESULTS.push(`${repo}|skip:no-git`)
    continue
  }

  const base = resolveBase(src)
  git(src, ['fetch', 'origin', base, '--quiet'])

  // Auto-clean stranded cascade artifacts from earlier waves. Safety rails
  // inside the script bail the repo (no-op) if anything looks ambiguous;
  // only removes commits matching the cascade subject regex, authored by a
  // trusted identity, touching only cascade-allowlisted files, and whose
  // template SHA strictly precedes origin's current cascade SHA. In dry-run we
  // pass --dry-run through so it REPORTS strandedness without mutating the
  // source repo.
  if (existsSync(CLEANUP_SCRIPT)) {
    const cleanupArgs = DRY_RUN
      ? [CLEANUP_SCRIPT, '--target', src, '--dry-run']
      : [CLEANUP_SCRIPT, '--target', src]
    const cleanup = run(process.execPath, cleanupArgs, { cwd: src })
    logTail(cleanup.stdout + cleanup.stderr, 3, log)
  }

  // Branch name reads `chore/keel-<sha>` — keeps the `chore/`
  // namespace convention and names the source explicitly. Replaces
  // the older `chore/sync-<sha>` form (no back-compat retained;
  // pre-rename stranded branches need a one-time hand cleanup).
  const branch = `chore/keel-${TEMPLATE_SHA}`

  gitSilent(src, ['worktree', 'remove', '--force', wt])
  gitSilent(src, ['branch', '-D', branch])

  const wtAdd = git(src, [
    'worktree',
    'add',
    '-b',
    branch,
    wt,
    `origin/${base}`,
  ])
  if (wtAdd.status !== 0) {
    logTail(wtAdd.stdout + wtAdd.stderr, 1, log)
    RESULTS.push(`${repo}|fail:worktree`)
    continue
  }
  logTail(wtAdd.stdout + wtAdd.stderr, 1, log)

  let sync = run(
    process.execPath,
    [WH_SCRIPT, ...CASCADE_SYNC_TARGETS, '--target', wt],
    { cwd: WH_DIR },
  )
  logTail(sync.stdout + sync.stderr, 3, log)

  if (sync.status !== 0) {
    sync = run(
      process.execPath,
      [WH_SCRIPT, ...CASCADE_SYNC_TARGETS, '--target', wt],
      { cwd: WH_DIR },
    )
    logTail(sync.stdout + sync.stderr, 3, log)
  }

  // Exit 3 is sync refusing on lockfile drift: pushing it would red-line
  // every downstream `--frozen-lockfile` CI. Bail rather than land it.
  if (sync.status === 3) {
    RESULTS.push(`${repo}|fail:lockfile-stale`)
    gitSilent(src, ['worktree', 'remove', '--force', wt])
    gitSilent(src, ['branch', '-D', branch])
    continue
  }
  if (sync.status !== 0) {
    RESULTS.push(`${repo}|fail:sync`)
    gitSilent(src, ['worktree', 'remove', '--force', wt])
    gitSilent(src, ['branch', '-D', branch])
    continue
  }
  if (HYDRATE_PACK) {
    try {
      verifyLiveCascadeSource()
    } catch (error) {
      log(`  ${errorMessage(error)}`)
      RESULTS.push(`${repo}|fail:source-changed`)
      gitSilent(src, ['worktree', 'remove', '--force', wt])
      gitSilent(src, ['branch', '-D', branch])
      break
    }
  }

  const residual = git(wt, [
    'status',
    '--porcelain',
    '--untracked-files=no',
  ]).stdout.trim()
  if (residual) {
    logTail(residual, 8, log)
    RESULTS.push(`${repo}|fail:residual-dirt`)
    gitSilent(src, ['worktree', 'remove', '--force', wt])
    gitSilent(src, ['branch', '-D', branch])
    continue
  }

  // Dry-run: report what WOULD change, then tear down without pushing. The
  // The sync step COMMITS inside the worktree, so the change
  // lands as a commit ahead of origin/<base> (not as `status --porcelain`
  // dirt). Measure the real delta as `origin/<base>..HEAD` (committed) plus any
  // residual uncommitted dirt, and stat against origin/<base> so deletions
  // (removed/renamed files the REMOVED_FILES + dir-mirror sweep) show too.
  if (DRY_RUN) {
    const aheadOut = git(wt, ['rev-list', '--count', `origin/${base}..HEAD`])
    const ahead =
      aheadOut.status === 0 ? parseInt(aheadOut.stdout.trim(), 10) || 0 : 0
    if (ahead === 0) {
      RESULTS.push(`${repo}|dry:noop`)
    } else {
      const stat = git(wt, ['diff', '--stat', `origin/${base}`]).stdout.trim()
      const fileCount = stat.split(/\r?\n/).filter(l => l.includes('|')).length
      logTail(stat, 14, log)
      RESULTS.push(
        `${repo}|dry:would-change(${fileCount} file(s), ${ahead} commit(s))`,
      )
    }
    gitSilent(src, ['worktree', 'remove', '--force', wt])
    gitSilent(src, ['branch', '-D', branch])
    continue
  }

  const aheadOut = git(wt, ['rev-list', '--count', `origin/${base}..HEAD`])
  const ahead =
    aheadOut.status === 0 ? parseInt(aheadOut.stdout.trim(), 10) || 0 : 0
  if (ahead === 0) {
    recordPrimaryResult(repo, src, base, 'noop')
    gitSilent(src, ['worktree', 'remove', '--force', wt])
    gitSilent(src, ['branch', '-D', branch])
    continue
  }

  const pushEnv = { ...process.env, KEEL_SYNC: '1' }
  const sourceSha = git(wt, ['rev-parse', 'HEAD']).stdout.trim()
  const delivery = pushCascadeDefaultBranch({
    branch: base,
    env: pushEnv,
    expectedRepo: `${ownerOf(repo)}/${repo}`,
    sourceSha,
    keelRoot: WH_DIR,
    worktree: wt,
  })
  const { result: push } = delivery
  logTail(push.stdout + push.stderr, 2, log)
  if (push.status === 0) {
    recordPrimaryResult(repo, src, base, `push:${base}`)
  } else if (!delivery.allowPrFallback) {
    RESULTS.push(`${repo}|fail:admin-push|worktree:${wt}|branch:${branch}`)
  } else {
    const branchPush = run(
      'git',
      ['push', '--no-verify', '-u', 'origin', branch],
      { cwd: wt, env: pushEnv },
    )
    logTail(branchPush.stdout + branchPush.stderr, 2, log)
    if (branchPush.status === 0) {
      const prCreate = run(
        'gh',
        [
          'pr',
          'create',
          '--repo',
          `${ownerOf(repo)}/${repo}`,
          '--base',
          base,
          '--head',
          branch,
          '--title',
          `chore(keel): cascade template@${TEMPLATE_SHA}`,
          '--body',
          `Auto-cascade of keel@${TEMPLATE_SHA}.`,
        ],
        { cwd: wt },
      )
      const prUrl =
        (prCreate.stdout + prCreate.stderr)
          .trim()
          .split(/\r?\n/)
          .filter(Boolean)
          .slice(-1)[0] ?? ''
      RESULTS.push(`${repo}|pr:${prUrl}|local:pending-pr`)
    } else {
      RESULTS.push(`${repo}|fail:push+pr`)
    }
  }

  if (delivery.retainWorktree) {
    log(
      `  Follow-up: run pnpm run github:admin:push --repo-root ${wt} --expected-source ${sourceSha} --json from ${WH_DIR}; retain branch ${branch} until recovery and delivery are confirmed.`,
    )
    continue
  }
  gitSilent(src, ['worktree', 'remove', '--force', wt])
  gitSilent(src, ['branch', '-D', branch])
}

log('')
log('════ RESULTS ════')
for (let i = 0, { length } = RESULTS; i < length; i += 1) {
  const entry = RESULTS[i]!
  log(`  ${entry}`)
}
if (
  !DRY_RUN &&
  RESULTS.some(result =>
    PACK_SOURCE
      ? !result.endsWith('|pack:producer') && !result.endsWith('|pack:verified')
      : !result.endsWith('|local:ff') && !result.endsWith('|local:current'),
  )
) {
  process.exitCode = 1
}
