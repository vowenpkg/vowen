#!/usr/bin/env node
import {
  assertLocalSettingsUser,
  assertSettingsCommandResult,
  filterSettingsRepos,
  recordUnavailableSettingsRequest,
  requireSettingsValue,
  selectLocalSettingsRepos,
  settingsAuditResult,
} from '../checks/local-settings.mts'
/**
 * @file Assertion: every vowen member's default branch and configured
 *   protected branches are protected by
 *   EFFECTIVE repository rules — a `deletion` rule on all repos, and a
 *   `non_fast_forward` (block force push) rule on every repo. The standing
 *   Repository-admin bypass permits authorized history rewrites. Every repo
 *   requires linear history, a PR, and the canonical review policy. Found
 *   vowen-wide on 2026-07-28: classic branch protection 404s on every
 *   spot-checked repo, the only enforced ruleset is org-wide commit signing,
 *   and vowen-cli's protective ruleset sits at enforcement:disabled — so main
 *   accepts force-push and deletion everywhere, which is why MODE is strict
 *   from day one. The read is `gh api
 *   repos/<owner>/<name>/rules/branches/<default-branch>` — the EFFECTIVE-rules
 *   endpoint, which aggregates org + repo rulesets and already filters by
 *   enforcement status, so an existing-but-disabled ruleset (vowen-cli's)
 *   correctly shows as missing rules. An unreadable answer — 404 repo, network,
 *   auth — yields NO findings; only a concrete readable rule list counts, so
 *   the audit never invents a finding it cannot stand behind
 *   THE LAW IS THE FIX: `--fix`
 *   manages exactly ONE repo-level ruleset named `vowen-main-protection`
 *   targeting `~DEFAULT_BRANCH`, containing exactly the rules the law
 *   prescribes for that repo. If a ruleset with that name exists it is PUT to
 *   the canonical shape and enforcement:active; if missing it is POSTed. No
 *   OTHER ruleset is ever touched — org rulesets, vowen-cli's disabled
 *   `default branch` ruleset, and its `e2e tests must pass` ruleset are all out
 *   of scope. After fixing, the check re-reads the effective rules so success
 *   is measured from GitHub's answer, never the fixer's belief. Skips CLEANLY —
 *   never false-green — off the release/CI tier (VOWEN_CHECK_RELEASE), in a
 *   member checkout (vowen-only, gated on template/base/universal
 *   ownership), with no vowen-repos.json (a fresh clone mid-bootstrap), or when
 *   `gh` is unauthenticated.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import process from 'node:process'

import { errorMessage } from './_shared/utils.mts'
import { spawn, spawnSync } from '../process/child-process.mts'

import { isMainModule } from '../process/is-main-module.mts'
import {
  hasRepositoryAdminBypass,
  parseRulesetSnapshot,
  REPOSITORY_ADMIN_BYPASS,
} from '../grant-ruleset-bypass/ruleset-model.mts'
import type {
  BypassActor,
  RulesetSnapshot,
} from '../grant-ruleset-bypass/ruleset-model.mts'
import { REPO_ROOT } from '../paths.mts'
import {
  parseRepoFilter,
  unmatchedSelectorMessage,
} from '../checks/repo-filter.mts'
import { runMain } from '../process/main/run.mts'
import { vowenReposPath, parseVowenRepos } from './member-ci-fires-on-push.mts'
import type { VowenRepo } from './member-ci-fires-on-push.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// Strict from day one: the 2026-07-28 audit found the gap live vowen-wide, so
// a finding here is a real open door — force-pushable, deletable main — never
// a known-open backlog item (contrast member-ci-fires-on-push's report mode).
const MODE: 'report' | 'strict' = 'strict'

/**
 * The rule that must be effective on every default branch: nobody
 * deletes a default branch by design.
 */
export const RULE_DELETION = 'deletion'

/**
 * The rule that blocks force-push except through the Repository-admin bypass.
 */
export const RULE_NON_FAST_FORWARD = 'non_fast_forward'

export const RULE_PULL_REQUEST = 'pull_request'
export const RULE_PULL_REQUEST_POLICY = 'pull_request-review-policy'
export const RULE_LINEAR_HISTORY = 'required_linear_history'

/**
 * The ONE repo-level ruleset `--fix` manages. Anything else — org rulesets,
 * pre-existing repo rulesets under other names — is never created, patched,
 * or deleted by this check.
 */
export const MANAGED_RULESET_NAME = 'vowen-main-protection'
export const CONFIGURED_BRANCH_RULESET_NAME =
  'vowen-configured-branch-protection'
export function configuredBranchRulesetName(branch: string): string {
  return `${CONFIGURED_BRANCH_RULESET_NAME}:${branch}`
}
export const RULE_CONFIGURED_BRANCH_APPROVAL_POLICY =
  'configured-branch-approval-policy'

export interface RepoSettings {
  readonly protectedBranches: readonly string[]
}

export function parseRepoSettings(json: string): RepoSettings | undefined {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return undefined
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined
  }
  const github = Reflect.get(value, 'github')
  if (github === undefined) {
    return { protectedBranches: [] }
  }
  if (typeof github !== 'object' || github === null || Array.isArray(github)) {
    return undefined
  }
  const branches = Reflect.get(github, 'protectedBranches')
  if (branches === undefined) {
    return { protectedBranches: [] }
  }
  if (
    !Array.isArray(branches) ||
    branches.some(
      branch =>
        typeof branch !== 'string' ||
        branch.length === 0 ||
        branch.startsWith('-') ||
        branch.includes('*') ||
        branch.includes('?') ||
        branch.includes('[') ||
        branch.includes('\\'),
    ) ||
    new Set(branches).size !== branches.length
  ) {
    return undefined
  }
  return { protectedBranches: branches }
}

export interface RuleFinding {
  readonly repo: string
  readonly owner: string
  readonly rule: string
  readonly branch?: string | undefined
}

/**
 * One remediation the law prescribes: bring the managed ruleset on a repo to
 * the canonical shape carrying exactly these rule types.
 */
export interface FixAction {
  readonly repo: string
  readonly owner: string
  readonly rules: readonly string[]
  readonly branch?: string | undefined
}

export function configuredBranchFindings(
  repo: VowenRepo,
  branch: string,
  snapshot: RulesetSnapshot | 'absent' | undefined,
): RuleFinding[] {
  if (snapshot === undefined) {
    return []
  }
  const out: RuleFinding[] = []
  const rules = managedRules(snapshot)
  const policyMatches = configuredBranchApprovalMatches(rules)
  const exactBranch = configuredBranchIsExact(snapshot, branch)
  const types = rules.map(rule => rule.type)
  const active =
    snapshot !== 'absent' &&
    snapshot.target === 'branch' &&
    snapshot.enforcement === 'active' &&
    exactBranch &&
    snapshot.bypassActors.length === 0
  if (!active || !types.includes(RULE_DELETION)) {
    out.push({
      repo: repo.name,
      owner: repo.owner,
      branch,
      rule: RULE_DELETION,
    })
  }
  if (!active || !types.includes(RULE_NON_FAST_FORWARD)) {
    out.push({
      repo: repo.name,
      owner: repo.owner,
      branch,
      rule: RULE_NON_FAST_FORWARD,
    })
  }
  if (!active || !policyMatches) {
    out.push({
      repo: repo.name,
      owner: repo.owner,
      branch,
      rule: RULE_CONFIGURED_BRANCH_APPROVAL_POLICY,
    })
  }
  return out
}

function configuredBranchApprovalMatches(
  rules: ReturnType<typeof managedRules>,
): boolean {
  const parameters = rules.find(
    rule => rule.type === RULE_PULL_REQUEST,
  )?.parameters
  return (
    typeof parameters === 'object' &&
    parameters !== null &&
    Reflect.get(parameters, 'required_approving_review_count') === 1 &&
    Reflect.get(parameters, 'dismiss_stale_reviews_on_push') === true &&
    Reflect.get(parameters, 'require_last_push_approval') === false &&
    Reflect.get(parameters, 'require_code_owner_review') === false &&
    Reflect.get(parameters, 'required_review_thread_resolution') === true
  )
}

function configuredBranchIsExact(
  snapshot: RulesetSnapshot | 'absent',
  branch: string,
): boolean {
  if (snapshot === 'absent') {
    return false
  }
  const conditions = snapshot.conditions
  const refName =
    typeof conditions === 'object' && conditions !== null
      ? Reflect.get(conditions, 'ref_name')
      : undefined
  if (typeof refName !== 'object' || refName === null) {
    return false
  }
  const include = Reflect.get(refName, 'include')
  const exclude = Reflect.get(refName, 'exclude')
  return (
    Array.isArray(include) &&
    include.length === 1 &&
    include[0] === `refs/heads/${branch}` &&
    Array.isArray(exclude) &&
    exclude.length === 0
  )
}

/**
 * The rules required on every default branch. Admins retain the sanctioned
 * history rewrite path through the managed ruleset's Repository-admin bypass.
 * Pure; exported for tests.
 */
export function requiredRuleTypes(): readonly string[] {
  return [
    RULE_DELETION,
    RULE_PULL_REQUEST,
    RULE_NON_FAST_FORWARD,
    RULE_LINEAR_HISTORY,
  ]
}

/**
 * Parse the `gh api …/rules/branches/<default-branch>` jq projection (see
 * `ghEffectiveRuleTypes`) into the effective rule-type list, or undefined
 * when the payload is not the expected array shape — an unreadable answer
 * must yield no findings, not a crash or a fabricated one. Pure; exported
 * for tests.
 */
export function parseEffectiveRuleTypes(json: string): string[] | undefined {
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

/**
 * The findings for one repo: each required rule type (per its optIns) that is
 * NOT among the effective rules on its default branch. The effective list is
 * what GitHub aggregates across org + repo rulesets after enforcement
 * filtering, so a disabled ruleset's rules are correctly absent here. An
 * undefined list (unreadable read) yields NO findings. Pure; exported for
 * tests.
 */
export function branchRuleFindings(
  repo: VowenRepo,
  effective: readonly string[] | undefined,
): RuleFinding[] {
  if (!effective) {
    return []
  }
  const required = requiredRuleTypes()
  const out: RuleFinding[] = []
  for (let i = 0, { length } = required; i < length; i += 1) {
    const rule = required[i]!
    if (!effective.includes(rule)) {
      out.push({ repo: repo.name, owner: repo.owner, rule })
    }
  }
  if (
    effective.includes(RULE_PULL_REQUEST) &&
    !effective.includes(RULE_PULL_REQUEST_POLICY)
  ) {
    out.push({
      repo: repo.name,
      owner: repo.owner,
      rule: RULE_PULL_REQUEST_POLICY,
    })
  }
  return out.toSorted((a, b) => a.rule.localeCompare(b.rule))
}

/**
 * The finding name for a managed ruleset that exists without the standing
 * Repository-admin always-allow bypass. Remediated by the same converge as a
 * missing rule type: the canonical payload carries the bypass.
 */
export const ADMIN_BYPASS_RULE = 'repository-admin-bypass'

/**
 * The admin-bypass finding for one repo, judged on the MANAGED ruleset's
 * exact bypass actor list. Undefined means the ruleset read was unavailable.
 * Pure; exported for tests.
 */
export function adminBypassFinding(
  repo: VowenRepo,
  actors: readonly BypassActor[] | undefined,
): RuleFinding | undefined {
  if (
    actors === undefined ||
    (actors.length === 1 && hasRepositoryAdminBypass(actors))
  ) {
    return undefined
  }
  return { repo: repo.name, owner: repo.owner, rule: ADMIN_BYPASS_RULE }
}

/**
 * Findings in the managed ruleset itself. The effective branch endpoint
 * aggregates enterprise rules, so it cannot prove this repository's own
 * default-branch ruleset carries the vowen protections.
 */
export function managedRulesetFindings(
  repo: VowenRepo,
  snapshot: RulesetSnapshot | 'absent' | undefined,
): RuleFinding[] {
  if (snapshot === undefined) {
    return []
  }
  const required = requiredRuleTypes()
  const rules = managedRules(snapshot)
  const activeDefaultBranch = isActiveDefaultBranch(snapshot)
  const out: RuleFinding[] = []
  for (let i = 0, { length } = required; i < length; i += 1) {
    const type = required[i]!
    if (!activeDefaultBranch || !rules.some(rule => rule.type === type)) {
      out.push({ repo: repo.name, owner: repo.owner, rule: type })
    }
  }
  if (!hasCanonicalPullRequestPolicy(snapshot, rules)) {
    out.push({
      repo: repo.name,
      owner: repo.owner,
      rule: RULE_PULL_REQUEST_POLICY,
    })
  }
  return out
}

function managedRules(
  snapshot: RulesetSnapshot | 'absent',
): Array<{ readonly type: string; readonly parameters?: unknown | undefined }> {
  if (snapshot === 'absent') {
    return []
  }
  return snapshot.rules.flatMap(rule => {
    if (
      typeof rule !== 'object' ||
      rule === null ||
      Array.isArray(rule) ||
      typeof Reflect.get(rule, 'type') !== 'string'
    ) {
      return []
    }
    return [
      rule as {
        readonly type: string
        readonly parameters?: unknown | undefined
      },
    ]
  })
}

function isActiveDefaultBranch(snapshot: RulesetSnapshot | 'absent'): boolean {
  if (
    snapshot === 'absent' ||
    snapshot.target !== 'branch' ||
    snapshot.enforcement !== 'active'
  ) {
    return false
  }
  const conditions = snapshot.conditions
  const branch =
    typeof conditions === 'object' && conditions !== null
      ? Reflect.get(conditions, 'ref_name')
      : undefined
  const include =
    typeof branch === 'object' && branch !== null
      ? Reflect.get(branch, 'include')
      : undefined
  const exclude =
    typeof branch === 'object' && branch !== null
      ? Reflect.get(branch, 'exclude')
      : undefined
  return (
    Array.isArray(include) &&
    include.includes('~DEFAULT_BRANCH') &&
    Array.isArray(exclude) &&
    exclude.length === 0
  )
}

function hasCanonicalPullRequestPolicy(
  snapshot: RulesetSnapshot | 'absent',
  rules: ReadonlyArray<{
    readonly type: string
    readonly parameters?: unknown | undefined
  }>,
): boolean {
  const parameters = rules.find(
    rule => rule.type === RULE_PULL_REQUEST,
  )?.parameters
  return (
    isActiveDefaultBranch(snapshot) &&
    typeof parameters === 'object' &&
    parameters !== null &&
    Reflect.get(parameters, 'required_approving_review_count') === 1 &&
    Reflect.get(parameters, 'dismiss_stale_reviews_on_push') === false &&
    Reflect.get(parameters, 'require_last_push_approval') === false &&
    Reflect.get(parameters, 'require_code_owner_review') === false &&
    Reflect.get(parameters, 'required_review_thread_resolution') === true
  )
}

/**
 * The remediations the law prescribes for a finding set: one action per
 * affected repo, carrying that repo's FULL canonical rule set (not just the
 * missing rule — the managed ruleset is declarative, so a repo missing only
 * `deletion` still converges to deletion + non_fast_forward when its optIns
 * demand both). Pure; exported for tests so the plan — what `--fix` will
 * DO — is provable without gh.
 */
export function planFixes(findings: readonly RuleFinding[]): FixAction[] {
  const out: FixAction[] = []
  const seen = new Set<string>()
  for (let i = 0, { length } = findings; i < length; i += 1) {
    const f = findings[i]!
    const key = `${f.owner}/${f.repo}/${f.branch ?? ''}`
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    out.push({
      repo: f.repo,
      owner: f.owner,
      rules: requiredRuleTypes(),
      ...(f.branch === undefined ? {} : { branch: f.branch }),
    })
  }
  return out
}

/**
 * The canonical body of the managed ruleset — the exact JSON `--fix` POSTs
 * (create) or PUTs (converge): active enforcement, `~DEFAULT_BRANCH`
 * include so a future default-branch rename stays covered, and exactly the
 * prescribed rule types. Pure; exported for tests.
 */
export function rulesetPayload(rules: readonly string[]): {
  readonly name: string
  readonly target: string
  readonly enforcement: string
  readonly bypass_actors: readonly BypassActor[]
  readonly conditions: {
    readonly ref_name: {
      readonly include: readonly string[]
      readonly exclude: readonly string[]
    }
  }
  readonly rules: ReadonlyArray<{
    readonly type: string
    readonly parameters?:
      | {
          readonly required_approving_review_count: number
          readonly dismiss_stale_reviews_on_push: boolean
          readonly require_code_owner_review: boolean
          readonly require_last_push_approval: boolean
          readonly required_review_thread_resolution: boolean
        }
      | undefined
  }>
} {
  const ruleObjects: Array<{
    readonly type: string
    readonly parameters?:
      | {
          readonly required_approving_review_count: number
          readonly dismiss_stale_reviews_on_push: boolean
          readonly require_code_owner_review: boolean
          readonly require_last_push_approval: boolean
          readonly required_review_thread_resolution: boolean
        }
      | undefined
  }> = []
  for (let i = 0, { length } = rules; i < length; i += 1) {
    const type = rules[i]!
    ruleObjects.push(
      type === RULE_PULL_REQUEST
        ? {
            type,
            parameters: {
              required_approving_review_count: 1,
              dismiss_stale_reviews_on_push: false,
              require_code_owner_review: false,
              require_last_push_approval: false,
              required_review_thread_resolution: true,
            },
          }
        : { type },
    )
  }
  return {
    name: MANAGED_RULESET_NAME,
    target: 'branch',
    enforcement: 'active',
    // The standing Repository-admin always-allow exemption: an admin locked
    // out of a repo they administer has no sanctioned path to fix the lockout.
    bypass_actors: [REPOSITORY_ADMIN_BYPASS],
    conditions: {
      ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] },
    },
    rules: ruleObjects,
  }
}

export function configuredBranchRulesetPayload(
  branch: string,
): Record<string, unknown> {
  return {
    name: configuredBranchRulesetName(branch),
    target: 'branch',
    enforcement: 'active',
    bypass_actors: [],
    conditions: {
      ref_name: { include: [`refs/heads/${branch}`], exclude: [] },
    },
    rules: [
      { type: RULE_DELETION },
      { type: RULE_NON_FAST_FORWARD },
      {
        type: RULE_PULL_REQUEST,
        parameters: {
          required_approving_review_count: 1,
          dismiss_stale_reviews_on_push: true,
          require_code_owner_review: false,
          require_last_push_approval: false,
          required_review_thread_resolution: true,
        },
      },
    ],
  }
}

export function configuredBranchRulesetId(
  json: string,
  branch: string,
): number | 'absent' | undefined {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch {
    return undefined
  }
  if (!Array.isArray(data)) {
    return undefined
  }
  for (const entry of data) {
    if (
      typeof entry === 'object' &&
      entry !== null &&
      Reflect.get(entry, 'name') === configuredBranchRulesetName(branch) &&
      Reflect.get(entry, 'source_type') === 'Repository' &&
      typeof Reflect.get(entry, 'id') === 'number'
    ) {
      return Reflect.get(entry, 'id') as number
    }
  }
  return 'absent'
}

/**
 * Locate the managed ruleset in a `gh api …/rulesets` jq projection (see
 * `applyFix`): its numeric id when a Repository-sourced ruleset named
 * {@link MANAGED_RULESET_NAME} exists, `'absent'` when the list is readable
 * but carries none (POST a fresh one), undefined when the payload is
 * unreadable (fix must abort — POSTing blind could duplicate, PATCHing blind
 * could hit the wrong ruleset). Only Repository-sourced entries match: an
 * org or enterprise ruleset is never ours to manage. Pure; exported for
 * tests.
 */
export function parseManagedRulesetId(
  json: string,
): number | 'absent' | undefined {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch {
    return undefined
  }
  if (!Array.isArray(data)) {
    return undefined
  }
  for (let i = 0, { length } = data; i < length; i += 1) {
    const entry = data[i] as {
      id?: unknown | undefined
      name?: unknown | undefined
      source_type?: unknown | undefined
    }
    if (
      entry?.name === MANAGED_RULESET_NAME &&
      entry?.source_type === 'Repository' &&
      typeof entry?.id === 'number'
    ) {
      return entry.id
    }
  }
  return 'absent'
}

// True when `gh` is installed and authenticated — the precondition for the reads.
function ghAuthed(): boolean {
  // Main() is a sync CLI check; the auth probe must resolve inline before the
  // sweep.
  // oxlint-disable-next-line vowen/prefer-async-spawn -- main() is a sync CLI
  return spawnSync('gh', ['auth', 'status'], { encoding: 'utf8' }).status === 0
}

// Thin sync `gh` shell-out; stdout on success, undefined on any failure. The
// optional `input` feeds a JSON body to `gh api --input -`.
function gh(
  args: readonly string[],
  input?: string | undefined,
): string | undefined {
  // Main() is a sync CLI check; reads and fixes apply sequentially inline.
  // oxlint-disable-next-line vowen/prefer-async-spawn -- main() is a sync CLI
  const result = spawnSync('gh', args as string[], {
    encoding: 'utf8',
    ...(input === undefined ? {} : { input }),
  })
  if (
    args[0] === 'api' &&
    !args.some(arg => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(arg)) &&
    !args.some(arg => arg.includes('mutation '))
  ) {
    assertSettingsCommandResult(result)
  }
  return result.status === 0 ? String(result.stdout ?? '') : undefined
}

/**
 * How the sweep reads from `gh`: argv in, stdout out, `undefined` on any
 * failure.
 *
 * Injectable because the sweep's reads are the one ASYNC surface here, and a
 * caller has to be able to answer them without a real network. Passing a
 * reader in is all it takes — no module double is involved, so the ban on
 * mocking owned modules stays intact.
 */
export type GhReader = (args: readonly string[]) => Promise<string | undefined>

// The async twin of `gh`, used only by the READ sweep so the per-repo audits
// can run together. Writes keep the sync helper: a remediation is ordered, and
// a fan-out of PATCHes is not something to buy latency with.
const ghAsync: GhReader = async args => {
  const result = await spawn('gh', [...args], {
    stdioString: true,
    throws: false,
  })
  assertSettingsCommandResult({ status: result.code, stderr: result.stderr })
  return result.code === 0 ? String(result.stdout ?? '') : undefined
}

// The repository metadata read supplies the current default branch. The
// rules endpoint takes a branch name and has no default-branch token.
async function ghDefaultBranch(
  repo: VowenRepo,
  read: GhReader,
): Promise<string | undefined> {
  const out = await read([
    'api',
    `repos/${repo.owner}/${repo.name}`,
    '--jq',
    '.default_branch',
  ])
  if (out === undefined) {
    return undefined
  }
  const branch = out.trim()
  return branch.length > 0 && !branch.startsWith('-') ? branch : undefined
}

// One repo's effective rule types on its default branch, or undefined when
// either read fails. An unreadable answer never invents a finding.
async function ghEffectiveRuleTypes(
  repo: VowenRepo,
  branch: string,
  read: GhReader,
): Promise<string[] | undefined> {
  const out = await read([
    'api',
    `repos/${repo.owner}/${repo.name}/rules/branches/${encodeURIComponent(branch)}`,
    '--jq',
    '[.[].type] + (if any(.[]; .type == "pull_request" and .parameters.required_approving_review_count == 1 and .parameters.dismiss_stale_reviews_on_push == false and .parameters.require_last_push_approval == false and .parameters.require_code_owner_review == false and .parameters.required_review_thread_resolution == true) then ["pull_request-review-policy"] else [] end)',
  ])
  return out === undefined
    ? undefined
    : requireSettingsValue(parseEffectiveRuleTypes(out))
}

/**
 * Apply one remediation: converge the managed ruleset to the canonical
 * shape. Returns true when GitHub accepted the write, false when it could
 * not be applied (the caller re-sweeps and the residual finding fails the
 * run). Idempotent: an existing `vowen-main-protection` ruleset is PUT
 * in place — never duplicated — and no other ruleset is ever touched.
 */
function applyFix(fix: FixAction): boolean {
  const base = `repos/${fix.owner}/${fix.repo}/rulesets`
  if (fix.branch !== undefined) {
    const listing = gh([
      'api',
      '-X',
      'GET',
      base,
      '-F',
      'per_page=100',
      '--jq',
      '[.[] | {id: .id, name: .name, source_type: .source_type}]',
    ])
    const managedId =
      listing === undefined
        ? undefined
        : requireSettingsValue(configuredBranchRulesetId(listing, fix.branch))
    if (managedId === undefined) {
      return false
    }
    const body = JSON.stringify(configuredBranchRulesetPayload(fix.branch))
    const written =
      managedId === 'absent'
        ? gh(['api', '-X', 'POST', base, '--input', '-'], body)
        : gh(['api', '-X', 'PUT', `${base}/${managedId}`, '--input', '-'], body)
    return written !== undefined
  }
  const listing = gh([
    'api',
    '-X',
    'GET',
    base,
    '-F',
    'per_page=100',
    '--jq',
    '[.[] | {id: .id, name: .name, source_type: .source_type}]',
  ])
  const managedId =
    listing === undefined
      ? undefined
      : requireSettingsValue(parseManagedRulesetId(listing))
  if (managedId === undefined) {
    logger.warn(
      `  ${fix.repo}: NOT fixed — ruleset list unreadable; writing blind could duplicate or hit the wrong ruleset`,
    )
    return false
  }
  const body = JSON.stringify(rulesetPayload(fix.rules))
  const written =
    managedId === 'absent'
      ? gh(['api', '-X', 'POST', base, '--input', '-'], body)
      : // PUT, never PATCH: GitHub's repository-ruleset update endpoint only
        // routes PUT — a PATCH answers 404, which read as "converge failed"
        // on every update until the admin-bypass sweep exposed it.
        gh(['api', '-X', 'PUT', `${base}/${managedId}`, '--input', '-'], body)
  if (written === undefined) {
    logger.warn(
      `  ${fix.repo}: ${managedId === 'absent' ? 'POST' : 'PUT'} of ${MANAGED_RULESET_NAME} failed`,
    )
    return false
  }
  logger.log(
    `  ${fix.repo}: ${MANAGED_RULESET_NAME} ${managedId === 'absent' ? 'created' : 'converged'} — active, rules: ${fix.rules.join(', ')}`,
  )
  return true
}

async function ghRepoSettings(
  repo: VowenRepo,
  read: GhReader,
): Promise<RepoSettings | undefined> {
  const out = await read([
    'api',
    `repos/${repo.owner}/${repo.name}/contents/.config/repo/vowen.json`,
    '--jq',
    '.content',
  ])
  if (out === undefined) {
    return undefined
  }
  try {
    return parseRepoSettings(Buffer.from(out.trim(), 'base64').toString('utf8'))
  } catch {
    return undefined
  }
}

async function ghConfiguredRuleset(
  repo: VowenRepo,
  branch: string,
  read: GhReader,
): Promise<RulesetSnapshot | 'absent' | undefined> {
  const base = `repos/${repo.owner}/${repo.name}/rulesets`
  const listing = await read([
    'api',
    base,
    '--method',
    'GET',
    '-F',
    'per_page=100',
    '--jq',
    '[.[] | {id: .id, name: .name, source_type: .source_type}]',
  ])
  if (listing === undefined) {
    return undefined
  }
  const id = configuredBranchRulesetId(listing, branch)
  if (id === undefined) {
    return undefined
  }
  if (id === 'absent') {
    return 'absent'
  }
  const detail = await read(['api', `${base}/${id}`, '--jq', '.'])
  if (detail === undefined) {
    return undefined
  }
  const snapshot = parseRulesetSnapshot(detail)
  if (!snapshot) {
    return undefined
  }
  const conditions = snapshot.conditions
  const refName =
    typeof conditions === 'object' && conditions !== null
      ? Reflect.get(conditions, 'ref_name')
      : undefined
  const include =
    typeof refName === 'object' && refName !== null
      ? Reflect.get(refName, 'include')
      : undefined
  return Array.isArray(include) && include.includes(`refs/heads/${branch}`)
    ? snapshot
    : 'absent'
}

// The list endpoint returns summaries. Fetch details only for the managed
// repo ruleset; an absent ruleset differs from an unreadable response.
async function ghManagedRuleset(
  repo: VowenRepo,
  read: GhReader,
): Promise<RulesetSnapshot | 'absent' | undefined> {
  const base = `repos/${repo.owner}/${repo.name}/rulesets`
  const listing = await read([
    'api',
    base,
    '--method',
    'GET',
    '-F',
    'per_page=100',
    '--jq',
    '[.[] | {id: .id, name: .name, source_type: .source_type}]',
  ])
  if (listing === undefined) {
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(listing)
  } catch {
    recordUnavailableSettingsRequest()
    return undefined
  }
  if (!Array.isArray(parsed)) {
    recordUnavailableSettingsRequest()
    return undefined
  }
  for (let i = 0, { length } = parsed; i < length; i += 1) {
    const entry = parsed[i] as {
      id?: unknown | undefined
      name?: unknown | undefined
      source_type?: unknown | undefined
    }
    if (
      entry?.name !== MANAGED_RULESET_NAME ||
      entry?.source_type !== 'Repository' ||
      typeof entry?.id !== 'number'
    ) {
      continue
    }
    const details = gh(['api', `${base}/${entry.id}`, '--jq', '.'])
    if (details === undefined) {
      recordUnavailableSettingsRequest()
      return undefined
    }
    const snapshot = parseRulesetSnapshot(details)
    if (!snapshot) {
      recordUnavailableSettingsRequest()
      return undefined
    }
    return snapshot
  }
  return 'absent'
}

async function sweep(
  repos: readonly VowenRepo[],
  read: GhReader,
  unreadable: Set<string>,
): Promise<RuleFinding[]> {
  unreadable.clear()
  // Each repo is audited against its OWN rules, so the reads are independent
  // and run together. Serially this was two round-trips per member across the
  // whole roster, which was most of the check's wall time.
  const perRepo = await Promise.all(
    repos.map(async repo => {
      const remoteBranches = await read([
        'api',
        `repos/${repo.owner}/${repo.name}/branches?per_page=1`,
        '--jq',
        'length',
      ])
      const branchless = remoteBranches?.trim() === '0'
      const {
        0: branch,
        1: snapshot,
        2: settings,
      } = await Promise.all([
        ghDefaultBranch(repo, read),
        ghManagedRuleset(repo, read),
        branchless
          ? Promise.resolve({ protectedBranches: [] })
          : ghRepoSettings(repo, read),
      ])
      const ruleTypes =
        branch && !branchless
          ? await ghEffectiveRuleTypes(repo, branch, read)
          : undefined
      const found = [
        ...branchRuleFindings(repo, ruleTypes),
        ...managedRulesetFindings(repo, snapshot),
      ]
      if (
        (!branchless && ruleTypes === undefined) ||
        snapshot === undefined ||
        !branch ||
        settings === undefined
      ) {
        unreadable.add(`${repo.owner}/${repo.name}`)
      }
      if (settings) {
        for (const protectedBranch of settings.protectedBranches) {
          const branchRuleset = await ghConfiguredRuleset(
            repo,
            protectedBranch,
            read,
          )
          if (branchRuleset === undefined) {
            unreadable.add(`${repo.owner}/${repo.name}`)
            continue
          }
          found.push(
            ...configuredBranchFindings(repo, protectedBranch, branchRuleset),
          )
        }
      }
      const bypassGap =
        snapshot === 'absent'
          ? adminBypassFinding(repo, [])
          : adminBypassFinding(repo, snapshot?.bypassActors)
      if (bypassGap) {
        found.push(bypassGap)
      }
      return found
    }),
  )
  // Flattened in roster order, so the report reads the same as it always did.
  return perRepo.flat()
}

/**
 * The one-line evidence for a finding, naming the door it leaves open. Indented
 * to sit under the summary line the report opens with.
 */
export function ruleFindingMessage(finding: RuleFinding): string {
  if (finding.branch !== undefined) {
    return `  ${finding.repo} (${finding.branch}): configured branch protection is missing or does not require a fresh approval after new commits`
  }
  if (finding.rule === RULE_DELETION) {
    return `  ${finding.repo}: no effective deletion rule — main can be deleted by anyone with push access`
  }
  if (finding.rule === ADMIN_BYPASS_RULE) {
    return `  ${finding.repo}: ${MANAGED_RULESET_NAME} lacks the Repository-admin always-allow bypass — a locked-out admin has no sanctioned unlock path`
  }
  if (finding.rule === RULE_PULL_REQUEST_POLICY) {
    return `  ${finding.repo}: pull_request must require one approval, preserve approvals after updates, resolve review threads, and skip latest-push and code-owner approval`
  }
  if (finding.rule === RULE_PULL_REQUEST) {
    return `  ${finding.repo}: no effective pull_request rule — the default branch does not require reviewed changes`
  }
  if (finding.rule === RULE_LINEAR_HISTORY) {
    return `  ${finding.repo}: no effective required_linear_history rule — the default branch permits merge commits`
  }
  return `  ${finding.repo}: no effective non_fast_forward rule — main accepts force-push`
}

/**
 * The summary line plus one evidence line per finding.
 */
export function reportRuleFindings(findings: readonly RuleFinding[]): void {
  logger.warn(
    `main-branch-rules-are-enforced: ${findings.length} rule finding(s) — an unprotected main accepts force-push and deletion. Remediate with: node .vowen/scripts/check/main-branch-rules-are-enforced.mts --fix`,
  )
  for (let i = 0, { length } = findings; i < length; i += 1) {
    logger.warn(ruleFindingMessage(findings[i]!))
  }
}

/**
 * Apply the law to every affected repo, then RE-SWEEP: success is measured
 * against GitHub's answer, never the fixer's own belief that it succeeded.
 * Returns the residual findings.
 */
async function applyRuleFixes(config: {
  findings: readonly RuleFinding[]
  read: GhReader
  repos: readonly VowenRepo[]
  unreadable: Set<string>
}): Promise<RuleFinding[]> {
  const { findings, read, repos, unreadable } = config
  logger.log(
    `main-branch-rules-are-enforced: applying the law to ${findings.length} finding(s)…`,
  )
  const fixes = planFixes(findings)
  for (let i = 0, { length } = fixes; i < length; i += 1) {
    applyFix(fixes[i]!)
  }
  return await sweep(repos, read, unreadable)
}

async function auditSelectedRepos(config: {
  repos: readonly VowenRepo[]
  read: GhReader
  fixMode: boolean
  requireReadable: boolean
}): Promise<void> {
  const { repos, read, fixMode, requireReadable } = config
  const unreadable = new Set<string>()
  let findings = await sweep(repos, read, unreadable)
  const fixableFindings = findings.filter(
    finding => !unreadable.has(`${finding.owner}/${finding.repo}`),
  )
  if (fixMode && fixableFindings.length > 0) {
    findings = await applyRuleFixes({
      findings: fixableFindings,
      read,
      repos,
      unreadable,
    })
  }
  if (unreadable.size > 0) {
    recordUnavailableSettingsRequest()
  }
  for (const repo of requireReadable ? unreadable : []) {
    logger.warn(
      `main-branch-rules-are-enforced: ${repo} ruleset visibility unknown; expected readable rules and bypass_actors. Use a token with administration:write on this repository.`,
    )
  }
  if (requireReadable && unreadable.size > 0) {
    process.exitCode = 1
  }
  if (findings.length === 0) {
    if (unreadable.size > 0) {
      return
    }
    return
  }
  reportRuleFindings(findings)
  if (MODE === 'strict') {
    process.exitCode = 1
  }
}

async function executeSettingsCheck(
  options?: { read?: GhReader | undefined } | undefined,
): Promise<void> {
  const opts = { __proto__: null, ...options } as {
    read?: GhReader | undefined
  }
  const read = opts.read ?? ghAsync
  const fixMode = process.argv.includes('--fix')
  const requireReadable = process.argv.includes('--require-readable')

  const reposPath = vowenReposPath(REPO_ROOT)
  if (!existsSync(reposPath)) {
    if (requireReadable) {
      process.exitCode = 1
    }
    return
  }
  if (!ghAuthed()) {
    if (requireReadable) {
      process.exitCode = 1
    }
    return
  }
  let repos: VowenRepo[]
  try {
    const raw = readFileSync(reposPath, 'utf8')
    repos = parseVowenRepos(raw)
  } catch (e) {
    logger.warn(
      `main-branch-rules-are-enforced: skipped (could not read vowen-repos.json — ${errorMessage(e)}).`,
    )
    if (requireReadable) {
      process.exitCode = 1
    }
    return
  }
  const selection = selectLocalSettingsRepos(
    repos,
    parseRepoFilter(process.argv),
  )
  if (selection.unmatched.length > 0) {
    logger.fail(
      unmatchedSelectorMessage(
        'main-branch-rules-are-enforced',
        selection.unmatched,
      ),
    )
    process.exitCode = 1
    return
  }
  await auditSelectedRepos({
    repos: filterSettingsRepos(selection.selected, {
      requireAdmin: process.argv.includes('--fix'),
    }).selected,
    read,
    fixMode,
    requireReadable,
  })
}

export async function main(
  options?: { read?: GhReader | undefined } | undefined,
) {
  assertLocalSettingsUser()
  await executeSettingsCheck(options)
  return settingsAuditResult()
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks vowen member default and configured branches have required protections',
  help: `Usage: node .vowen/scripts/check/main-branch-rules-are-enforced.mts [flags]

  --require-readable  fail when rule or bypass actor visibility is unknown
  --fix           create the missing repository rules, then re-sweep
  --repo <name>   limit the sweep to named members (repeatable, comma-separable)`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
