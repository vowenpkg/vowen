/**
 * @file Bulk owner sweep — grants an npm account (default `socket-bot`)
 *   maintainer access on every package the operator owns in the named
 *   scopes plus any bare package names, so single-human ownership stops
 *   being the keel's bus factor.
 *   Enumeration comes from the registry itself, never a hand-list: a scope's
 *   package set is read via `npm access list packages <org>` (search skips
 *   0.0.0 placeholders, the org listing does not), and each package's
 *   current maintainers via `npm owner ls`. A package already carrying the
 *   grantee is the success case and is skipped — the sweep re-run is a
 *   no-op, not a re-grant.
 *   Writes go through the web-auth PTY wrapper (`npm/auth/run.mts owner add`)
 *   because `npm owner add` is a 2FA-gated write: the wrapper re-opens the
 *   browser when the 2FA-fresh window lapses. Reads that error are FAIL
 *   CLOSED — an unauthenticated `owner ls` reads as empty, and acting on
 *   that empties-looking answer is the unauthenticated-reads-as-empty trap.
 *   Dry-run by default; `--drive` performs the adds. Fail-soft per package,
 *   2s spacing per the registry rate-limit guidance, summary at the end,
 *   non-zero exit if anything failed.
 *   Usage: node scripts/vowen/registry/npm/settings/owner-sweep.mts
 *   [--scope <org>]… [--pkg <name>]… [--grantee <account>] [--drive]
 */

import { getScriptArgs } from '../../../process/script-output.mts'
import process from 'node:process'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import { sleep } from '@fleet/lib-stable/promises/timers'

import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'
import { logger, runCapture } from '../../shared.mts'
import { npmScratchCwd } from '../shared.mts'
import {
  allowReauthOnce,
  outputNeedsReauth,
  runWebAuthTool,
} from '../web-auth-batch.mts'

import type { ScriptMeta } from '../../../process/main/run.mts'

const PACE_MS = 2000

/**
 * Raised when a read errors — never classify an errored read as "empty".
 */
export class OwnerReadDiedError extends Error {}

/**
 * List every package in an npm org, via the authenticated org listing.
 */
export async function listOrgPackages(org: string): Promise<string[]> {
  const { code, stdout } = await runCapture(
    'npm',
    ['access', 'list', 'packages', org, '--json'],
    npmScratchCwd(),
  )
  if (code !== 0) {
    throw new OwnerReadDiedError(
      `npm access list packages ${org} exited ${code} — ` +
        'an errored listing reads as empty, so the sweep fails closed. ' +
        'Fix: re-run `node scripts/vowen/npm/auth/run.mts login` and retry.',
    )
  }
  const jsonStart = stdout.indexOf('{')
  if (jsonStart === -1) {
    return []
  }
  const parsed = JSON.parse(stdout.slice(jsonStart)) as Record<string, string>
  return Object.keys(parsed).toSorted()
}

/**
 * Current maintainers of a package, from `npm owner ls`.
 */
export async function listOwners(pkg: string): Promise<string[]> {
  const { code, stdout } = await runCapture(
    'npm',
    ['owner', 'ls', pkg],
    npmScratchCwd(),
  )
  if (code !== 0) {
    throw new OwnerReadDiedError(
      `npm owner ls ${pkg} exited ${code} — ` +
        'an errored read reads as no-owners, so the sweep fails closed.',
    )
  }
  // Output shape: one username-then-email pair per line; keep the username.
  return stdout
    .split(/\r?\n/)
    .map(line => line.trim().split(/\s+/)[0] ?? '')
    .filter(Boolean)
}

async function ownerAdd(
  grantee: string,
  pkg: string,
): Promise<{ code: number; stdout: string }> {
  // Through the batch-policy wrapper for the 2FA-gated write (first
  // call may open the auth page, the rest stay headless); scratch cwd
  // dodges the repo's devEngines pnpm veto. A failure carrying the
  // auth-page shape means the 2FA window lapsed mid-batch: re-arm ONE
  // browser open and retry this package — the cooldown opt-in that open
  // performs puts the rest of the batch back on the headless path.
  const first = await runWebAuthTool(
    ['owner', 'add', grantee, pkg],
    npmScratchCwd(),
  )
  if (first.code === 0 || !outputNeedsReauth(first.stdout)) {
    return first
  }
  logger.warn(
    `${pkg}: the 2FA window lapsed — reopening the auth page once and retrying.`,
  )
  allowReauthOnce()
  return await runWebAuthTool(['owner', 'add', grantee, pkg], npmScratchCwd())
}

/**
 * Every package the signed-in account can access — the full personal
 * inventory from npm's access listing keyed by the account name, org grants
 * included. The caller reviews the dry-run list before driving: an
 * org-governed scope may manage access through teams, not per-package
 * owners.
 */
export async function listMyPackages(): Promise<string[]> {
  const who = await runCapture('npm', ['whoami'], npmScratchCwd())
  const user = who.stdout
    .replace(/\r\n/g, '\n')
    .trim()
    .split(/\r?\n/)
    .at(-1)
    ?.trim()
  if (who.code !== 0 || !user) {
    throw new OwnerReadDiedError(
      'npm whoami failed — the sweep cannot enumerate an anonymous inventory. ' +
        'Fix: node scripts/vowen/npm/auth/run.mts login',
    )
  }
  return await listOrgPackages(user)
}

interface SweepArgs {
  drive: boolean
  grantee: string
  mine: boolean
  pkgs: string[]
  scopes: string[]
}

function parseArgs(argv: string[]): SweepArgs {
  const args: SweepArgs = {
    drive: false,
    grantee: 'socket-bot',
    mine: false,
    pkgs: [],
    scopes: [],
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!
    if (a === '--drive') {
      args.drive = true
    } else if (a === '--mine') {
      args.mine = true
    } else if (a === '--grantee') {
      args.grantee = argv[++i] ?? args.grantee
    } else if (a === '--scope') {
      const s = argv[++i]
      if (s) {
        args.scopes.push(s.replace(/^@/, ''))
      }
    } else if (a === '--pkg') {
      const p = argv[++i]
      if (p) {
        args.pkgs.push(p)
      }
    }
  }
  return args
}

interface OwnerSweepTally {
  failed: Array<{ pkg: string; reason: string }>
  granted: string[]
  invited: string[]
  skipped: string[]
}

// Bare `--pkg` names plus every package the account inventory and the named org
// listings report, in that order.
async function buildOwnerWorklist(args: SweepArgs): Promise<string[]> {
  const worklist: string[] = [...args.pkgs]
  if (args.mine) {
    const mine = await listMyPackages()
    logger.info(`--mine: ${mine.length} package(s) from the account inventory`)
    worklist.push(...mine)
  }
  for (const scope of args.scopes) {
    const pkgs = await listOrgPackages(scope)
    logger.info(`@${scope}: ${pkgs.length} package(s) from the org listing`)
    worklist.push(...pkgs)
  }
  return worklist
}

// Verify from the registry's own answer, never the write's echo — with one
// sanctioned intermediate state: npm sends an ownership INVITE the grantee must
// accept, so "invited … successfully" is this sweep's success and the
// maintainer list flips on acceptance.
async function recordOwnerAddResult(
  tally: OwnerSweepTally,
  config: { code: number; grantee: string; pkg: string; stdout: string },
): Promise<void> {
  const cfg = { __proto__: null, ...config } as typeof config
  if (cfg.code !== 0) {
    // A 409 "already has a pending invite" is the re-run success case — the
    // earlier invite is still waiting on the grantee's acceptance.
    if (/already has a pending invite/i.test(cfg.stdout)) {
      tally.invited.push(cfg.pkg)
      logger.success(
        `${cfg.pkg}: ${cfg.grantee} already invited — pending their acceptance`,
      )
      return
    }
    tally.failed.push({ pkg: cfg.pkg, reason: cfg.stdout.slice(-200) })
    logger.fail(`${cfg.pkg}: owner add exited ${cfg.code}`)
    return
  }
  const after = await listOwners(cfg.pkg)
  if (after.includes(cfg.grantee)) {
    tally.granted.push(cfg.pkg)
    logger.success(`${cfg.pkg}: added ${cfg.grantee}`)
    return
  }
  if (/invited to package .* successfully/i.test(cfg.stdout)) {
    tally.invited.push(cfg.pkg)
    logger.success(
      `${cfg.pkg}: ${cfg.grantee} invited — pending their acceptance`,
    )
    return
  }
  tally.failed.push({
    pkg: cfg.pkg,
    reason: 'add exited 0 but neither a grant nor an invite landed',
  })
  logger.fail(`${cfg.pkg}: add reported success but did not land`)
}

// One package walked to the law: an existing maintainer no-ops, a dry-run only
// says what it would do, and a drive adds then re-reads the registry.
async function grantOwnerAccess(
  tally: OwnerSweepTally,
  config: { drive: boolean; grantee: string; pkg: string },
): Promise<void> {
  const cfg = { __proto__: null, ...config } as typeof config
  const owners = await listOwners(cfg.pkg)
  if (owners.includes(cfg.grantee)) {
    tally.skipped.push(cfg.pkg)
    logger.success(`${cfg.pkg}: ${cfg.grantee} already a maintainer`)
    return
  }
  if (!cfg.drive) {
    tally.granted.push(cfg.pkg)
    logger.info(`→ ${cfg.pkg}: would add ${cfg.grantee} (dry-run)`)
    return
  }
  const { code, stdout } = await ownerAdd(cfg.grantee, cfg.pkg)
  await recordOwnerAddResult(tally, {
    code,
    grantee: cfg.grantee,
    pkg: cfg.pkg,
    stdout,
  })
  await sleep(PACE_MS)
}

export async function main(): Promise<void> {
  const args = parseArgs(getScriptArgs())
  if (!args.scopes.length && !args.pkgs.length && !args.mine) {
    logger.fail(
      'owner-sweep: no targets. Where: the argv. ' +
        'Saw: none of --scope, --pkg, --mine. ' +
        'Fix: pass --scope <org>, --pkg <name>, or --mine.',
    )
    process.exitCode = 1
    return
  }

  const worklist = await buildOwnerWorklist(args)

  const tally: OwnerSweepTally = {
    failed: [],
    granted: [],
    invited: [],
    skipped: [],
  }
  const { failed, granted, invited, skipped } = tally

  for (let i = 0, { length } = worklist; i < length; i += 1) {
    const pkg = worklist[i]!
    try {
      await grantOwnerAccess(tally, {
        drive: args.drive,
        grantee: args.grantee,
        pkg,
      })
    } catch (e) {
      if (e instanceof OwnerReadDiedError) {
        throw e
      }
      failed.push({ pkg, reason: errorMessage(e) })
      logger.fail(`${pkg}: ${errorMessage(e)}`)
    }
  }

  const mode = args.drive ? 'granted' : 'would grant'
  logger.info(
    `owner-sweep: ${mode} ${granted.length}, invited ${invited.length}, ` +
      `already-covered ${skipped.length}, failed ${failed.length} of ${worklist.length}`,
  )
  if (failed.length) {
    for (let i = 0, { length } = failed; i < length; i += 1) {
      const f = failed[i]!
      logger.fail(`  ${f.pkg}: ${f.reason}`)
    }
    process.exitCode = 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'grants an npm account maintainer access across whole scopes plus bare packages, registry-verified',
  help: `Usage: node scripts/vowen/registry/npm/settings/owner-sweep.mts [flags]

  --scope <org>       sweep every package in the org (repeatable)
  --pkg <name>        include a bare package (repeatable)
  --mine              sweep the signed-in account's full package inventory
  --grantee <account> account to add (default socket-bot)
  --drive             perform the adds (dry-run by default)`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
