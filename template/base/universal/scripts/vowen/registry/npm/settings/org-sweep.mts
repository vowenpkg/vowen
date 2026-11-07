/**
 * @file Reconciles npm ORG membership to the keel's ownership law — the
 *   sibling of `owner-sweep.mts` for the org half the package sweep cannot
 *   reach (org roles govern scoped-package access wholesale; per-package
 *   owner adds cannot touch them, which is why the first keel grant needed
 *   hand transfers). The law, from the keel-registry org's shape:
 *   `feross` holds `owner`, `socket-bot` holds `developer` (the web UI's
 *   "member"). The sweep SETS the missing roles it can and REPORTS the ones
 *   only a human can complete — npm refuses demoting the last owner, so
 *   stepping the acting account down from owner is reported as the
 *   remaining human move whenever it is refused.
 *   Reads come from `npm org ls ORGNAME --json` under the signed-in
 *   account; an errored read FAILS CLOSED (an unauthenticated org listing
 *   reads as empty — the same trap the owner sweep guards).
 *   Writes ride the shared batch-auth wrapper: the first 2FA-gated
 *   `npm org set` may open the auth page, the rest stay headless.
 *   KNOWN LIMIT (2026-08-08): the registry 404s the web-auth done-poll for
 *   `npm org set` performed by the bot account — three straight sessions
 *   died unapprovable, consistent with npm's account-changes 2FA
 *   restriction. When the sweep reports that failure shape, the working
 *   lane is the WEB UI as a signed-in org owner:
 *   npmjs.com/settings/ORGNAME/members — Invite the user (invitations
 *   expire after 7 days and land in the default team), then set roles
 *   after acceptance. Re-run this sweep afterwards as the verifier; its
 *   dry-run reporting all sites already-covered is the receipt.
 *   Dry-run by default; `--drive` performs the role sets.
 *   Usage: node scripts/vowen/registry/npm/settings/org-sweep.mts
 *   --org NAME [--org NAME]… [--drive]
 */

import { getScriptArgs } from '../../../process/script-output.mts'
import process from 'node:process'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import { sleep } from '@fleet/lib-stable/promises/timers'

import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'
import { logger, runCapture } from '../../shared.mts'
import { sendOrgInvite } from './org-web.mts'
import { npmScratchCwd } from '../shared.mts'
import { runWebAuthTool } from '../web-auth-batch.mts'

import type { ScriptMeta } from '../../../process/main/run.mts'

const PACE_MS = 2000

/**
 * The org-role law, stated once: username to required npm org role.
 */
export const ORG_ROLE_LAW: ReadonlyMap<string, string> = new Map([
  ['feross', 'owner'],
  ['socket-bot', 'developer'],
])

/**
 * Raised when a read errors — never classify an errored read as "empty".
 */
export class OrgReadDiedError extends Error {}

/**
 * An org's current membership as username-to-role, from the authenticated
 * org listing.
 */
export async function listOrgRoles(org: string): Promise<Map<string, string>> {
  const { code, stdout } = await runCapture(
    'npm',
    ['org', 'ls', org, '--json'],
    npmScratchCwd(),
  )
  if (code !== 0) {
    throw new OrgReadDiedError(
      `npm org ls ${org} exited ${code} — an errored listing reads as ` +
        'empty, so the sweep fails closed. ' +
        'Fix: node scripts/vowen/npm/auth/run.mts login (as an org owner).',
    )
  }
  const jsonStart = stdout.indexOf('{')
  if (jsonStart === -1) {
    return new Map()
  }
  const parsed = JSON.parse(stdout.slice(jsonStart)) as Record<string, string>
  return new Map(Object.entries(parsed))
}

async function orgSetRole(
  org: string,
  user: string,
  role: string,
): Promise<{ code: number; stdout: string }> {
  return await runWebAuthTool(['org', 'set', org, user, role], npmScratchCwd())
}

interface SweepArgs {
  drive: boolean
  orgs: string[]
}

function parseArgs(argv: string[]): SweepArgs {
  const args: SweepArgs = { drive: false, orgs: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!
    if (a === '--drive') {
      args.drive = true
    } else if (a === '--org') {
      const o = argv[++i]
      if (o) {
        args.orgs.push(o.replace(/^@/, ''))
      }
    }
  }
  return args
}

interface OrgSweepTally {
  covered: string[]
  failed: Array<{ reason: string; site: string }>
  humanMoves: string[]
  set: string[]
}

// The role set plus its verification. npm refuses demoting the LAST owner —
// when the law demotes the acting account and the refusal fires, that is the
// human move, not a failure of this sweep.
async function applyOrgRole(
  tally: OrgSweepTally,
  config: { org: string; user: string; wanted: string },
): Promise<void> {
  const cfg = { __proto__: null, ...config } as typeof config
  const site = `${cfg.org}:${cfg.user}`
  const res = await orgSetRole(cfg.org, cfg.user, cfg.wanted)
  if (res.code !== 0) {
    // Matches npm's two refusal wordings: "last owner" verbatim, or "cannot"
    // followed later on the same line by "owner".
    if (/last owner|cannot.*owner/i.test(res.stdout)) {
      tally.humanMoves.push(site)
      logger.warn(
        `${site}: npm refused the role change — an owner other than the ` +
          'acting account must perform it.',
      )
    } else {
      tally.failed.push({ site, reason: res.stdout.slice(-200) })
      logger.fail(`${site}: org set exited ${res.code}`)
    }
    return
  }
  const after = await listOrgRoles(cfg.org)
  if (after.get(cfg.user) === cfg.wanted) {
    tally.set.push(site)
    logger.success(`${site}: set ${cfg.wanted}`)
    return
  }
  tally.failed.push({
    site,
    reason: 'org set exited 0 but the listing does not show the role',
  })
  logger.fail(`${site}: set reported success but did not land`)
}

// One (org, user) pair walked to the law. A non-member cannot be role-set —
// they must be INVITED first, and no npm/pnpm command sends an org invitation,
// so that rides the web-context lane; the role set happens on a re-run after
// they accept.
async function reconcileOrgRole(
  tally: OrgSweepTally,
  config: {
    current: string | undefined
    drive: boolean
    org: string
    user: string
    wanted: string
  },
): Promise<void> {
  const cfg = { __proto__: null, ...config } as typeof config
  const site = `${cfg.org}:${cfg.user}`
  if (cfg.current === cfg.wanted) {
    tally.covered.push(site)
    logger.success(`${site}: already ${cfg.wanted}`)
    return
  }
  if (!cfg.drive) {
    tally.set.push(site)
    logger.info(
      `→ ${site}: would set ${cfg.wanted}${cfg.current ? ` (now ${cfg.current})` : ' (not a member)'}`,
    )
    return
  }
  if (!cfg.current) {
    try {
      const outcome = await sendOrgInvite(cfg.org, cfg.user)
      tally.set.push(`${site} (${outcome})`)
    } catch (e) {
      tally.humanMoves.push(site)
      logger.warn(`${site}: ${errorMessage(e)}`)
    }
    await sleep(PACE_MS)
    return
  }
  await applyOrgRole(tally, {
    org: cfg.org,
    user: cfg.user,
    wanted: cfg.wanted,
  })
  await sleep(PACE_MS)
}

export async function main(): Promise<void> {
  const args = parseArgs(getScriptArgs())
  if (!args.orgs.length) {
    logger.fail(
      'org-sweep: no targets. Where: the argv. Saw: no --org. ' +
        'Fix: pass --org NAME (repeatable).',
    )
    process.exitCode = 1
    return
  }

  const tally: OrgSweepTally = {
    covered: [],
    failed: [],
    humanMoves: [],
    set: [],
  }
  const { covered, failed, humanMoves, set } = tally

  for (let i = 0, { length } = args.orgs; i < length; i += 1) {
    const org = args.orgs[i]!
    let roles: Map<string, string>
    try {
      roles = await listOrgRoles(org)
    } catch (e) {
      failed.push({ site: org, reason: errorMessage(e) })
      logger.fail(`${org}: ${errorMessage(e)}`)
      continue
    }
    for (const [user, wanted] of ORG_ROLE_LAW) {
      await reconcileOrgRole(tally, {
        current: roles.get(user),
        drive: args.drive,
        org,
        user,
        wanted,
      })
    }
  }

  const mode = args.drive ? 'set' : 'would set'
  logger.info(
    `org-sweep: ${mode} ${set.length}, already-covered ${covered.length}, ` +
      `human-only ${humanMoves.length}, failed ${failed.length}`,
  )
  for (let i = 0, { length } = humanMoves; i < length; i += 1) {
    logger.warn(`  human move: ${humanMoves[i]}`)
  }
  if (failed.length) {
    for (let i = 0, { length } = failed; i < length; i += 1) {
      const f = failed[i]!
      logger.fail(`  ${f.site}: ${f.reason}`)
    }
    process.exitCode = 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'reconciles npm org membership to the keel law — feross owner, socket-bot developer — via the batch-auth helper',
  help: `Usage: node scripts/vowen/registry/npm/settings/org-sweep.mts [flags]

  --org NAME   reconcile this org (repeatable)
  --drive      perform the role sets (dry-run by default)`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
