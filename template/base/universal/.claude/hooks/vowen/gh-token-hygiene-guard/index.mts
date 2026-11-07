#!/usr/bin/env node
// Claude Code PreToolUse hook — gh-token-hygiene-guard.
//
// Four invariants on `gh` invocations, motivated by the May 2026 Nx
// Console supply-chain compromise (malicious npm package exfiltrated
// ~/.config/gh/hosts.yml and used the token against the GitHub API in
// <74 seconds):
//
//   1. EXPLICIT TOKEN. Background requests use GH_TOKEN or GITHUB_TOKEN
//      from the environment. The guard verifies GitHub API access and fails
//      closed when it cannot read that evidence.
//
//   2. 8-HOUR IDLE TIMEOUT. The hook stamps ~/.claude/gh-token-issued-at on
//      `gh auth login` / `gh auth refresh` AND on every allowed `gh` command
//      each use is activity, then blocks non-auth `gh` only once the token
//      has sat IDLE — no gh command — for >8h. Active use (pushing, API
//      calls) keeps resetting the clock, so a busy session never trips it;
//      only genuine inactivity counts toward the timeout. Self-recovery:
//      `gh auth refresh -h github.com` is always allowed (re-stamps).
//
//   3. WORKFLOW SCOPE ON-DEMAND, PHRASE-GATED. The `workflow` scope grants
//      dispatch power over every workflow including publish / release, so
//      elevating (`gh auth refresh -s workflow`) and dispatching
//      (`gh workflow run …`) each require the USER'S typed chat phrase:
//      `Allow workflow-scope bypass` for the elevation, and for a dispatch
//      either that phrase or the release-workflow-guard's per-workflow form
//      (`Allow workflow-dispatch bypass: <workflow>`) — one phrase opens
//      both gates. Revoking the scope needs no phrase. Per-workflow
//      single-use accounting lives in release-workflow-guard.
//
//   4. KEYCHAIN-CLI READ DETECTION. Routing through the existing
//      `no-blind-keychain-read-guard` handles `security
//      find-generic-password` etc. — not duplicated here.
//
// Exit codes:
//   - 0: pass, not a gh command, or all checks satisfied
//   - 2: block (one of the invariants violated; stderr explains)
//
// Fail-open on hook bugs: runGuard swallows any throw and leaves exit 0
// so a bad deploy can't brick every gh command.
//
// Reads a PreToolUse JSON payload from stdin:
//   { "tool_name": "Bash", "tool_input": { "command": "..." },
//     "transcript_path": "..." }

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveGhTokenStampPath } from '../../../../scripts/vowen/paths.mts'

import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { GH_VALUE_FLAGS, positionalArgs } from '../_shared/positional-args.mts'
import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import type { GuardBlock, GuardResult } from '../_shared/guard.mts'
import { parseCommands } from '../_shared/shell-command.mts'
import { spawnTimeoutMs } from '../_shared/spawn-timeout.mts'
import { bypassPhrasePresent } from '../_shared/transcript.mts'
import { verdictLine } from '../_shared/verdict.mts'
import { parseGhCommands } from '../_shared/gh-command.mts'
import { buildGhSockeyeInvocation } from '../../../../scripts/vowen/auth/gh/sockeye.mts'

// Pre-flight trigger for the dispatcher: load this guard only when the raw
// command can contain a direct or package-script GitHub CLI invocation.
export const triggers: readonly string[] = ['gh']

const BYPASS_PHRASE = 'Allow workflow-scope bypass'
/**
 * The idle-clock stamp, resolved PER CALL rather than at module load. A module
 * constant freezes whatever HOME the process started with, which forces every
 * test to spawn a fresh child just to point at a different fixture home.
 * Resolving here lets a suite drive many homes in one process.
 */
export function tokenIssuedAtFile(): string {
  return resolveGhTokenStampPath(os.homedir())
}
const TOKEN_TTL_MS = 8 * 60 * 60 * 1000 // 8 hours IDLE, reset on each gh use

interface GhAuthStatus {
  // 'absent' means the probe confirmed `gh` is not on PATH at all (ENOENT) —
  // the only spawn outcome this guard treats as "nothing to protect".
  // Any other unreadable probe (killed, timed out, other spawn error) is a
  // thrown Error instead, so the caller fails closed rather than reading it
  // as 'absent'.
  storage: 'environment' | 'sockeye' | 'unauthenticated'
  scopes: readonly string[] | undefined
}

export const check = bashGuard((command, payload): GuardResult => {
  // Cheap pre-filter: only inspect commands that mention `gh`.
  const invocations = parseGhCommands(command)
  if (invocations.length === 0) {
    return undefined
  }
  if (isStoredAuthReadCommand(command)) {
    return fail(
      'background gh auth status or token reads stored credentials.',
      [
        'where: GitHub CLI authentication.',
        'Saw a command that can enumerate or print credentials; wanted an explicit-token API command.',
        'fix: use an attended `gh auth login`, `gh auth logout`, or `gh auth refresh` command.',
      ],
    )
  }
  // Background hook probes must never fall back to gh's stored credentials:
  // on macOS, even `gh auth status` can read Keychain and open an interactive
  // prompt. Attended auth maintenance remains available for explicit recovery.
  if (
    invocations.some(invocation => invocation.source === 'sockeye') &&
    invocations.some(invocation => invocation.source === 'environment')
  ) {
    return fail('do not mix protected and raw GitHub CLI invocations.', [
      'where: GitHub CLI credential routing.',
      'Saw one command mixing Sockeye-backed and environment-token calls; wanted one credential route per command.',
      'fix: run `pnpm gh …` commands separately from raw `gh` commands.',
    ])
  }
  const usesSockeye = invocations.every(
    invocation => invocation.source === 'sockeye',
  )
  if (
    !usesSockeye &&
    !hasExplicitGitHubToken() &&
    !isAttendedAuthCommand(command)
  ) {
    return fail('background gh command has no explicit environment token.', [
      'where: GitHub CLI authentication.',
      'Saw no GH_TOKEN or GITHUB_TOKEN; wanted an explicit token for this background command.',
      'fix: refresh the login with `pnpm gh login`; run the command through the protected GitHub runner: `pnpm gh …`.',
    ])
  }
  if (isAttendedAuthCommand(command)) {
    stampAuthRefresh(command)
    return enforceWorkflowScope(command, payload.transcript_path, [])
  }
  if (isAuthMaintenanceCommand(command)) {
    return fail(
      'gh auth maintenance must run as a standalone attended command.',
      [
        'where: GitHub CLI authentication.',
        'Saw auth maintenance combined with another command; wanted one attended auth command.',
        'fix: run auth recovery separately, then run the GitHub command again.',
      ],
    )
  }
  // `pnpm gh` is the authenticated route: its wrapper obtains the native
  // credential through Sockeye for the requested command. Probing GitHub here
  // would make a second credential call before every command. Only a workflow
  // dispatch needs separate scope evidence before it is allowed.
  const needsWorkflowScope =
    isWorkflowDispatchCommand(command) || isWorkflowApiDispatch(command)
  let scopes: readonly string[] | undefined
  if (!usesSockeye || needsWorkflowScope) {
    // Scope evidence comes from a GitHub API response authenticated with the
    // explicit environment token or the protected Sockeye runner. Never
    // enumerate gh's stored accounts.
    let status: GhAuthStatus
    try {
      status = readGhAuthStatus(usesSockeye)
    } catch (e) {
      // A required scope probe that times out or returns unreadable output is
      // not evidence that the workflow capability is present.
      return fail(
        usesSockeye
          ? 'could not verify GitHub API scope evidence.'
          : 'could not verify explicit-token GitHub API evidence.',
        [
          `Probe error: ${errorMessage(e)}`,
          'fix: retry the command; if it persists, run `pnpm gh login` and complete browser approval.',
        ],
      )
    }
    if (status.storage === 'unauthenticated') {
      return fail('gh has no authenticated github.com account.', [
        'fix: run `pnpm gh login`, complete browser approval, then retry.',
      ])
    }
    scopes = status.scopes
  }
  // Check token freshness before allowing a background GitHub command.
  // The attended refresh command remains available for recovery.
  // isTokenFresh() self-heals stale stamps via a `gh api user` probe,
  // so reaching here means the token genuinely failed the live probe
  // or hit the network timeout.
  if (!isAuthMaintenanceCommand(command) && !isTokenFresh(usesSockeye)) {
    return fail(
      'gh token idle >8h and the `gh api user` self-heal probe failed - treat as expired.',
      ['fix: `gh auth refresh -h github.com`.'],
    )
  }
  stampAuthRefresh(command)
  return enforceWorkflowScope(command, payload.transcript_path, scopes)
})

function hasExplicitGitHubToken(): boolean {
  return Boolean(getEnvValue('GH_TOKEN') || getEnvValue('GITHUB_TOKEN'))
}

function isAttendedAuthCommand(command: string): boolean {
  const invocations = parseGhCommands(command)
  if (parseCommands(command).length !== 1 || invocations.length !== 1) {
    return false
  }
  const invocation = invocations[0]!
  const verbs = positionalArgs(invocation.args, GH_VALUE_FLAGS)
  if (invocation.source === 'sockeye') {
    return [
      'login',
      'logout',
      'status',
      'refresh',
      'scope:add',
      'scope:drop',
    ].includes(verbs[0] ?? '')
  }
  return (
    verbs[0] === 'auth' &&
    (verbs[1] === 'login' || verbs[1] === 'logout' || verbs[1] === 'refresh')
  )
}

function isStoredAuthReadCommand(command: string): boolean {
  return parseGhCommands(command).some(invocation => {
    const verbs = positionalArgs(invocation.args, GH_VALUE_FLAGS)
    return (
      verbs[0] === 'auth' && (verbs[1] === 'status' || verbs[1] === 'token')
    )
  })
}

/**
 * Stamp the token-issued-at file on ANY auth-refresh / login flow. The actual
 * refresh runs after this hook; stamping pre-emptively is fine because a
 * failed refresh leaves the old token in place (and the next successful
 * refresh re-stamps). Parser-confirmed `gh auth login|refresh` so a quoted
 * mention doesn't spuriously re-stamp.
 */
function stampAuthRefresh(command: string): void {
  const invocation = parseGhCommands(command)[0]
  const verbs = positionalArgs(invocation?.args ?? [], GH_VALUE_FLAGS)
  if (
    (invocation?.source === 'sockeye' &&
      (verbs[0] === 'login' || verbs[0] === 'refresh')) ||
    (invocation?.source === 'environment' &&
      verbs[0] === 'auth' &&
      (verbs[1] === 'login' || verbs[1] === 'refresh'))
  ) {
    recordTokenIssuedAt()
  }
}

/**
 * Invariant 2: workflow scope on-demand, authorized by the user's typed chat
 * phrase. The phrase is the human factor — the release-workflow-guard
 * additionally enforces per-workflow single-use accounting on dispatches.
 */
function enforceWorkflowScope(
  command: string,
  transcriptPath: string | undefined,
  scopes: readonly string[] | undefined,
): GuardResult {
  if (isWorkflowScopeRefresh(command)) {
    // Revoke is always allowed, no bypass needed — it's the de-elevation
    // this guard pushes you toward.
    if (isWorkflowScopeRevoke(command)) {
      return undefined
    }
    if (!bypassPhrasePresent(transcriptPath, BYPASS_PHRASE)) {
      return fail('adding workflow scope requires bypass.', [
        `fix: type \`${BYPASS_PHRASE}\` in chat (a standalone message), then re-run: ${command}`,
      ])
    }
    return undefined
  }
  if (!isWorkflowDispatchCommand(command) && !isWorkflowApiDispatch(command)) {
    return undefined
  }
  if (!scopes?.includes('workflow')) {
    return fail(
      'workflow dispatch requires the workflow scope - elevate first.',
      [
        `fix: type \`${BYPASS_PHRASE}\` in chat (a standalone message), run \`gh auth refresh -h github.com -s workflow\` (device flow), re-run the dispatch, then de-elevate with \`gh auth refresh -h github.com -r workflow\`.`,
      ],
    )
  }
  // The user's typed phrase authorizes the dispatch — either this guard's
  // own phrase or the release guard's per-workflow phrase
  // (`Allow workflow-dispatch bypass: <workflow>`), so ONE phrase opens
  // both gates.
  if (!bypassPhrasePresent(transcriptPath, dispatchBypassPhrases(command))) {
    return fail('workflow dispatch requires bypass.', [
      `fix: type one of these in chat (a standalone message), then re-run: ${dispatchBypassPhrases(command).join(' | ')}`,
    ])
  }
  return undefined
}

// Flags on `gh workflow run` that take a value, so the value is never
// mistaken for the workflow target, mirrors release-workflow-guard.
const GH_WORKFLOW_VALUE_FLAGS = new Set([
  '--field',
  '--json',
  '--raw-field',
  '--ref',
  '--repo',
  '-F',
  '-f',
  '-R',
  '-r',
])

// The phrases that authorize a workflow dispatch from chat: this guard's
// own phrase plus the release guard's per-workflow forms for the command's
// actual target (with and without the .yml extension), so the user types
// ONE phrase to open both gates.
export function dispatchBypassPhrases(command: string): string[] {
  const phrases = [BYPASS_PHRASE]
  const target = workflowDispatchTarget(command)
  if (target) {
    phrases.push(
      `Allow workflow-dispatch bypass: ${target}`,
      `Allow workflow-dispatch bypass: ${target.replace(/\.ya?ml$/i, '')}`,
    )
  }
  return phrases
}

// The workflow target of a `gh workflow run <target> …` segment: the first
// positional arg after `run`, skipping flags and their values.
export function workflowDispatchTarget(command: string): string | undefined {
  const segments = parseGhCommands(command)
  for (let i = 0, { length } = segments; i < length; i += 1) {
    const { args } = segments[i]!
    const runIdx = args.indexOf('workflow') >= 0 ? args.indexOf('run') : -1
    if (runIdx < 0) {
      continue
    }
    for (let j = runIdx + 1, argsLength = args.length; j < argsLength; j += 1) {
      const arg = args[j]!
      if (GH_WORKFLOW_VALUE_FLAGS.has(arg)) {
        j += 1
        continue
      }
      if (arg.startsWith('-')) {
        continue
      }
      return arg
    }
  }
  return undefined
}

// A `gh` segment whose args contain `workflow` then `run`/`dispatch`.
// Parser-confirmed `gh` binary + structured arg check (the args list,
// not a raw-string regex, so a quoted "workflow run" can't trip it).
export function isWorkflowDispatchCommand(command: string): boolean {
  return parseGhCommands(command).some(
    c =>
      c.args.includes('workflow') &&
      (c.args.includes('run') || c.args.includes('dispatch')),
  )
}

// `gh api …/actions/workflows/<id>/dispatches`. Parser-confirms the `gh`
// binary, then checks the args for the dispatches API path.
export function isWorkflowApiDispatch(command: string): boolean {
  return parseGhCommands(command).some(
    c =>
      c.args.includes('api') &&
      c.args.some(a => /\/actions\/workflows\/[^/\s]+\/dispatches\b/.test(a)),
  )
}

// `gh auth refresh` with a scope flag (`-s`/`--scopes` add, `-r`/
// `--remove-scopes` remove) referencing `workflow`. Parser-confirms the
// `gh auth refresh` shape; the scope value can be `workflow` or a
// comma-list containing it (`-s repo,workflow`), so test each arg.
function isWorkflowScopeRefresh(command: string): boolean {
  return parseGhCommands(command).some(c => {
    const verbs = positionalArgs(c.args, GH_VALUE_FLAGS)
    const isRefresh =
      verbs[0] === 'refresh' || (verbs[0] === 'auth' && verbs[1] === 'refresh')
    const isScopeAdd = verbs[0] === 'scope:add'
    if (!isRefresh && !isScopeAdd) {
      return false
    }
    if (isScopeAdd) {
      return c.args.includes('workflow')
    }
    // Find a scope flag, then look at the value token(s) for `workflow`.
    for (let i = 0; i < c.args.length; i += 1) {
      const a = c.args[i]!
      const isScopeFlag = /^(?:--remove-scopes|--scopes|-r|-s)$/.test(a)
      // Inline form: `--scopes=workflow` or `-sworkflow`.
      if (/^(?:--remove-scopes|--scopes|-r|-s)\b.*workflow\b/.test(a)) {
        return true
      }
      if (isScopeFlag) {
        const value = c.args[i + 1]
        if (value && /\bworkflow\b/.test(value)) {
          return true
        }
      }
    }
    return false
  })
}

// A `gh auth refresh` whose `-r`/`--remove-scopes` value names `workflow`.
// Parser-confirmed like its isWorkflowScopeRefresh sibling — a quoted
// "gh auth refresh -r workflow" in a heredoc or message body is not a
// revoke.
function isWorkflowScopeRevoke(command: string): boolean {
  return parseGhCommands(command).some(c => {
    const verbs = positionalArgs(c.args, GH_VALUE_FLAGS)
    const isRefresh =
      verbs[0] === 'refresh' || (verbs[0] === 'auth' && verbs[1] === 'refresh')
    const isScopeDrop = verbs[0] === 'scope:drop'
    if (!isRefresh && !isScopeDrop) {
      return false
    }
    if (isScopeDrop) {
      return c.args.includes('workflow')
    }
    for (let i = 0, { length } = c.args; i < length; i += 1) {
      const a = c.args[i]!
      // Inline form: `--remove-scopes=workflow` or `-rworkflow`.
      if (/^(?:--remove-scopes|-r)\b.*workflow\b/.test(a)) {
        return true
      }
      if (a === '--remove-scopes' || a === '-r') {
        const value = c.args[i + 1]
        if (value && /\bworkflow\b/.test(value)) {
          return true
        }
      }
    }
    return false
  })
}

// Self-recovery commands that must run even when the age-block is active —
// otherwise the user is locked out. Parser-confirmed `gh auth <verb>` so a
// quoted mention can't exempt an unrelated stale-token command.
function isAuthMaintenanceCommand(command: string): boolean {
  const segments = parseGhCommands(command)
  return segments.some(segment => {
    // Shared parse: `gh --repo o/r auth …` must not read o/r as the verb.
    const verbs = positionalArgs(segment.args, GH_VALUE_FLAGS)
    return segment.source === 'sockeye'
      ? [
          'login',
          'logout',
          'status',
          'refresh',
          'scope:add',
          'scope:drop',
        ].includes(verbs[0] ?? '')
      : verbs[0] === 'auth' &&
          (verbs[1] === 'login' ||
            verbs[1] === 'logout' ||
            verbs[1] === 'refresh')
  })
}

// 2020-01-01T00:00:00Z in epoch ms. Any stamp file value below this is
// either zero, a POSIX-seconds value (~1.7e9) mistakenly written instead
// of ms (~1.7e12), or garbage. Treat as malformed and re-stamp so a
// user who attempted `date "+%s" > ~/.claude/gh-token-issued-at`
// doesn't get permanently blocked.
const MIN_PLAUSIBLE_STAMP_MS = 1_577_836_800_000

function isTokenFresh(usesSockeye: boolean): boolean {
  if (!existsSync(tokenIssuedAtFile())) {
    // First run: stamp now and treat as fresh. This makes the hook
    // ship-able without forcing every developer to re-auth on first
    // upgrade — the 8h clock starts from the moment the hook first
    // observes them.
    recordTokenIssuedAt()
    return true
  }
  try {
    const recorded = Number(readFileSync(tokenIssuedAtFile(), 'utf8'))
    if (!Number.isFinite(recorded)) {
      return false
    }
    // Malformed value, zero, POSIX-seconds, garbage — re-stamp and
    // treat as fresh. The actual gh token in keychain is what matters
    // for security; this stamp file just tracks when we last saw a
    // confirmed refresh. A wrong value here would lock the user out
    // until they figured out the file format.
    if (recorded < MIN_PLAUSIBLE_STAMP_MS) {
      recordTokenIssuedAt()
      return true
    }
    if (Date.now() - recorded < TOKEN_TTL_MS) {
      // Idle-based: this gh command IS activity, so reset the idle clock to
      // now. Only genuine inactivity (no gh command for TOKEN_TTL_MS)
      // advances toward the block — active pushing / API use never counts
      // against the timeout.
      recordTokenIssuedAt()
      return true
    }
    // Stamp says idle past the timeout. Self-heal: the user may have used gh
    // in a side shell (so the PreToolUse-driven re-stamp never fired). Probe
    // the token directly via a cheap unauthenticated-rate-limit API call.
    // If gh accepts it (exit 0), the token IS fresh; re-stamp and
    // proceed. If gh rejects it (exit non-zero / 401), the stamp was
    // right and the token really is dead.
    if (probeTokenValid(usesSockeye)) {
      recordTokenIssuedAt()
      return true
    }
    return false
  } catch {
    return false
  }
}

function spawnGh(
  args: readonly string[],
  timeout: number,
): ReturnType<typeof spawnSync> {
  return spawnSync('gh', [...args], {
    env: {
      ...process.env,
      GH_TOKEN: getEnvValue('GH_TOKEN') || getEnvValue('GITHUB_TOKEN'),
    },
    shell: isWin32(),
    stdio: 'pipe',
    stdioString: true,
    timeout,
  })
}

function spawnSockeyeGh(
  args: readonly string[],
  timeout: number,
): ReturnType<typeof spawnSync> {
  const invocation = buildGhSockeyeInvocation(['gh', ...args])
  return spawnSync(invocation.executable, invocation.args, {
    env: invocation.env,
    shell: false,
    stdio: 'pipe',
    stdioString: true,
    timeout,
  })
}

// Lightweight liveness check. `gh api user` is the standard "am I
// authenticated" probe — 1 request, returns the user object on 200,
// fails non-zero on 401/network issues. Timeout-bounded so a network
// blackout doesn't hang the hook.
function probeTokenValid(usesSockeye: boolean): boolean {
  // win-timeout: network — bounded `gh api` call; keep it fixed, don't scale by platform.
  const args = ['api', '--hostname', 'github.com', '--include', 'rate_limit']
  const result = usesSockeye ? spawnSockeyeGh(args, 5000) : spawnGh(args, 5000)
  return result.status === 0
}

function recordTokenIssuedAt(): void {
  try {
    mkdirSync(path.dirname(tokenIssuedAtFile()), { recursive: true })
    writeFileSync(tokenIssuedAtFile(), String(Date.now()), 'utf8')
  } catch {
    // best-effort
  }
}

function apiResponseStatus(headers: string): string | undefined {
  // Match the HTTP version and three-digit status in the first response line.
  return headers.match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})\b/im)?.[1]
}

function apiResponseScopes(headers: string): readonly string[] | undefined {
  const scopesMatch = headers.match(/^x-oauth-scopes:\s*(?<list>.*)$/im)
  const scopes = scopesMatch?.groups?.['list']
  return scopes
    ?.split(',')
    .map(scope => scope.trim())
    .filter(Boolean)
}

function ghAuthStatusOutput(
  result: ReturnType<typeof spawnSync>,
  storage: GhAuthStatus['storage'],
): GhAuthStatus {
  const spawnError = result.error as NodeJS.ErrnoException | undefined
  const text = String(result.stdout ?? '')
  if (spawnError || result.status === null || !text) {
    throw new Error(
      `gh API auth evidence: probe did not return usable output (${spawnError?.code ?? result.signal ?? 'empty output'})`,
    )
  }
  const headers = text.split(/\r?\n\r?\n/, 1)[0] ?? ''
  const status = apiResponseStatus(headers)
  if (status === '401' || status === '403') {
    return { scopes: [], storage: 'unauthenticated' }
  }
  if (result.status !== 0 || status !== '200') {
    throw new Error(`gh API auth evidence returned HTTP ${status ?? 'unknown'}`)
  }
  return {
    storage,
    scopes: apiResponseScopes(headers),
  }
}

function readGhAuthStatus(usesSockeye: boolean): GhAuthStatus {
  // Use only explicit environment-token evidence. `gh auth status` enumerates
  // native stored accounts and can open Keychain, so it is not safe here.
  const args = ['api', '--hostname', 'github.com', '--include', 'rate_limit']
  const timeout = spawnTimeoutMs(5000)
  const r = usesSockeye ? spawnSockeyeGh(args, timeout) : spawnGh(args, timeout)
  // Node's spawnSync does NOT throw on a killed/failed child — it returns
  // `.error` (and, for a timeout kill, `.signal`) with empty stdout/stderr.
  // Any spawn error is missing evidence and fails closed.
  return ghAuthStatusOutput(r, usesSockeye ? 'sockeye' : 'environment')
}

function fail(message: string, lines: readonly string[]): GuardBlock {
  return block(
    [
      verdictLine('block', 'gh-token-hygiene-guard', message),
      ...lines,
      ``,
    ].join('\n'),
  )
}

export const hook = defineHook({
  bypass: ['workflow-scope', 'workflow-dispatch'],
  bypassMode: 'manual',
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  triggers,
  type: 'guard',
})
void runHook(hook, import.meta.url)
