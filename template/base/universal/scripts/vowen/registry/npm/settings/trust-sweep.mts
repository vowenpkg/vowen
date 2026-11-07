/**
 * @file Bulk trusted-publisher sweep with registry reads and browser writes.
 *   The browser driver can grant dist-tag management alongside staged
 *   publishing. The law per @keel-registry package matches the shape the
 *   browser plan derived: github · file publish-npm.yml · repo
 *   example-org/keel-registry · environment publish-npm · permission
 *   createStagedPackage and manageDistTags. npm supports multiple bindings per
 *   package. The sweep creates and verifies the canonical binding before it
 *   revokes a known superseded workflow in the same repository. Dry-run by
 *   default; `--drive` performs create + verify + cleanup. Fail-soft per
 *   package, 2s spacing (the npm-trust docs' rate-limit guidance), summary at
 *   the end, non-zero exit if anything failed. Verification is the registry's
 *   own answer: a post-create `npm trust list` must echo the law. Usage: node
 *   scripts/vowen/registry/npm/settings/trust-sweep.mts [<pkg>…]
 *   [--keel-registry] [--drive]
 */

import { getScriptArgs, scriptStdio } from '../../../process/script-output.mts'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import { sleep } from '@fleet/lib-stable/promises/timers'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'
import { extractNpmAuthUrl } from '../../../npm/auth/run.mts'
import { expectedRepositoryFor } from '../../../check/trusted-publishers-match-source.mts'
import {
  parseTrustedPublisherBindings,
  supersededTrustedPublisherBindings,
  trustedPublisherBindingMatches,
  trustedPublisherIdentityMatches,
} from './trusted-publisher/collection.mts'
import type { TrustedPublisherBinding } from './trusted-publisher/collection.mts'
import {
  CANONICAL_ENVIRONMENT_NAME,
  CANONICAL_WORKFLOW_FILENAME,
  LEGACY_WORKFLOW_FILENAMES,
} from './trusted-publisher/plan.mts'
import { logger, runCapture } from '../../shared.mts'
import { npmScratchCwd } from '../shared.mts'
import {
  applyOne,
  expandKeelRegistryWorklist,
  main as trustedPublisherBrowserMain,
} from './trusted-publisher/browser.mts'
import { runWebAuthTool } from '../web-auth-batch.mts'

import type { ScriptMeta } from '../../../process/main/run.mts'
import type { ScriptResult } from '../../../process/script-result.mts'

// The shared publisher settings for @keel-registry packages.
const LAW = {
  environment: CANONICAL_ENVIRONMENT_NAME,
  file: CANONICAL_WORKFLOW_FILENAME,
  permissions: ['createStagedPackage', 'manageDistTags'],
  repository: 'example-org/keel-registry',
  type: 'github',
} as const

const PACE_MS = 2000

// In-flow window reopens are bounded: each costs the operator one browser
// approval, and past this many something else is wrong.
const MAX_WINDOW_REOPENS = 12

export interface TrustConfig {
  environment?: string | undefined
  file?: string | undefined
  id?: string | undefined
  permissions?: string[] | undefined
  repository?: string | undefined
  type?: string | undefined
}

function lawTarget(repository: string) {
  const { 0: repositoryOwner = '', 1: repositoryName = '' } = repository.split(
    '/',
    2,
  )
  return {
    __proto__: null,
    allowManageDistTags: true,
    allowNpmPublish: false,
    environmentName: LAW.environment,
    repositoryName,
    repositoryOwner,
    workflowFilename: LAW.file,
  }
}

type SweepStatus = 'applied' | 'conforms' | 'failed' | 'planned'

interface SweepResult {
  detail?: string | undefined
  pkg: string
  status: SweepStatus
}

/**
 * Whether an existing config already IS the law — the conforming no-op that
 * makes the sweep idempotent and re-runnable after partial failures.
 */
export function conformsToLaw(
  config: TrustConfig,
  repository: string,
): boolean {
  const perms = [...(config.permissions ?? [])].toSorted()
  const wanted = [...LAW.permissions].toSorted()
  return (
    config.type === LAW.type &&
    config.file === LAW.file &&
    config.repository === repository &&
    config.environment === LAW.environment &&
    perms.length === wanted.length &&
    perms.every((p, i) => p === wanted[i])
  )
}

// The PTY auth wrapper: `npm trust` create/revoke are 2FA-gated, and the
// wrapper opens the browser when the cooldown window lapses. Resolved
// relative to THIS file so the sweep works from any cwd.
const AUTH_WRAPPER = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../npm/auth/run.mts',
)

export async function npmTrust(
  args: string[],
): Promise<{ code: number; stdout: string }> {
  // Through the batch-policy wrapper for the 2FA-gated writes (first
  // call in the process may open the auth page, the rest stay headless —
  // the deliberate re-auth anchor below owns any later reopen); scratch
  // cwd dodges the repo's devEngines pnpm veto.
  return await runWebAuthTool(['trust', ...args], npmScratchCwd())
}

/**
 * Raised when the trust API refuses AUTH — `npm trust` demands a 2FA-fresh
 * session even for reads, and outside the cooldown window every call 401s.
 * Fail CLOSED and stop the sweep: classifying a 401 as "(no config)" is the
 * unauthenticated-reads-as-empty trap (it made a whole audit report
 * "132 planned / no config" against a registry that was fully configured).
 */
export class TrustAuthDiedError extends Error {}

export async function trustListAll(
  pkg: string,
): Promise<TrustedPublisherBinding[]> {
  const { code, stdout } = await runCapture(
    'npm',
    ['trust', 'list', pkg, '--json'],
    npmScratchCwd(),
  )
  // FAIL CLOSED on ANY error envelope. The auth failures keep changing
  // costume — E401 "must be logged in" when the token dies, EOTP "requires a
  // one-time password" when only the 2FA-fresh window lapses — and each new
  // phrasing that slips through reads as "(no config)", producing an audit
  // that says 132 unconfigured against a fully configured registry (happened
  // TWICE, 2026-07-31). Only a clean exit parses; a genuinely unconfigured
  // package is the clean-exit-without-config shape, never an error.
  const jsonStart = stdout.indexOf('{')
  let error: { authUrl?: string | undefined } | undefined
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(stdout.slice(jsonStart)) as {
        error?: { authUrl?: string | undefined } | undefined
      }
      error = parsed.error
    } catch {}
  }
  if (code !== 0 || error) {
    const authUrl = error?.authUrl
    throw new TrustAuthDiedError(
      `npm trust list ${pkg} refused (exit ${code}) — auth or 2FA window is stale.\n` +
        (authUrl ? `  Approve here (expires in minutes): ${authUrl}\n` : '') +
        '  Fix: re-approve auth, then re-run — the sweep is idempotent.',
    )
  }
  return parseTrustedPublisherBindings(stdout)
}

export async function trustList(
  pkg: string,
): Promise<TrustedPublisherBinding[]> {
  return await trustListAll(pkg)
}

/**
 * Request a fresh authenticated registry read through the PTY wrapper. Report
 * recovery only when npm offers web authentication and the read succeeds.
 */
async function reopenAuthWindow(anchorPkg: string): Promise<boolean> {
  logger.log('')
  logger.log(`2FA window lapsed — requesting a fresh read of ${anchorPkg}.`)
  return await new Promise<boolean>(resolve => {
    const child = spawn(
      process.execPath,
      [AUTH_WRAPPER, 'trust', 'list', anchorPkg],
      { cwd: npmScratchCwd(), stdio: scriptStdio(['ignore', 'pipe', 'pipe']) },
    )
    void child.catch(() => undefined)
    let buffer = ''
    let announced = false
    const watch = (chunk: Buffer) => {
      if (announced) {
        return
      }
      buffer += chunk.toString('utf8')
      const url = extractNpmAuthUrl(buffer)
      if (url) {
        announced = true
        logger.log(`APPROVE HERE (expires in minutes): ${url}`)
        logger.log('Tick the cooldown box — the sweep resumes on approval.')
      }
    }
    child.process.stdout?.on('data', watch)
    child.process.stderr?.on('data', watch)
    child.process.on('error', () => resolve(false))
    // A reopen only happened if npm actually OFFERED the web-auth flow — a
    // dead token E401s immediately with no URL, and counting that exit as
    // success spun the reopen budget 12 times against a wall (2026-07-31).
    // No URL means no window: the fix is a LOGIN (the wrapper's pnpm lane +
    // token bridge), not another write.
    child.process.on('exit', code => resolve(announced && code === 0))
  })
}

// Say what the sweep WOULD do, in the registry's own vocabulary, so a dry-run
// row reads the same as the write it stands in for.
function formatSweepPlan(
  current: readonly TrustedPublisherBinding[],
  repository: string,
): string {
  const first = current[0]
  const from = first
    ? `${first.workflowFilename ?? '(none)'} / env ${first.environmentName ?? '(empty)'}`
    : '(no config)'
  const target = lawTarget(repository)
  const add = current.some(binding =>
    trustedPublisherBindingMatches(binding, target),
  )
    ? ''
    : `add ${LAW.file}`
  const remove = supersededTrustedPublisherBindings(
    current,
    target,
    LEGACY_WORKFLOW_FILENAMES,
  ).length
  const changes = [add, remove ? `remove ${remove} superseded` : ''].filter(
    Boolean,
  )
  return `[dry-run] ${from} -> ${changes.join(', ') || 'no change'} @ ${repository} / env ${LAW.environment}`
}

// Write and verify the law before revoking known superseded binding IDs. A
// final read proves that the law remains and cleanup completed.
async function writeTrustLaw(
  pkg: string,
  repository: string,
  current: readonly TrustedPublisherBinding[],
): Promise<SweepResult> {
  const target = lawTarget(repository)
  if (
    !current.some(binding => trustedPublisherBindingMatches(binding, target))
  ) {
    const create = await applyOne(pkg, {
      drive: true,
      environmentOverride: LAW.environment,
      repoOverride: repository,
      workflowOverride: LAW.file,
    })
    if (create.status !== 'applied' && create.status !== 'conforms') {
      return {
        detail: create.detail ?? 'browser configuration failed',
        pkg,
        status: 'failed',
      }
    }
  }
  let echoed = await trustListAll(pkg)
  if (
    !echoed.some(binding => trustedPublisherBindingMatches(binding, target))
  ) {
    return {
      detail: 'registry re-read does not echo the law after create',
      pkg,
      status: 'failed',
    }
  }
  const stale = supersededTrustedPublisherBindings(
    echoed,
    target,
    LEGACY_WORKFLOW_FILENAMES,
  )
  if (stale.length === 0) {
    return { pkg, status: 'applied' }
  }
  for (const binding of stale) {
    if (!binding.id) {
      return {
        detail: 'superseded binding has no exact id',
        pkg,
        status: 'failed',
      }
    }
    const revoke = await npmTrust(['revoke', pkg, `--id=${binding.id}`])
    if (revoke.code !== 0) {
      return { detail: `revoke exited ${revoke.code}`, pkg, status: 'failed' }
    }
  }
  echoed = await trustListAll(pkg)
  if (
    !echoed.some(binding => trustedPublisherBindingMatches(binding, target)) ||
    supersededTrustedPublisherBindings(
      echoed,
      target,
      LEGACY_WORKFLOW_FILENAMES,
    ).length
  ) {
    return {
      detail: 'registry final read did not confirm cleanup',
      pkg,
      status: 'failed',
    }
  }
  return { pkg, status: 'applied' }
}

/**
 * Sweep one package to the law: conforming configs no-op; a stale config is
 * revoked by id, the law created, and the registry re-read must echo it —
 * success is the registry's answer, never the exit code alone.
 */
export async function sweepOne(
  pkg: string,
  config: { drive: boolean; repository?: string | undefined },
): Promise<SweepResult> {
  const cfg = { __proto__: null, ...config } as typeof config
  // The file/env/permission law is keel-constant; only the repository varies
  // by where the package lives. DERIVE it from the package's own packument
  // rather than assuming the monorepo: most `@fleet-registry/*` packages ship
  // from keel-registry, but not all — packageurl-js has its own repo, and
  // assuming otherwise writes a binding whose repository claim never matches,
  // which is the silent-404 shape this tooling exists to repair. An explicit
  // --repo still wins; LAW is the last resort, for a name with no usable
  // GitHub url in its packument because it is not published yet.
  const repository =
    cfg.repository ?? (await expectedRepositoryFor(pkg)) ?? LAW.repository
  try {
    const current = await trustListAll(pkg)
    const target = lawTarget(repository)
    const permissionOnlyMismatch = current.some(
      binding =>
        trustedPublisherIdentityMatches(binding, target) &&
        !trustedPublisherBindingMatches(binding, target),
    )
    if (permissionOnlyMismatch) {
      return {
        detail:
          'existing publisher identity has a permission mismatch; refusing create or revoke in legacy sweep mode',
        pkg,
        status: 'failed',
      }
    }
    const canonical = current.some(binding =>
      trustedPublisherBindingMatches(binding, target),
    )
    const stale = supersededTrustedPublisherBindings(
      current,
      target,
      LEGACY_WORKFLOW_FILENAMES,
    )
    if (canonical && stale.length === 0) {
      return { pkg, status: 'conforms' }
    }
    if (!cfg.drive) {
      return {
        detail: formatSweepPlan(current, repository),
        pkg,
        status: 'planned',
      }
    }
    return await writeTrustLaw(pkg, repository, current)
  } catch (e) {
    if (e instanceof TrustAuthDiedError) {
      // Auth death is a SWEEP-level stop, never a per-package failure — 89
      // cascading "failed" rows from one lapsed window is noise that buries
      // the one actionable fact.
      throw e
    }
    return { detail: errorMessage(e), pkg, status: 'failed' }
  }
}

interface SweepInvocation {
  drive: boolean
  packages: string[]
  repoOverride: string | undefined
  keel-registry: boolean
}

// argv is the operator's whole instruction: which packages, whether to write,
// and which repository claim overrides the derived one.
function readSweepInvocation(argv: string[]): SweepInvocation {
  const repoFlagAt = argv.indexOf('--repo')
  return {
    drive: argv.includes('--drive'),
    packages: argv.filter(
      (a, i) => !a.startsWith('--') && i !== repoFlagAt + 1,
    ),
    repoOverride: repoFlagAt !== -1 ? argv[repoFlagAt + 1] : undefined,
    keel-registry: argv.includes('--keel-registry'),
  }
}

// A lapsed 2FA window is recoverable; a dead token is not. Returns true when the
// walk may retry the package, false when the sweep must stop.
async function recoverSweepAuthWindow(
  error: TrustAuthDiedError,
  config: {
    done: number
    pkg: string
    reopens: number
    repository: string
    total: number
  },
): Promise<boolean> {
  const cfg = { __proto__: null, ...config } as typeof config
  if (cfg.reopens > MAX_WINDOW_REOPENS) {
    logger.fail(error.message)
    logger.log(
      `Stopped at ${cfg.pkg} (${cfg.done}/${cfg.total} done) after ${MAX_WINDOW_REOPENS} ` +
        'window reopens — something beyond window expiry is wrong.',
    )
    return false
  }
  const reopened = await reopenAuthWindow(cfg.pkg)
  if (!reopened) {
    logger.fail(error.message)
    logger.log(
      'No web-auth flow was offered — the token itself is dead, not ' +
        'just the 2FA window. Fix: node scripts/vowen/npm/auth/run.mts ' +
        'login (the pnpm lane bridges the token to npm), then re-run.',
    )
    return false
  }
  return true
}

// One row per package, failures on the fail channel so a sweep's damage reads
// apart from its progress.
function logSweepResult(result: SweepResult): void {
  const line = `${result.pkg}: ${result.status}${result.detail ? ` — ${result.detail}` : ''}`
  if (result.status === 'failed') {
    logger.fail(line)
  } else {
    logger.log(line)
  }
}

async function main(): Promise<void | ScriptResult> {
  const argv = getScriptArgs()
  if (argv[0] === 'permissions') {
    return await trustedPublisherBrowserMain()
  }
  const { drive, packages, repoOverride, keel-registry } =
    readSweepInvocation(argv)
  if (keel-registry) {
    packages.push(...(await expandKeelRegistryWorklist()))
  }
  if (packages.length === 0) {
    logger.fail('no packages: pass names or --keel-registry.')
    process.exitCode = 1
    return
  }
  logger.log(
    `npm trust sweep — ${packages.length} package(s)${drive ? ' [drive]' : ' [dry-run]'}`,
  )
  const counts: Record<SweepStatus, number> = {
    applied: 0,
    conforms: 0,
    failed: 0,
    planned: 0,
  }
  let reopens = 0
  for (let i = 0, { length } = packages; i < length; i += 1) {
    const pkg = packages[i]!
    let result: SweepResult
    try {
      // The npm-trust docs' rate-limit guidance.
      // eslint-disable-next-line no-await-in-loop -- serial by design
      result = await sweepOne(pkg, { drive, repository: repoOverride })
    } catch (e) {
      if (e instanceof TrustAuthDiedError) {
        reopens += 1
        // The reopen must complete before the walk resumes.
        // eslint-disable-next-line no-await-in-loop -- the reopen must complete
        const mayRetry = await recoverSweepAuthWindow(e, {
          done: i,
          pkg,
          reopens,
          repository: repoOverride ?? LAW.repository,
          total: length,
        })
        if (!mayRetry) {
          process.exitCode = 1
          return
        }
        i -= 1
        continue
      }
      throw e
    }
    counts[result.status] += 1
    logSweepResult(result)
    if (i < length - 1) {
      // Pacing between registry writes.
      // eslint-disable-next-line no-await-in-loop -- pacing between registry
      await sleep(PACE_MS)
    }
  }
  logger.log('')
  logger.log(
    `Trust-sweep ${drive ? 'drive' : 'dry-run'} summary: ${counts.applied} applied, ` +
      `${counts.planned} planned, ${counts.conforms} conforming, ${counts.failed} failed.`,
  )
  if (counts.failed > 0) {
    process.exitCode = 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'bulk-sweeps npm trusted-publisher configs into keel law via the npm trust registry lane',
  help: `Usage: node scripts/vowen/registry/npm/settings/trust-sweep.mts [<pkg>…] [flags]

  permissions <pkg>   add only manageDistTags to an existing publisher
  --manage-dist-tags  required for permissions mode (dry-run by default)
  --id <id>           select one exact publisher ID in permissions mode

  --drive            perform revoke + create (dry-run by default)
  --keel-registry  expand the @keel-registry worklist into the package list
  --repo <owner/name>  override the repository the law binds to`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
