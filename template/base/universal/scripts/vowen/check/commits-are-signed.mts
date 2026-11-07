/**
 * @file Code-as-law: the keel SIGNS every commit. GitHub branch rulesets
 *   reject an unsigned push, but that failure surfaces late, at push, and not
 *   at all for a local-only branch — and a spawned tool whose environment can't
 *   reach the signing key commits UNSIGNED silently (observed: a subagent's
 *   `commit.gpgsign` quietly no-op'd, leaving three `%G? = N` commits that
 *   would have been rejected on push). This check fails the gate when any
 *   commit AHEAD of the tracked base carries no signature (`%G? = N`) or a bad
 *   one (`B`), naming the offenders + the one-line re-sign remedy, so the
 *   problem is caught in `check`/CI, not at the remote. Scope = commits
 *   reachable from HEAD but not from the base (the unpushed / in-PR set), never
 *   the whole history — old pre-policy commits stay untouched. Base =
 *   `@{upstream}`, else the origin default branch, else skip. FAIL-OPEN when
 *   the base can't be resolved (shallow/detached CI, no origin) so an offline
 *   checkout never reddens — a missing base means "can't tell", not "unsigned".
 *   Usage: node scripts/vowen/check/commits-are-signed.mts.
 */

import { getScriptLogger } from '../process/script-output.mts'
import os from 'node:os'
import process from 'node:process'

import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export interface UnsignedCommit {
  sha: string
  status: string
  subject: string
}

/**
 * Parse `git log --format=%H %G? %s` output into the commits whose signature
 * status is UNSIGNED (`N`) or BAD (`B`). A signature that merely can't be
 * verified against a trusted key (`U`/`X`/`Y`/`R`/`E`) still COUNTS as signed —
 * the invariant is "a signature is present + structurally valid", not "the key
 * is in this machine's trust store". Pure: the git call is injected by
 * `runCheck` so this is unit-testable offline.
 */
export function findUnsignedCommits(gitLog: string): UnsignedCommit[] {
  const unsigned: UnsignedCommit[] = []
  const lines = gitLog.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const raw = lines[i]!
    const line = raw.trimEnd()
    if (line === '') {
      continue
    }
    // <40-hex sha> <one-char %G?> <subject…>
    const m = /^([0-9a-f]{7,40})\s+(\S)\s?(.*)$/.exec(line)
    if (!m) {
      continue
    }
    const status = m[2]!
    if (status === 'B' || status === 'N') {
      unsigned.push({ sha: m[1]!, status, subject: m[3] ?? '' })
    }
  }
  return unsigned
}

interface Runner {
  (args: readonly string[]): Promise<{ ok: boolean; stdout: string }>
}

function gitRunner(cwd: string): Runner {
  return async args => {
    try {
      const res = await spawn('git', args as string[], {
        cwd,
        stdioString: true,
      })
      return {
        __proto__: null,
        ok: res.code === 0,
        stdout: String(res.stdout ?? ''),
      }
    } catch {
      return { __proto__: null, ok: false, stdout: '' }
    }
  }
}

async function sshSignatureIsValid(git: Runner, sha: string): Promise<boolean> {
  const commit = await git(['cat-file', 'commit', sha])
  if (
    !commit.ok ||
    !/^gpgsig -----BEGIN SSH SIGNATURE-----$/mu.test(commit.stdout)
  ) {
    return false
  }
  const status = await git([
    '-c',
    'gpg.format=ssh',
    '-c',
    `gpg.ssh.allowedSignersFile=${os.devNull}`,
    'show',
    '--no-patch',
    '--format=%G?',
    sha,
  ])
  const signatureStatus = status.stdout.trim()
  return (
    status.ok && signatureStatus !== '' && !['B', 'N'].includes(signatureStatus)
  )
}

/**
 * Resolve the base ref to diff against: the tracked upstream if set, else the
 * origin default branch (`origin/HEAD` → e.g. `origin/main`), else undefined
 * caller fail-opens. Never HEAD's parent — the scope is the whole unpushed
 * set.
 */
async function resolveBase(git: Runner): Promise<string | undefined> {
  const upstream = await git([
    'rev-parse',
    '--abbrev-ref',
    '--symbolic-full-name',
    '@{upstream}',
  ])
  if (upstream.ok && upstream.stdout.trim()) {
    return upstream.stdout.trim()
  }
  const originHead = await git([
    'symbolic-ref',
    '--short',
    'refs/remotes/origin/HEAD',
  ])
  if (originHead.ok && originHead.stdout.trim()) {
    return originHead.stdout.trim()
  }
  for (const candidate of ['origin/main', 'origin/master']) {
    const verified = await git(['rev-parse', '--verify', '--quiet', candidate])
    if (verified.ok && verified.stdout.trim()) {
      return candidate
    }
  }
  return undefined
}

export interface RunCheckOptions {
  git?: Runner | undefined
}

/**
 * Fail the gate if any commit in `base..HEAD` is unsigned/bad-signed. Returns
 * the intended exit code (0 = all signed / base unresolvable / no commits
 * ahead, 1 = one or more unsigned).
 */
export async function runCheck(
  repoRoot: string,
  options?: RunCheckOptions | undefined,
): Promise<number> {
  const opts = { __proto__: null, ...options } as RunCheckOptions
  const git = opts.git ?? gitRunner(repoRoot)
  const base = await resolveBase(git)
  if (!base) {
    // Can't determine the upstream base (shallow/detached CI, no origin) →
    // fail-open: a missing base is "can't tell", never a red.
    return 0
  }
  const log = await git([
    'log',
    '--no-merges',
    '--format=%H %G? %s',
    `${base}..HEAD`,
  ])
  if (!log.ok) {
    return 0
  }
  const candidates = findUnsignedCommits(log.stdout)
  const unsigned: UnsignedCommit[] = []
  for (const commit of candidates) {
    if (commit.status === 'N' && (await sshSignatureIsValid(git, commit.sha))) {
      continue
    }
    unsigned.push(commit)
  }
  if (unsigned.length === 0) {
    return 0
  }
  logger.fail(
    [
      '[commits-are-signed] Unsigned commit(s) ahead of the base; a branch ruleset rejects an unsigned push.',
      `  Base: ${base}`,
      ...unsigned.map(
        u => `    - ${u.sha.slice(0, 9)} [${u.status}] ${u.subject}`,
      ),
      '  Fix: re-sign the range:',
      `    git rebase --force-rebase --gpg-sign ${base}`,
      '  and set `git config commit.gpgsign true` with a signing key.',
    ].join('\n'),
  )
  return 1
}

export async function main(): Promise<void> {
  process.exitCode = await runCheck(REPO_ROOT)
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks every commit ahead of the tracked base carries a valid signature',
  help: 'Usage: node scripts/vowen/check/commits-are-signed.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
