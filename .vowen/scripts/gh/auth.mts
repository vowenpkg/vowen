#!/usr/bin/env node
/*
 * @file Operator entry for gh auth, the gh twin of `npm:auth`
 *   (`pnpm gh <auth-subcommand>`): one router so nobody types the
 *   hostname / protocol / scope flags by hand and nobody pastes a token.
 *
 *   - `status` — read `gh auth status` and verify the native login with the
 *     vowen's read-only organization scope. Exit 0 clean, 1 not.
 *   - `login` (and bare) — the canonical browser flow. It refreshes an
 *     already-clean login and repairs an incomplete login through that flow.
 *     After the flow, the state is RE-READ — the verdict is `gh auth status`,
 *     never gh's exit code. The device code gh prints is carried into the
 *     sanctioned vowen
 *     browser and entered here, with no second command to remember; the
 *     OAuth authorize click is carried too, once GitHub enables the button,
 *     rendering the permissions screen in the sanctioned vowen browser first
 *     so the operator sees the grant before it lands.
 *   - anything else (`logout`, `token`, `setup-git`, ...) — passed
 *     through verbatim to `gh auth <subcommand>`, the same any-subcommand
 *     router shape `npm:auth` gives npm.
 *
 *   EVERY success line here names the scopes read back off the token, never
 *   the scopes that were asked for. Reporting the request is how a login
 *   announced "carrying read:packages, workflow" over a token that carried
 *   neither, and cost three round trips to catch.
 *
 *   Token hygiene (docs/vowen/agents.md/gh-token-hygiene.md): `gh` keeps its
 *   native token storage. This status command checks the credential through
 *   `gh` without exporting or copying the token. Scopes beyond the standing
 *   login are BORROWED per named need — `gh-scope-lease.mts` gives the publish
 *   pipeline the `workflow` scope for one run and takes it back.
 *
 *   Usage: `pnpm gh <auth-subcommand> [flags]`
 */

import { getScriptArgs, scriptStdio } from '../process/script-output.mts'
import {
  ghTokenSourceKind,
  verifyGhCliCredential,
} from '../auth/gh/storage.mts'
import { captureFromGh } from '../auth/capture/gh-keyring.mts'
import { fnoxCredentialImportReadiness } from '../auth/gh/fnox.mts'
import type { GhStorageDiagnostic } from '../auth/gh/storage.mts'
import { recoverGhKeychain } from '../auth/gh/unlock.mts'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { deviceFlowOrg, isGithubLogin } from '../registry/gh-device-code.mts'

import { getScriptLogger } from '../process/script-output.mts'

import { spawn } from '../process/child-process.mts'

import {
  ghAuthProblems,
  missingScopes,
  readGhAuthState,
} from '../registry/gh-auth.mts'
import {
  GH_LOGIN_SCOPES,
  renderGhLoginCommand,
  spawnGhLogin,
} from '../registry/gh-device-flow.mts'
import { GH_DEFAULT_HOST } from '../registry/gh-hosts-file.mts'
import { reapAbandonedAuthFlows } from '../agent-orphan-sweep.mts'
import {
  parseScopeList,
  runScopeAdd,
  runScopeDrop,
} from '../registry/gh-scope-cli.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * The scope list as the TOKEN reports it, for a success line. Falls back to a
 * plain phrase rather than an empty gap, because "carrying " followed by
 * nothing reads as a rendering bug rather than as a scopeless token.
 */
export function renderHeldScopes(scopes: readonly string[]): string {
  return scopes.length ? scopes.join(', ') : 'no scopes'
}

async function reportStatus(): Promise<number> {
  const state = readGhAuthState()
  const problems = ghAuthProblems(state, GH_LOGIN_SCOPES)
  const source = ghTokenSourceKind(state)
  let credentialDiagnostic: GhStorageDiagnostic | undefined
  const protectedCopyReady =
    problems.length === 0 &&
    (await verifyGhCliCredential(state.account, {
      onDiagnostic(diagnostic) {
        credentialDiagnostic = diagnostic
      },
    }))
  if (!problems.length && protectedCopyReady) {
    logger.success(
      `gh:auth: authenticated${state.account ? ` as ${state.account}` : ''} — ` +
        `native (${source}) token carrying ${renderHeldScopes(state.scopes)}.`,
    )
    return 0
  }
  const verificationFailure = credentialDiagnostic
    ? `GitHub credential verification failed at ${credentialDiagnostic.stage} (${credentialDiagnostic.reason}${credentialDiagnostic.nativeStatus === undefined ? '' : `, exit ${credentialDiagnostic.nativeStatus ?? 'unknown'}`}${credentialDiagnostic.spawnErrorCode === undefined ? '' : `, ${credentialDiagnostic.spawnErrorCode}`}).`
    : 'GitHub credential verification could not run.'
  logger.fail(
    `gh:auth: ${problems.join('; ') || verificationFailure} (${source}). ` +
      'Run `pnpm gh login` to fix.',
  )
  process.exitCode = 1
  return 1
}

/**
 * Whether the native login carries every scope the vowen contract names.
 * Fnox copy validation runs separately because it reads the configured
 * provider and verifies the stored token.
 *
 * Read off the three FACTS rather than off an empty problem list. The
 * problem-list reading short-circuited a login whose token was missing both
 * scopes — a `login` that changed nothing and reported success — because the
 * list was assembled from the wrong account's status block. The facts version
 * cannot drift from what the token actually carries, and a scope short here is
 * always a login worth running.
 */
export function loginIsSatisfied(state: {
  authenticated: boolean
  scopes: readonly string[]
}): boolean {
  return state.authenticated && !missingScopes(state, GH_LOGIN_SCOPES).length
}

function accountMatches(
  state: { account: string | undefined },
  expectedLogin: string | undefined,
): boolean {
  return (
    !expectedLogin ||
    state.account?.toLowerCase() === expectedLogin.toLowerCase()
  )
}

async function runGhKeychainRecovery(
  expectedLogin: string | undefined,
): Promise<number> {
  const recovery = await recoverGhKeychain(expectedLogin)
  if (!recovery.ok) {
    const unlockDetails =
      recovery.stage === 'unlock'
        ? [
            recovery.processStatus === undefined
              ? undefined
              : `process status ${recovery.processStatus ?? 'unknown'}`,
            recovery.spawnErrorCode === undefined
              ? undefined
              : `spawn error ${recovery.spawnErrorCode}`,
            recovery.diagnostic === undefined
              ? undefined
              : `diagnostic ${recovery.diagnostic}`,
          ].filter((detail): detail is string => detail !== undefined)
        : []
    logger.fail(
      `gh:auth: Keychain recovery stopped at ${recovery.stage}: ${recovery.reason}${unlockDetails.length ? ` (${unlockDetails.join('; ')})` : ''}. No browser login started.`,
    )
    process.exitCode = 1
    return 1
  }
  logger.success('gh:auth: native Keychain and vowen credential verified.')
  return 0
}

function formatCaptureFailureMessage(captured: {
  readonly reason?: string | undefined
  readonly stage?: string | undefined
}): string {
  const fnoxMissingAtStorage =
    (captured.stage === undefined || captured.stage === 'storage') &&
    !fnoxCredentialImportReadiness().ready
  if (fnoxMissingAtStorage) {
    return `gh:auth: the native GitHub login is ready, but fnox is unavailable to store a non-expiring token (${captured.stage ?? 'storage'}: ${captured.reason ?? 'fnox-unavailable'}). Install the pinned security tools and retry.`
  }
  return `gh:auth: the native GitHub login is ready, but Fnox could not verify its keychain value (${captured.stage ?? 'storage'}: ${captured.reason ?? 'verification failed'}). Run \`pnpm gh login\` after repairing the Fnox provider.`
}

async function ensureAuthenticatedBrowserLogin(config: {
  readonly expectedLogin: string | undefined
  readonly repository: string | undefined
  readonly state: ReturnType<typeof readGhAuthState>
}): Promise<boolean> {
  const before = [...ghAuthProblems(config.state, GH_LOGIN_SCOPES)]
  if (!accountMatches(config.state, config.expectedLogin)) {
    before.push(
      `authenticated account ${config.state.account ?? 'unknown'} does not match ${config.expectedLogin}`,
    )
  }
  if (before.length) {
    logger.info(`gh:auth: ${before.join('; ')}.`)
  }
  logger.info(
    'gh:auth: starting the browser flow — gh prints a one-time code and ' +
      'the approval happens in your browser.',
  )
  // The exit code is deliberately ignored: the `gh auth status` re-read
  // below is the verdict, and a missing gh binary reads as unauthenticated
  // there too.
  await spawnGhLogin({
    expectedLogin: config.expectedLogin,
    repository: config.repository,
  })
  const settled = readGhAuthState()
  const after = [...ghAuthProblems(settled, GH_LOGIN_SCOPES)]
  if (!accountMatches(settled, config.expectedLogin)) {
    after.push(
      `authenticated account ${settled.account ?? 'unknown'} does not match ${config.expectedLogin}`,
    )
  }
  if (after.length) {
    logger.fail(
      [
        'gh:auth: still not authenticated the way the vowen needs.',
        '  Where: `gh auth status`, re-read after the browser flow.',
        `  Saw vs. wanted: the token carries ${renderHeldScopes(settled.scopes)} (${after.join('; ')}); ` +
          `wanted an authenticated login carrying ${GH_LOGIN_SCOPES.join(', ')}.`,
        `  Fix: re-run \`pnpm gh login\` and finish the browser approval (the flow wraps: ${renderGhLoginCommand()}).`,
      ].join('\n'),
    )
    return false
  }
  return true
}

async function runLogin(config: {
  repository?: string | undefined
  expectedLogin?: string | undefined
  unlockKeychain?: boolean | undefined
}): Promise<number> {
  const cfg = { __proto__: null, ...config } as typeof config
  if (cfg.unlockKeychain) {
    return await runGhKeychainRecovery(cfg.expectedLogin)
  }
  const reaped = await reapAbandonedAuthFlows()
  if (reaped.reaped > 0) {
    logger.warn(
      `gh:auth: reaped ${reaped.reaped} abandoned auth flow process(es).`,
    )
  }
  const state = readGhAuthState()
  const reuseLogin =
    loginIsSatisfied(state) && accountMatches(state, cfg.expectedLogin)
  if (reuseLogin) {
    logger.info(
      'gh:auth: the existing GitHub login has the required scopes; reusing it without a browser flow.',
    )
  } else if (
    !(await ensureAuthenticatedBrowserLogin({
      expectedLogin: cfg.expectedLogin,
      repository: cfg.repository,
      state,
    }))
  ) {
    process.exitCode = 1
    return 1
  }
  const captured = await captureFromGh()
  if (!captured.stored) {
    logger.fail(formatCaptureFailureMessage(captured))
    process.exitCode = 1
    return 1
  }
  return await reportStatus()
}

export function parseGhLoginArgs(argv: string[]): {
  expectedLogin?: string | undefined
  repository?: string | undefined
  unlockKeychain?: boolean | undefined
} {
  const { values } = parseArgs({
    args: argv[0] === 'login' ? argv.slice(1) : argv,
    options: {
      repo: { type: 'string' },
      user: { type: 'string' },
      'unlock-keychain': { type: 'boolean' },
    },
    strict: true,
  })
  if (values.repo !== undefined) {
    deviceFlowOrg({ repository: values.repo })
  }
  if (values.user !== undefined && !isGithubLogin(values.user)) {
    throw new Error(
      'GitHub identity is invalid. Where: --user. Saw an invalid login; wanted your GitHub username. Fix: pass --user with your GitHub login.',
    )
  }
  return {
    expectedLogin: values.user,
    repository: values.repo,
    ...(values['unlock-keychain'] ? { unlockKeychain: true } : {}),
  }
}

export async function main(argv = getScriptArgs()): Promise<number> {
  // Raw argv routing rather than parseArgs: every unrecognized subcommand is
  // forwarded to `gh auth` verbatim, flags and all, so this router never has
  // to know gh's option surface.
  const subcommand = argv[0]?.startsWith('-') ? 'login' : (argv[0] ?? 'login')
  if (subcommand === 'status') {
    return await reportStatus()
  }
  if (subcommand === 'login') {
    return await runLogin(parseGhLoginArgs(argv))
  }
  const rest = argv.filter(a => a !== subcommand)
  if (subcommand === 'scope:add') {
    return await runScopeAdd(parseScopeList(rest))
  }
  if (subcommand === 'scope:drop') {
    return await runScopeDrop(parseScopeList(rest))
  }
  // `gh auth refresh` and `logout` REFUSE without a hostname when stdin is not
  // a TTY, and an agent shell never is: they print
  // "--hostname required when not running interactively" and exit 1. Supplying
  // the default here is what makes the wrapper usable non-interactively, which
  // is the whole reason callers reach for it. A caller that names its own host
  // keeps it.
  const needsHost =
    (subcommand === 'logout' || subcommand === 'refresh') &&
    !rest.some(
      a => a === '-h' || a === '--hostname' || a.startsWith('--hostname='),
    )
  const forwarded = needsHost
    ? [...rest, '--hostname', GH_DEFAULT_HOST]
    : [...rest]
  try {
    await spawn('gh', ['auth', subcommand, ...forwarded], {
      stdio: scriptStdio('inherit'),
    })
  } catch {
    process.exitCode = 1
    return 1
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'routes gh auth: vowen-contract status report, canonical browser login, per-need scope grants, any other subcommand passed through',
  help: `Usage: pnpm gh <auth-subcommand> [flags]
  status         report the auth state against the vowen contract without changes
  login          run the canonical browser login (the default; Fnox credential, ssh, workflow scope)
    --repo <owner/repo> select the target repository organization
    --user <login> select and verify your GitHub account
    --unlock-keychain recover the saved login with one macOS password dialog; no browser login
  scope:add <s…> grant named scopes not carried by the standing login, in ONE approval (no-op if already granted)
  scope:drop <s…> drop named scopes (no-op for any not granted)
  <other>        forwarded verbatim to \`gh auth <other>\` (logout, token, ...)`,
  json: 'result',
  intents: [
    'check github token status',
    'check gh auth status',
    'github auth login',
    'login to github cli',
    'manage github token scopes',
  ],
  replaces: ['gh auth status', 'gh auth login'],
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
