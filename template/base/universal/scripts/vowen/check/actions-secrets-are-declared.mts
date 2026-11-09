#!/usr/bin/env node
import {
  assertLocalSettingsUser,
  assertSettingsCommandResult,
  filterSettingsRepos,
  requireSettingsValue,
  selectLocalSettingsRepos,
  settingsAuditResult,
} from '../checks/local-settings.mts'
/*
 * Audit repository credential names without reading secret values or changing settings.
 * Catalog entries are optional repository secrets. Per-repository requirements
 * remain mandatory. Unknown secrets and public Actions variables are rejected.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
// prefer-async-spawn: sync-required -- this check uses synchronous probes
import { spawnSync } from 'node:child_process'
import process from 'node:process'

import { errorMessage } from './_shared/utils.mts'

import { CI_SECRET_NAMES, CI_VARIABLE_NAMES } from '../github/ci/catalog.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { REPO_ROOT } from '../paths.mts'
import {
  parseRepoFilter,
  unmatchedSelectorMessage,
} from '../checks/repo-filter.mts'
import { runMain } from '../process/main/run.mts'
import { keelReposPath, parseKeelRepos } from './member-ci-fires-on-push.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { KeelRepo } from './member-ci-fires-on-push.mts'

const logger = getScriptLogger()

// Strict from day one: both finding kinds are actionable. `undeclared` is a
// possible exfil-staging/stale/attacker-added credential; `missing` is a
// broken CI credential.
const MODE: 'report' | 'strict' = 'strict'

/**
 * No secret is required in every repository.
 */
export const DEFAULT_EXPECTED: readonly string[] = []

/**
 * Catalog names are allowed at repository scope without becoming required.
 */
export const DECLARED_CI_SECRETS: readonly string[] = CI_SECRET_NAMES

export const DECLARED_CI_VARIABLES: readonly string[] = CI_VARIABLE_NAMES

/**
 * Runtime environment aliases are not separate Actions credentials.
 */
export const SUPERSEDED_SECRETS: Readonly<Record<string, string>> = {
  __proto__: null,
  KEEL_API_KEY: 'KEEL_API_TOKEN_FOR_CLI_AND_SFW',
  KEEL_API_TOKEN: 'KEEL_API_TOKEN_FOR_CLI_AND_SFW',
} as unknown as Record<string, string>

/**
 * Secret names RETIRED keel-wide: no repo should carry one, and a repo that
 * still does is an `undeclared` finding whose remedy is deletion.
 *
 * ANTHROPIC_API_KEY is retired because a per-repo model credential is the wrong
 * shape for the keel — one more secret to rotate in every member, and a vendor
 * bill per repo. CI paths needing a model use odai (the on-device backend,
 * `_shared/odai.mts` + the setup-odai action), which needs no secret and fails
 * closed to a deterministic-only run when the model is unavailable.
 */
export const RETIRED_SECRETS: readonly string[] = ['ANTHROPIC_API_KEY']

/**
 * Required repository secrets, in addition to the optional catalog names.
 */
// THE KEEL SECRET POLICY (operator decision, code-is-law): no reliance on
// org-level secrets. Every member that publishes to npm carries the Release
// App credentials at ITS OWN repository scope, sourced from 1Password by the
// keel-secrets sync. The hand-maintained extras below are per-repo
// credentials no other member shares.
const NPM_PUBLISH_SECRET_NAMES: readonly string[] = [
  'KEEL_RELEASE_CLIENT_ID',
  'KEEL_RELEASE_APP_PRIVATE_KEY',
]

const NPM_PUBLISHING_SURFACES = new Set([
  'binary',
  'browser-extension',
  'js',
  'vscode-extension',
])

const PER_REPO_SECRET_EXTRAS: Readonly<Record<string, readonly string[]>> = {
  'keel-packageurl-js': ['VALTOWN_TOKEN'],
  'keel-vscode': ['DRY_RUN', 'OPEN_VSX_TOKEN', 'VS_MARKETPLACE_TOKEN'],
  sockeye: ['APPLE_DEVELOPER_ID_PROVISIONING_PROFILE'],
}

function deriveSecretExpectations(
  rosterPath: string,
): Readonly<Record<string, readonly string[]>> {
  try {
    const roster = JSON.parse(readFileSync(rosterPath, 'utf8')) as {
      repos?:
        | ReadonlyArray<{
            name?: unknown | undefined
            publishes?: readonly unknown[] | undefined
          }>
        | undefined
    }
    const out: Record<string, readonly string[]> = {}
    for (const repo of roster.repos ?? []) {
      if (typeof repo.name !== 'string') {
        continue
      }
      const publishes = (repo.publishes ?? []).filter(
        (surface): surface is string => typeof surface === 'string',
      )
      const npmSurface = publishes.some(surface =>
        NPM_PUBLISHING_SURFACES.has(surface),
      )
      const extras = PER_REPO_SECRET_EXTRAS[repo.name]
      if (npmSurface || extras) {
        out[repo.name] = [
          ...(npmSurface ? NPM_PUBLISH_SECRET_NAMES : []),
          ...(extras ?? []),
        ]
      }
    }
    return out
  } catch {
    // An unreadable roster degrades to the hand-maintained extras, never to a
    // silent pass: the audit re-runs and fails loud on the missing base set.
    return { ...PER_REPO_SECRET_EXTRAS }
  }
}

export const SECRET_EXPECTATIONS: Readonly<Record<string, readonly string[]>> =
  deriveSecretExpectations(keelReposPath(REPO_ROOT))

/**
 * No public Actions variable is required in every repository.
 */
export const DEFAULT_EXPECTED_VARIABLES: readonly string[] = []

export const VARIABLE_EXPECTATIONS: Readonly<
  Record<string, readonly string[]>
> = {}

/**
 * The secret names a repo is expected to carry. Pure; exported for tests.
 */
export function expectedSecrets(repo: string): readonly string[] {
  return SECRET_EXPECTATIONS[repo] ?? DEFAULT_EXPECTED
}

/**
 * The variable names a repo is expected to carry. Pure; exported for tests.
 */
export function expectedVariables(repo: string): readonly string[] {
  return VARIABLE_EXPECTATIONS[repo] ?? DEFAULT_EXPECTED_VARIABLES
}

/**
 * Which Actions inventory surface a finding came from.
 */
export type InventorySurface = 'secret' | 'variable'

export interface InventoryFinding {
  readonly repo: string
  readonly owner: string
  readonly surface: InventorySurface
  readonly name: string
  readonly kind: 'missing' | 'undeclared'
}

/**
 * Parse the `gh api … --jq '[.….name]'` projection into a name list, or
 * undefined when the payload is not the expected array-of-strings shape — an
 * unreadable answer must yield no findings, not a crash or a fabricated
 * `missing`. Non-string entries are skipped. Pure; exported for tests.
 */
export function parseNameList(json: string): string[] | undefined {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch {
    return undefined
  }
  if (!Array.isArray(data)) {
    return undefined
  }
  const out: string[] = []
  for (let i = 0, { length } = data; i < length; i += 1) {
    const entry = data[i]
    if (typeof entry === 'string') {
      out.push(entry)
    }
  }
  return out
}

export function undeclaredRemedy(name: string): string {
  if (RETIRED_SECRETS.includes(name)) {
    return `RETIRED keel-wide. Delete it in the repo's Actions settings — CI paths that need a model use odai (no secret). Do not add it to the credential inventory.`
  }
  const replacement = SUPERSEDED_SECRETS[name]
  if (replacement) {
    return `superseded by the declared secret ${replacement}. Use that name in Actions secrets and remove the alias.`
  }
  return `not in the credential inventory. Declare legitimate secrets in github/ci/secrets.json or required repository secrets in SECRET_EXPECTATIONS. Store credentials as secrets, not public variables.`
}

/**
 * The findings for one repo's inventory on one surface: live names the law
 * does not declare (`undeclared`) and declared names the repo does not carry
 * (`missing`). An undefined live list (unreadable read) yields NO findings —
 * fabricating `missing` findings from a network failure would train
 * operators to ignore the check. Pure; exported for tests.
 */
export function inventoryFindings(
  repo: KeelRepo,
  surface: InventorySurface,
  live: readonly string[] | undefined,
  expected: readonly string[],
): InventoryFinding[] {
  if (!live) {
    return []
  }
  const out: InventoryFinding[] = []
  for (let i = 0, { length } = live; i < length; i += 1) {
    const name = live[i]!
    const declared =
      surface === 'secret' ? DECLARED_CI_SECRETS : DECLARED_CI_VARIABLES
    if (!expected.includes(name) && !declared.includes(name)) {
      out.push({
        repo: repo.name,
        owner: repo.owner,
        surface,
        name,
        kind: 'undeclared',
      })
    }
  }
  for (let i = 0, { length } = expected; i < length; i += 1) {
    const name = expected[i]!
    if (!live.includes(name)) {
      out.push({
        repo: repo.name,
        owner: repo.owner,
        surface,
        name,
        kind: 'missing',
      })
    }
  }
  return out.toSorted((a, b) =>
    a.name === b.name
      ? a.kind.localeCompare(b.kind)
      : a.name.localeCompare(b.name),
  )
}

// True when `gh` is installed and authenticated — the precondition for the reads.
function ghAuthed(): boolean {
  // Main() is a sync CLI check; the auth probe must resolve inline before the
  // sweep.
  // oxlint-disable-next-line keel/prefer-async-spawn -- main() is a sync CLI
  return spawnSync('gh', ['auth', 'status'], { encoding: 'utf8' }).status === 0
}

// Thin sync `gh` shell-out; stdout on success, undefined on any failure.
function gh(args: readonly string[]): string | undefined {
  // Main() is a sync CLI check; the roster reads run sequentially inline.
  // oxlint-disable-next-line keel/prefer-async-spawn -- main() is a sync CLI
  const result = spawnSync('gh', args as string[], { encoding: 'utf8' })
  if (
    args[0] === 'api' &&
    !args.some(arg => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(arg)) &&
    !args.some(arg => arg.includes('mutation '))
  ) {
    assertSettingsCommandResult(result)
  }
  return result.status === 0 ? String(result.stdout ?? '') : undefined
}

// One repo's live NAME list for a surface, or undefined when the read fails
// Names only: the jq projection strips everything but `.name`, so no other
// metadata reaches this script. GitHub returns variable values to gh; its
// jq projection retains names only. Secret values are never returned.
function ghActionsNames(
  repo: KeelRepo,
  surface: InventorySurface,
): string[] | undefined {
  const listing = surface === 'secret' ? 'secrets' : 'variables'
  const out = gh([
    'api',
    `repos/${repo.owner}/${repo.name}/actions/${listing}`,
    '--jq',
    `[.${listing}[].name]`,
  ])
  return out === undefined
    ? undefined
    : requireSettingsValue(parseNameList(out))
}

function sweep(repos: readonly KeelRepo[]): InventoryFinding[] {
  const findings: InventoryFinding[] = []
  for (let i = 0, { length } = repos; i < length; i += 1) {
    const repo = repos[i]!
    findings.push(
      ...inventoryFindings(
        repo,
        'secret',
        ghActionsNames(repo, 'secret'),
        expectedSecrets(repo.name),
      ),
      ...inventoryFindings(
        repo,
        'variable',
        ghActionsNames(repo, 'variable'),
        expectedVariables(repo.name),
      ),
    )
  }
  return findings
}

function executeSettingsCheck(): void {
  const reposPath = keelReposPath(REPO_ROOT)
  if (!existsSync(reposPath)) {
    return
  }
  if (!ghAuthed()) {
    return
  }
  let repos: KeelRepo[]
  try {
    repos = parseKeelRepos(readFileSync(reposPath, 'utf8'))
  } catch (e) {
    logger.warn(
      `actions-secrets-are-declared: skipped (could not read keel-repos.json — ${errorMessage(e)}).`,
    )
    return
  }
  const selection = selectLocalSettingsRepos(
    repos,
    parseRepoFilter(process.argv),
  )
  if (selection.unmatched.length > 0) {
    logger.fail(
      unmatchedSelectorMessage(
        'actions-secrets-are-declared',
        selection.unmatched,
      ),
    )
    process.exitCode = 1
    return
  }
  repos = filterSettingsRepos(selection.selected).selected
  const findings = sweep(repos)
  if (findings.length === 0) {
    return
  }
  logger.warn(
    `actions-secrets-are-declared: ${findings.length} inventory finding(s). There is NO --fix — values are unreadable/uncreatable from here, and deleting an unknown secret is a human call.`,
  )
  for (let i = 0, { length } = findings; i < length; i += 1) {
    const f = findings[i]!
    logger.warn(
      f.kind === 'undeclared'
        ? `  ${f.repo}: undeclared ${f.surface} ${f.name} — ${undeclaredRemedy(f.name)}`
        : `  ${f.repo}: missing ${f.surface} ${f.name} — declared expected but absent, so CI referencing it is broken. Add it in the repo's Actions settings (or remove it from the law if no workflow needs it).`,
    )
  }
  if (MODE === 'strict') {
    process.exitCode = 1
  }
}

export function main() {
  assertLocalSettingsUser()
  executeSettingsCheck()
  return settingsAuditResult()
}

const SCRIPT_META: ScriptMeta = {
  describe:
    "audits every keel repo's GitHub Actions secret and variable names against the credential inventory",
  help: `Usage: node scripts/vowen/check/actions-secrets-are-declared.mts [--repo <name>]

  --repo <name>  narrow the sweep to named roster repos (repeatable; comma-separated values allowed)`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
