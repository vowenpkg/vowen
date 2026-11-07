/**
 * @file Npm registry identity for publish flows. login.mts repairs a logged-OUT
 *   registry CLI; this module owns the orthogonal failure: logged in as the
 *   WRONG user. Staged entries are visible only to the subject package's
 *   maintainers, so a non-maintainer login makes `pnpm stage list` read as
 *   EMPTY and every verify/approve silently no-ops — the operator debugs "0
 *   staged entries" instead of "wrong account". ensureNpmIdentity reads who is
 *   needed, the packument's maintainers, who is logged in through the selected
 *   stage CLI, and on mismatch prompts for a logout/login rotation on a TTY or
 *   fails LOUD with the exact commands otherwise. The maintainer read is a
 *   three-way discriminant — known / unpublished / unreachable — because only a
 *   404, first publish, may pass silently: a transient registry failure on a
 *   KNOWN-published package would otherwise fail open and re-open the exact
 *   wrong-account trap this gate closes. Registry commands run from
 *   npmScratchCwd() — see its doc for why the temp dir is the only cwd that
 *   dodges both the repo's devEngines veto and lib spawn's untrusted-root PATH
 *   sanitization. Also a CLI: `node
 *   scripts/vowen/registry/npm/auth-identity.mts <package>`.
 */

import process from 'node:process'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import {
  httpJson,
  HttpResponseError,
} from '@fleet/lib-stable/http-request'
import { confirm } from '@fleet/lib-stable/stdio/prompts'

import { NPM_REGISTRY_URL } from '../../constants/npm-registry.mts'
import { runMain } from '../../process/main/run.mts'
import { ensureNpmLogin } from './login.mts'
import { resolveNpmStageCommand } from './stage-command.mts'
import type { NpmPublishContext } from './publish-context.mts'
import { npmScratchCwd } from './shared.mts'
import { logger, runCapture, runInherit } from '../shared.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

/**
 * The registry username for the selected stage CLI, or undefined when logged
 * out or unusable. pnpm keeps auth outside npm's user config, so identity must
 * use the same CLI as stage list and stage approve.
 */
export async function npmWhoami(): Promise<string | undefined> {
  const stageCommand = resolveNpmStageCommand()
  const { code, stdout } = await runCapture(
    stageCommand.command,
    [...stageCommand.argsPrefix, 'whoami'],
    npmScratchCwd(),
    { env: stageCommand.env },
  )
  const name = stdout.trim()
  return code === 0 && name ? name : undefined
}

/**
 * The maintainer read's three honest outcomes. `unpublished` (a 404) is the
 * only silent pass — a first publish has no maintainers to match.
 * `unreachable` (timeout / 5xx / proxy) must fail CLOSED: the package may be
 * published with a maintainer set this login is not in, and passing here
 * would re-open the empty-stage-list trap. `known` gates on membership —
 * including an empty set, which can never match.
 */
export type MaintainerRead =
  | { kind: 'known'; names: string[] }
  | { kind: 'unpublished' }
  | { detail: string; kind: 'unreachable' }

/**
 * Read the subject package's npm maintainers from the packument.
 */
export async function readPackageMaintainers(
  name: string,
): Promise<MaintainerRead> {
  const url = `${NPM_REGISTRY_URL}/${encodeURIComponent(name).replaceAll('%40', '@')}`
  try {
    const json = await httpJson<{
      maintainers?: Array<{ name?: string | undefined }> | undefined
    }>(url, {
      headers: { accept: 'application/json' },
      timeout: 15_000,
    })
    const names = (json.maintainers ?? [])
      .map(m => m.name)
      .filter((n): n is string => typeof n === 'string' && n.length > 0)
    return { kind: 'known', names }
  } catch (e) {
    if (e instanceof HttpResponseError && e.response.status === 404) {
      return { kind: 'unpublished' }
    }
    return {
      detail: errorMessage(e),
      kind: 'unreachable',
    }
  }
}

export interface NpmIdentityReport {
  /**
   * True when the flow may proceed: the login matches a maintainer, or the
   * package has never been published, nothing to match on a first publish.
   */
  ok: boolean
  currentUser: string | undefined
  read: MaintainerRead
}

/**
 * Diagnosis lines for the identity state, in the four-ingredient shape —
 * used by verify/approve failure paths so an empty stage list names WHO was
 * looking, not just "0 entries".
 */
export function describeNpmIdentity(report: NpmIdentityReport, pkg: string) {
  const { currentUser, read } = report
  const maintainerText =
    read.kind === 'known'
      ? read.names.join(', ') || '<none>'
      : read.kind === 'unpublished'
        ? '<unpublished — first publish, nothing to match>'
        : `<unreachable: ${read.detail}>`
  const lines = [
    `npm identity: ${currentUser ?? '<logged out>'}; ${pkg} maintainers: ${maintainerText}.`,
  ]
  if (!report.ok && read.kind === 'unreachable') {
    lines.push(
      `The maintainer read failed, so this identity CANNOT be verified — ` +
        `refusing rather than risking the wrong-account empty-stage-list trap.`,
      `Fix: retry when the registry is reachable, or verify by hand ` +
        `(\`npm view ${pkg} maintainers\`).`,
    )
  } else if (!report.ok) {
    lines.push(
      `Staged entries are visible only to maintainers, so this login reads ` +
        `an EMPTY stage list for ${pkg}.`,
      `Fix: rotate the login — \`npm logout\` then ` +
        `\`npm login --auth-type=web\` as a maintainer (run both from your ` +
        `home dir or /tmp; the repo's devEngines veto in-repo npm).`,
    )
  }
  return lines
}

/**
 * Compute the identity report for a publish subject: logged-in user vs the
 * packument's maintainers. Unpublished passes, first publish; unreachable
 * and non-membership, including an empty maintainer set, do not.
 */
export async function npmIdentityFor(pkg: string): Promise<NpmIdentityReport> {
  const { 0: currentUser, 1: read } = await Promise.all([
    npmWhoami(),
    readPackageMaintainers(pkg),
  ])
  const ok =
    read.kind === 'unpublished' ||
    (read.kind === 'known' &&
      currentUser !== undefined &&
      read.names.includes(currentUser))
  return { currentUser, ok, read }
}

/**
 * Ensure the local npm identity can operate on `pkg`'s staged entries:
 * logged out → run the login flow (login.mts); logged in as a non-maintainer
 * → on a TTY, offer the logout/login rotation and run it on consent;
 * otherwise fail LOUD with the exact repair commands. Returns true when the
 * flow may proceed. Rotation is NEVER automatic without consent: `npm
 * logout` revokes the current token, which a parallel publish flow (a bot
 * account, another repo's staging) may still depend on.
 */
export async function ensureNpmIdentity(
  pkg: string,
  options?: { publishContext?: NpmPublishContext | undefined } | undefined,
): Promise<boolean> {
  let report = await npmIdentityFor(pkg)
  if (report.currentUser === undefined) {
    if (!(await ensureNpmLogin(options))) {
      return false
    }
    report = await npmIdentityFor(pkg)
  }
  if (report.ok) {
    logger.log(describeNpmIdentity(report, pkg)[0]!)
    return true
  }
  for (const line of describeNpmIdentity(report, pkg)) {
    logger.fail(line)
  }
  if (report.read.kind === 'unreachable' || !process.stdin.isTTY) {
    return false
  }
  const rotate = await confirm({
    default: false,
    message: `Log out ${report.currentUser} and log in as a maintainer of ${pkg} now?`,
  })
  if (!rotate) {
    return false
  }
  const previousUser = report.currentUser
  const stageCommand = resolveNpmStageCommand()
  const logout = await runInherit(
    stageCommand.command,
    [...stageCommand.argsPrefix, 'logout'],
    npmScratchCwd(),
    stageCommand.env,
  )
  if (logout !== 0) {
    logger.fail(`Registry CLI logout exited ${logout}.`)
    return false
  }
  if (!(await ensureNpmLogin(options))) {
    return false
  }
  report = await npmIdentityFor(pkg)
  if (!report.ok) {
    for (const line of describeNpmIdentity(report, pkg)) {
      logger.fail(line)
    }
    if (report.currentUser === previousUser) {
      logger.fail(
        `The identity did not rotate: the selected registry CLI still reports ` +
          `${previousUser ?? 'the prior login'} after logout and login. Fix: ` +
          `remove that CLI's stale auth entry, then log in as a package maintainer.`,
      )
    }
    return false
  }
  logger.success(`npm identity ok: ${report.currentUser} maintains ${pkg}.`)
  return true
}

export async function runCli(): Promise<void> {
  const pkg = process.argv[2]
  if (!pkg) {
    logger.fail(
      'Usage: node scripts/vowen/registry/npm/auth-identity.mts <package>',
    )
    process.exitCode = 1
    return
  }
  if (!(await ensureNpmIdentity(pkg))) {
    process.exitCode = 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'verifies the local npm login is a maintainer of the subject package, offering the logout/login rotation on mismatch',
  help: 'Usage: node scripts/vowen/registry/npm/auth-identity.mts <package>',
  json: 'result',
}

if (import.meta.main) {
  runMain(runCli, SCRIPT_META)
}
