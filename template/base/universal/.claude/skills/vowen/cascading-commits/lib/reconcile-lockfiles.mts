#!/usr/bin/env node
/*
 * @file Reconcile + push `pnpm-lock.yaml` across the keel after a cascade wave
 *   that landed catalog / dependency changes but committed WITHOUT the lockfile
 *   (the cascade excludes a stale lockfile when its `pnpm install` can't
 *   reconcile — e.g. a wrong-pnpm-on-PATH subprocess). Per keel repo:
 *
 *   1. Worktree off `origin/<base>`, which has the cascade commit.
 *   2. `pnpm install` to regenerate the lockfile against the new catalog.
 *   3. If the lockfile changed: commit `chore(keel): reconcile
 *      pnpm-lock.yaml after cascade` (KEEL_SYNC sentinel) + push direct.
 *   4. Force-clean the worktree. Runs under the same KEEL_SYNC=1 sentinel as
 *      cascade-template: the no-revert-guard / overeager-staging-guard hooks
 *      allowlist the `--no-verify` commit/push when the message starts with
 *      `chore(keel):`. Reuses the roster + checkout-resolution from the
 *      sibling cascade. Idempotent: a repo whose lockfile is already current
 *      reports `noop`. Usage: node .../reconcile-lockfiles.mts [--skip
 *      <repo>[,<repo>…]]
 */

import { spawnSync } from '../../../../../scripts/vowen/process/child-process.mts'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import {
  releaseWorktreeReservation,
  worktreePathFor,
} from '../../../../../scripts/vowen/git/worktree.mts'
import { queueWorktreeSweep } from '../../../../../scripts/vowen/worktree/sweep/worker.mts'

import { getDefaultLogger } from '../../_shared/scripts/runtime.mts'

const logger = getDefaultLogger()

const ARGV = process.argv.slice(2)
const SKIP_REPOS = new Set<string>()
for (let i = 0, { length } = ARGV; i < length; i += 1) {
  if (ARGV[i] === '--skip' && ARGV[i + 1]) {
    const skipArgs = ARGV[i + 1]!.split(',')
    for (let j = 0, { length: skipLength } = skipArgs; j < skipLength; j += 1) {
      const name = skipArgs[j]!.trim()
      if (name) {
        SKIP_REPOS.add(name)
      }
    }
  }
}

const SCRIPT_DIR = import.meta.dirname
const KEEL_REPOS_FILE = path.join(SCRIPT_DIR, 'keel-repos.txt')
const PROJECTS = process.env['PROJECTS'] || path.join(os.homedir(), 'projects')

// Prepend the RUNNING node's own bin dir so spawned `pnpm` resolves the same
// toolchain that launched this script. Do NOT use NVM_BIN — it can point at a
// different Node whose corepack-managed pnpm is an OLD version (e.g. v22's
// pnpm 11.0.0), which then fails the repo's `packageManager: pnpm@11.5.x`
// version check and aborts `pnpm install`.
const NODE_BIN_DIR = path.dirname(process.execPath)
process.env['PATH'] = `${NODE_BIN_DIR}:${process.env['PATH'] || ''}`

if (!existsSync(KEEL_REPOS_FILE)) {
  logger.error(`keel-repos.txt not found at ${KEEL_REPOS_FILE}`)
  process.exit(2)
}

type RunResult = { status: number; stdout: string; stderr: string }

function run(
  cmd: string,
  args: string[],
  config: {
    cwd: string
    env?: NodeJS.ProcessEnv | undefined
    timeoutMs?: number | undefined
  },
): RunResult {
  const cfg = { __proto__: null, ...config } as typeof config
  const r = spawnSync(cmd, args, {
    cwd: cfg.cwd,
    env: cfg.env ?? process.env,
    encoding: 'utf8',
    // A hung install, Keel Firewall proxy contention on a large repo, would
    // otherwise hang the reconcile for hours; cap it. SIGTERM on timeout.
    timeout: cfg.timeoutMs,
  })
  return {
    status: r.status ?? 1,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
  }
}

function git(cwd: string, args: string[]): RunResult {
  return run('git', args, { cwd })
}

function gitSilent(cwd: string, args: string[]): void {
  spawnSync('git', args, { cwd, stdio: 'ignore' })
}

function resolveLocalCheckout(canonical: string): string | undefined {
  let candidate = path.join(PROJECTS, canonical)
  if (existsSync(path.join(candidate, '.git'))) {
    return candidate
  }
  candidate = canonical.startsWith('socket-')
    ? path.join(PROJECTS, canonical.slice('socket-'.length))
    : path.join(PROJECTS, `socket-${canonical}`)
  if (existsSync(path.join(candidate, '.git'))) {
    return candidate
  }
  return undefined
}

function resolveBase(src: string): string {
  const sym = git(src, ['symbolic-ref', 'refs/remotes/origin/HEAD'])
  if (sym.status === 0) {
    return sym.stdout.trim().replace(/^refs\/remotes\/origin\//, '')
  }
  for (const candidate of ['main', 'master']) {
    if (
      git(src, [
        'show-ref',
        '--verify',
        '--quiet',
        `refs/remotes/origin/${candidate}`,
      ]).status === 0
    ) {
      return candidate
    }
  }
  return 'main'
}

const RESULTS: string[] = []
const keelReposRaw = readFileSync(KEEL_REPOS_FILE, 'utf8').split(/\r?\n/)

for (let i = 0, { length } = keelReposRaw; i < length; i += 1) {
  const rawLine = keelReposRaw[i]!
  const repo = rawLine.trim()
  if (!repo || repo.startsWith('#')) {
    continue
  }
  if (SKIP_REPOS.has(repo)) {
    RESULTS.push(`${repo}|skip:requested`)
    continue
  }
  const src = resolveLocalCheckout(repo)
  if (!src) {
    RESULTS.push(`${repo}|skip:no-git`)
    continue
  }
  logger.info(`── ${repo} ──`)
  void queueWorktreeSweep({ repoRoot: src, reason: 'visit' }).catch(
    () => undefined,
  )
  const base = resolveBase(src)
  git(src, ['fetch', 'origin', base, '--quiet'])
  const wt = worktreePathFor(`reconcile-${repo}`)
  try {
    const wtAdd = git(src, ['worktree', 'add', '-q', wt, `origin/${base}`])
    if (wtAdd.status !== 0) {
      RESULTS.push(`${repo}|fail:worktree`)
      continue
    }

    // Lockfile-only first: this resolves the lockfile WITHOUT the fetch/link
    // phase, so it's near-instant and never touches the Keel Firewall proxy
    // the phase that stalls on a large repo. If it reports the lockfile is
    // already current, the full install is unnecessary — most repos after a
    // cascade are exactly this case. 2-minute cap as a backstop.
    const probe = run('pnpm', ['install', '--lockfile-only'], {
      cwd: wt,
      timeoutMs: 2 * 60 * 1000,
    })
    const lockChanged = git(wt, [
      'status',
      '--porcelain',
      '--',
      'pnpm-lock.yaml',
    ])
    if (probe.status === 0 && lockChanged.stdout.trim() === '') {
      // Lockfile already current — nothing to reconcile. Don't run the full
      // proxy-bound, hang-prone, install at all.
      RESULTS.push(`${repo}|noop:lockfile-current`)
      gitSilent(src, ['worktree', 'remove', '--force', wt])
      continue
    }

    // Lockfile drifted, or the probe couldn't decide — do the full install to
    // materialize it, but cap it so a proxy stall can't hang the reconcile.
    const install = run(
      'pnpm',
      // `--force`: pnpm 12 dropped `confirmModulesPurge` as a config key; the
      // modules-purge prompt (ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY) is now
      // waived by `--force`, which rebuilds node_modules without a TTY.
      ['install', '--force'],
      {
        cwd: wt,
        timeoutMs: 8 * 60 * 1000,
      },
    )
    if (install.status !== 0) {
      RESULTS.push(`${repo}|fail:install`)
      // Surface the real failure — an error message is UI; `fail:install` alone
      // forces the reader to reproduce the install by hand. Print the tail of
      // stderr, then stdout, so the cause (a missing export, a version-check
      // abort, a build-script crash, or a timeout) is visible in the RESULTS run.
      const detail = (install.stderr.trim() || install.stdout.trim()).slice(
        -1500,
      )
      if (detail) {
        logger.error(`  pnpm install failed in ${repo}:`)
        logger.error(detail)
      }
      gitSilent(src, ['worktree', 'remove', '--force', wt])
      continue
    }

    const dirty = git(wt, [
      'status',
      '--porcelain',
      'pnpm-lock.yaml',
    ]).stdout.trim()
    if (!dirty) {
      RESULTS.push(`${repo}|noop:lockfile-current`)
      gitSilent(src, ['worktree', 'remove', '--force', wt])
      continue
    }

    const keelEnv = { ...process.env, KEEL_SYNC: '1', CI: 'true' }
    git(wt, ['add', 'pnpm-lock.yaml'])
    const commit = run(
      'git',
      [
        'commit',
        '--no-verify',
        '-m',
        'chore(keel): reconcile pnpm-lock.yaml after cascade',
      ],
      { cwd: wt, env: keelEnv },
    )
    if (commit.status !== 0) {
      RESULTS.push(`${repo}|fail:commit`)
      gitSilent(src, ['worktree', 'remove', '--force', wt])
      continue
    }
    const push = run('git', ['push', '--no-verify', 'origin', `HEAD:${base}`], {
      cwd: wt,
      env: keelEnv,
    })
    RESULTS.push(
      push.status === 0 ? `${repo}|push:${base}` : `${repo}|fail:push`,
    )
    gitSilent(src, ['worktree', 'remove', '--force', wt])
  } finally {
    releaseWorktreeReservation(wt)
  }
}

logger.info('')
logger.info('════ RESULTS ════')
for (let i = 0, { length } = RESULTS; i < length; i += 1) {
  logger.info(`  ${RESULTS[i]!}`)
}
