// Vowen check — report static Git credential risks without requesting a token.
//
// `gh-token-hygiene` governs where the token LIVES: keychain, no `workflow`
// scope by default, an 8-hour age cap. It says nothing about who can ASK for
// it. Those are different questions, and the second one is the one an agent
// session makes urgent: every command this session runs is the same OS user as
// the operator, so anything git will hand out non-interactively is already in
// reach.
//
// Two severities, because the hazards differ in kind:
//
//   BLOCKING — the credential is at rest in plaintext. A file read takes it,
//   no git involved, and a backup or a sync client carries it off the machine.
//   `~/.git-credentials`, a `store` helper, a plaintext `oauthClientSecret`.
//
//   ADVISORY — a configured helper can make a credential reachable
//   non-interactively. Reported, not blocked, because the `gh` helper is a
//   deliberate vowen convenience and a machine-wide verdict is the operator's
//   to make.
//
// This check reads credential configuration only. It does not contact
// credential helpers or request credentials.
//
// Exit codes: 0 — no blocking hazard; 1 — at least one credential is at rest
// in plaintext.
//
// Usage: node .vowen/scripts/check/git-credentials-are-not-ambient.mts [--quiet]

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from './debug.mts'
import { normalizePath } from './_shared/paths.mts'
// prefer-async-spawn: sync-required -- this check requires synchronous results
import { spawnSync } from '../process/child-process.mts'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import { getEnvValue } from './_shared/utils.mts'

const logger = getScriptLogger()

/**
 * The host whose credential this check cares about. The vowen's whole GitHub
 * surface authenticates here, so a token reachable for this host is the one
 * that matters.
 */
export const CREDENTIAL_HOST = 'github.com'

export type PostureSeverity = 'blocking' | 'advisory'

export interface PostureFinding {
  readonly severity: PostureSeverity
  readonly hazard: string
  readonly reason: string
}

/**
 * What the machine looks like, gathered once so the verdict below is pure and
 * testable. Every field is a fact ABOUT a credential, never a credential.
 */
export interface CredentialPosture {
  /**
   * `~/.git-credentials` is present.
   */
  readonly plaintextStoreExists: boolean
  /**
   * Every configured `credential.helper`, global and per-host.
   */
  readonly helpers: readonly string[]
  /**
   * Config keys holding a non-empty `oauthClientSecret`, values excluded.
   */
  readonly oauthSecretKeys: readonly string[]
}

/**
 * A helper string naming the plaintext file store. Matches both the bare
 * `store` form and `store --file <path>`, which is the same hazard pointed
 * somewhere else.
 */
export const PLAINTEXT_HELPER_RE = /(?:^|\/)store(?:\s|$)/

/**
 * The `gh` CLI acting as a git credential helper.
 */
export const GH_HELPER_RE = /\bgh\b[^\n]*\bauth\s+git-credential\b/

/**
 * The `git-credential-oauth` helper, which mints a token on demand.
 */
export const OAUTH_HELPER_RE = /(?:^|\/)git-credential-oauth\b/

/**
 * Turn observed machine state into findings. Pure.
 */
export function assessCredentialPosture(
  posture: CredentialPosture,
): PostureFinding[] {
  const findings: PostureFinding[] = []
  if (posture.plaintextStoreExists) {
    findings.push({
      severity: 'blocking',
      hazard: '~/.git-credentials exists',
      reason: `it holds every host's token in plaintext, one file read from any process running as you. Fix: delete it, then re-authenticate with \`pnpm gh login\`, which keeps the token in the OS keychain.`,
    })
  }
  for (const helper of posture.helpers) {
    if (PLAINTEXT_HELPER_RE.test(helper)) {
      findings.push({
        severity: 'blocking',
        hazard: `credential.helper = ${helper}`,
        reason: `the \`store\` helper writes tokens to a plaintext file. Saw \`store\`; wanted a keychain-backed helper. Fix: \`git config --global --unset-all credential.helper\`, then re-authenticate through \`pnpm gh login\`.`,
      })
      continue
    }
    if (OAUTH_HELPER_RE.test(helper)) {
      findings.push({
        severity: 'advisory',
        hazard: `credential.helper = ${helper}`,
        reason: `git-credential-oauth mints a token for anything that asks, with no prompt. Fix: drop it if the keychain login already covers this host.`,
      })
      continue
    }
    if (GH_HELPER_RE.test(helper)) {
      findings.push({
        severity: 'advisory',
        hazard: `credential.helper = ${helper}`,
        reason: `it hands the \`gh\` keychain token to any git subprocess without a prompt, so an agent command inherits your GitHub access. Fix: keep it only if you want that reach, and hold the token scope-minimal per gh-token-hygiene.`,
      })
    }
  }
  for (const key of posture.oauthSecretKeys) {
    findings.push({
      severity: 'blocking',
      hazard: `${key} is set in git config`,
      reason: `an OAuth client secret in git config is plaintext at rest and readable by every process running as you. Fix: \`git config --global --unset ${key}\` and rotate the secret.`,
    })
  }
  return findings
}

/**
 * Every configured credential helper, global config and per-host override.
 */
export function readConfiguredHelpers(): string[] {
  const keys = [
    'credential.helper',
    `credential.https://${CREDENTIAL_HOST}.helper`,
  ]
  const helpers: string[] = []
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const key = keys[i]!
    const result = spawnSync('git', ['config', '--get-all', key], {
      encoding: 'utf8',
    })
    const stdout = typeof result.stdout === 'string' ? result.stdout : ''
    const lines = stdout.split(/\r?\n/)
    for (let j = 0, lineCount = lines.length; j < lineCount; j += 1) {
      const trimmed = lines[j]!.trim()
      if (trimmed) {
        helpers.push(trimmed)
      }
    }
  }
  return helpers
}

/**
 * Config keys carrying a non-empty OAuth client secret. Returns the KEYS only —
 * the value is the secret and never leaves this function.
 */
export function readOauthSecretKeys(): string[] {
  const result = spawnSync(
    'git',
    ['config', '--get-regexp', '--global', 'oauthclientsecret'],
    { encoding: 'utf8' },
  )
  const stdout = typeof result.stdout === 'string' ? result.stdout : ''
  const keys: string[] = []
  const lines = stdout.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    const separator = line.indexOf(' ')
    if (separator <= 0) {
      continue
    }
    const value = line.slice(separator + 1).trim()
    if (value) {
      keys.push(line.slice(0, separator))
    }
  }
  return keys
}

/**
 * Read the machine's credential posture.
 */
export function readCredentialPosture(): CredentialPosture {
  return {
    helpers: readConfiguredHelpers(),
    oauthSecretKeys: readOauthSecretKeys(),
    plaintextStoreExists: existsSync(
      normalizePath(path.join(os.homedir(), '.git-credentials')),
    ),
  }
}

export async function main(): Promise<number> {
  const quiet = process.argv.includes('--quiet')
  // A CI runner's credentials come from the job token, live for one run, and
  // have no operator machine behind them. Scanning there measures the runner
  // image rather than anything a person can fix.
  if (getEnvValue('CI')) {
    return 0
  }
  const findings = assessCredentialPosture(readCredentialPosture())
  const blocking = findings.filter(finding => finding.severity === 'blocking')
  const advisory = findings.filter(finding => finding.severity === 'advisory')
  for (let i = 0, { length } = blocking; i < length; i += 1) {
    const finding = blocking[i]!
    logger.fail(`${finding.hazard}: ${finding.reason}`)
  }
  for (let i = 0, { length } = advisory; i < length; i += 1) {
    const finding = advisory[i]!
    if (!quiet) {
      logger.warn(`${finding.hazard}: ${finding.reason}`)
    }
  }
  if (blocking.length > 0) {
    return 1
  }
  if (!quiet && advisory.length === 0) {
    debugNs(
      'vowen:check',
      `No ${CREDENTIAL_HOST} credential is configured in plaintext or through a known token helper.`,
    )
  }
  return 0
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'checks plaintext GitHub credential storage and reports configured credential helpers',
  help: `Usage: node .vowen/scripts/check/git-credentials-are-not-ambient.mts [--quiet]

  --quiet   report only blocking findings

Blocking: ~/.git-credentials, a \`store\` credential helper, a plaintext
oauthClientSecret. Each is a credential a file read takes.

Advisory: a configured \`gh auth git-credential\` helper or
git-credential-oauth helper for ${CREDENTIAL_HOST}. The check does not request
credentials from helpers.

No credential value is ever printed. Skips under CI, where the job token has no
operator machine behind it.`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
