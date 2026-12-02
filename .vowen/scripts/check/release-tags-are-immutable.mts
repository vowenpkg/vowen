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
 * @file Assertion: every vowen member's version tags (`v*`) are IMMUTABLE — a
 *   tag-target ruleset requires `update`, `non_fast_forward`, and `deletion` on
 *   `refs/tags/v*`. Only Repository admins can bypass it. Found vowen-wide on
 *   2026-07-28: a settings audit turned up ZERO tag-target rulesets on any
 *   vowen repo, so anyone with push access can move or delete a `v*` release
 *   tag — and tags trigger the publish/release workflows — which is why MODE is
 *   strict from day one. Tag CREATION is deliberately NOT restricted: the
 *   vowen's release flows create tags through CI reservation, and a `creation`
 *   rule without bypass actors would brick every release. Immutability of tags
 *   that already exist is the whole law. The read is `gh api
 *   repos/<owner>/<name>/rulesets` (list) plus a detail GET per tag-target
 *   ruleset id — NOT the rules-for-ref endpoint: that endpoint is
 *   branch-oriented (`rules/branches/<branch>`) and its tags variant 404s,
 *   verified live on 2026-07-28. The list omits `conditions` and `rules`
 *   (verified against vowen-cli's live rulesets), so the detail GET is where
 *   enforcement, ref includes, and rule types actually come from. A repo passes
 *   when SOME single tag-target, enforcement-active ruleset whose
 *   ref_name.include covers `refs/tags/v*` (literal pattern, or `~ALL`) carries
 *   all required rule types — coverage is judged per-ruleset, the same shape
 *   `--fix` maintains, never unioned across rulesets. An unreadable answer —
 *   404 repo, network, auth, an unreadable detail — yields NO findings; only a
 *   concrete readable ruleset picture counts, so the audit never invents a
 *   THE LAW IS THE FIX: `--fix` manages exactly ONE repo-level ruleset named
 *   `vowen-tag-protection` (target tag, enforcement active, include
 *   `refs/tags/v*`, rules deletion + non_fast_forward + update). If a ruleset
 *   with that name exists it is PUT to the canonical shape; if missing it is
 *   POSTed. No OTHER ruleset is ever touched — org rulesets and the sibling
 *   `vowen-main-protection` branch ruleset are out of scope. After fixing, the
 *   check re-sweeps so success is measured from GitHub's answer, never the
 *   fixer's belief. Skips CLEANLY — never false-green — off the release/CI tier
 *   (VOWEN_CHECK_RELEASE), in a member checkout (vowen-only, gated on
 *   template/base/universal ownership), with no vowen-repos.json (a fresh clone
 *   mid-bootstrap), or when `gh` is unauthenticated.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import process from 'node:process'

import { errorMessage } from './_shared/utils.mts'
import { spawn, spawnSync } from '../process/child-process.mts'

import { isMainModule } from '../process/is-main-module.mts'
import {
  hasRepositoryAdminBypass,
  REPOSITORY_ADMIN_BYPASS,
} from '../grant-ruleset-bypass/ruleset-model.mts'
import type { BypassActor } from '../grant-ruleset-bypass/ruleset-model.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'
import {
  parseRepoFilter,
  unmatchedSelectorMessage,
} from '../checks/repo-filter.mts'
import { vowenReposPath, parseVowenRepos } from './member-ci-fires-on-push.mts'
import type { VowenRepo } from './member-ci-fires-on-push.mts'

const logger = getScriptLogger()

// Strict from day one: the 2026-07-28 audit found ZERO tag-target rulesets
// vowen-wide, so a finding here is a real open door — a movable, deletable
// release tag that feeds the publish workflows — never a known-open backlog
// item (contrast member-ci-fires-on-push's report mode).
const MODE: 'report' | 'strict' = 'strict'

/**
 * One of the two rules that must be effective on version tags: nobody
 * deletes a published release tag.
 */
export const RULE_DELETION = 'deletion'

/**
 * Blocks non-fast-forward changes to a published release tag.
 */
export const RULE_NON_FAST_FORWARD = 'non_fast_forward'

export const RULE_UPDATE = 'update'

/**
 * The full law for every vowen repo's version tags. `creation` is
 * deliberately ABSENT — release flows push new `v*` tags, and a creation
 * rule without bypass actors would brick them (see @file).
 */
export const REQUIRED_TAG_RULES: readonly string[] = [
  RULE_DELETION,
  RULE_NON_FAST_FORWARD,
  RULE_UPDATE,
]

/**
 * The ref_name.include pattern the managed ruleset targets, and the literal
 * pattern the audit credits as covering version tags.
 */
export const VERSION_TAG_INCLUDE = 'refs/tags/v*'

/**
 * GitHub's all-refs include sentinel — also credited as covering `v*` tags.
 */
export const ALL_REFS_INCLUDE = '~ALL'

/**
 * The ONE repo-level ruleset `--fix` manages. Anything else — org rulesets,
 * the sibling `vowen-main-protection` branch ruleset, pre-existing repo
 * rulesets under other names — is never created, patched, or deleted by
 * this check.
 */
export const MANAGED_RULESET_NAME = 'vowen-tag-protection'

export interface RuleFinding {
  readonly repo: string
  readonly owner: string
  readonly rule: string
}

/**
 * One remediation the law prescribes: bring the managed tag ruleset on a
 * repo to the canonical shape. The rules are the same for every repo (no
 * opt-in varies them), so the action is just the repo coordinate.
 */
export interface FixAction {
  readonly repo: string
  readonly owner: string
}

/**
 * The audit's projection of one ruleset detail GET: what it targets, whether
 * it is enforced, which refs it includes, and which rule types it carries.
 */
export interface TagRulesetDetail {
  readonly target: string
  readonly enforcement: string
  readonly include: readonly string[]
  readonly ruleTypes: readonly string[]
  // The ruleset's name ('' when the payload carries none) and bypass actors —
  // the admin-bypass law judges the MANAGED ruleset by name.
  readonly name: string
  readonly bypassActors: readonly BypassActor[] | undefined
}

/**
 * Parse the `gh api …/rulesets` jq projection (see `ghTagRulesetDetails`)
 * into the ids of tag-target rulesets, or undefined when the payload is not
 * the expected shape — an unreadable answer must yield no findings, not a
 * crash or a fabricated one. Strict where it matters: a tag-target entry
 * with an ill-typed id makes the whole read unreadable, because silently
 * dropping a possibly-protective ruleset could invent a finding. Non-tag
 * entries are irrelevant and skipped. Pure; exported for tests.
 */
export function parseTagRulesetIds(json: string): number[] | undefined {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch {
    return undefined
  }
  if (!Array.isArray(data)) {
    return undefined
  }
  const out: number[] = []
  for (let i = 0, { length } = data; i < length; i += 1) {
    const entry = data[i] as {
      id?: unknown | undefined
      target?: unknown | undefined
    }
    if (entry?.target !== 'tag') {
      continue
    }
    if (typeof entry?.id !== 'number') {
      return undefined
    }
    out.push(entry.id)
  }
  return out
}

/**
 * Parse one ruleset detail GET (raw JSON, no jq — the payload shape was
 * verified live against vowen-cli's rulesets on 2026-07-28) into a
 * {@link TagRulesetDetail}, or undefined when the payload is not a readable
 * ruleset object. Missing `conditions`/`rules` degrade to empty lists — a
 * ruleset with no includes or no rules genuinely protects nothing — but a
 * missing `target` or `enforcement` means the read cannot be trusted. Pure;
 * exported for tests.
 */
/**
 * Read the `bypass_actors` array of a ruleset payload, keeping only entries
 * whose id / type / mode all read as the shape GitHub documents. Pure.
 */
export function readRulesetBypassActors(
  raw: unknown,
): BypassActor[] | undefined {
  const bypassActors: BypassActor[] = []
  if (!Array.isArray(raw)) {
    return undefined
  }
  for (let i = 0, { length } = raw; i < length; i += 1) {
    const a = raw[i] as {
      actor_id?: unknown | undefined
      actor_type?: unknown | undefined
      bypass_mode?: unknown | undefined
    }
    if (
      typeof a?.actor_id === 'number' &&
      typeof a?.actor_type === 'string' &&
      typeof a?.bypass_mode === 'string'
    ) {
      bypassActors.push({
        actor_id: a.actor_id,
        actor_type: a.actor_type,
        bypass_mode: a.bypass_mode,
      })
    } else {
      return undefined
    }
  }
  return bypassActors
}

/**
 * Read `conditions.ref_name.include` off a ruleset payload as a string list.
 * A missing or non-array condition degrades to an empty list — a ruleset that
 * includes nothing protects nothing. Pure.
 */
export function readRulesetRefIncludes(conditions: unknown): string[] {
  const includeRaw = (
    conditions as
      | { ref_name?: { include?: unknown | undefined } | undefined }
      | undefined
  )?.ref_name?.include
  const include: string[] = []
  if (!Array.isArray(includeRaw)) {
    return include
  }
  for (let i = 0, { length } = includeRaw; i < length; i += 1) {
    const v = includeRaw[i]
    if (typeof v === 'string') {
      include.push(v)
    }
  }
  return include
}

/**
 * Read the `type` of every entry in a ruleset payload's `rules` array. Pure.
 */
export function readRulesetRuleTypes(raw: unknown): string[] {
  const ruleTypes: string[] = []
  if (!Array.isArray(raw)) {
    return ruleTypes
  }
  for (let i = 0, { length } = raw; i < length; i += 1) {
    const t = (raw[i] as { type?: unknown | undefined })?.type
    if (typeof t === 'string') {
      ruleTypes.push(t)
    }
  }
  return ruleTypes
}

export function parseRulesetDetail(json: string): TagRulesetDetail | undefined {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch {
    return undefined
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return undefined
  }
  const obj = data as {
    target?: unknown | undefined
    enforcement?: unknown | undefined
    conditions?: unknown | undefined
    rules?: unknown | undefined
    name?: unknown | undefined
    bypass_actors?: unknown | undefined
  }
  if (typeof obj.target !== 'string' || typeof obj.enforcement !== 'string') {
    return undefined
  }
  const bypassActors = readRulesetBypassActors(obj.bypass_actors)
  const include = readRulesetRefIncludes(obj.conditions)
  const ruleTypes = readRulesetRuleTypes(obj.rules)
  return {
    target: obj.target,
    enforcement: obj.enforcement,
    include,
    ruleTypes,
    name: typeof obj.name === 'string' ? obj.name : '',
    bypassActors,
  }
}

/**
 * Whether a ruleset's ref_name.include covers version tags: the literal
 * {@link VERSION_TAG_INCLUDE} pattern or GitHub's {@link ALL_REFS_INCLUDE}
 * sentinel. Deliberately literal — modeling GitHub's full fnmatch dialect
 * risks crediting a pattern GitHub reads differently, so a broader glob
 * (e.g. `refs/tags/*`) conservatively reads as NOT covering; `--fix`
 * converges the managed ruleset, which then passes on its own merits. Pure;
 * exported for tests.
 */
export function includeCoversVersionTags(include: readonly string[]): boolean {
  return (
    include.includes(VERSION_TAG_INCLUDE) || include.includes(ALL_REFS_INCLUDE)
  )
}

/**
 * The findings for one repo: each required rule type missing from the
 * best-covering QUALIFYING ruleset — target `tag`, enforcement `active`
 * (disabled and evaluate rulesets protect nothing), include covering `v*` tags.
 * The law wants ONE ruleset carrying all required rules (the managed shape), so
 * coverage is never unioned across rulesets; judging against the best-covering
 * one means a half-configured ruleset reports only its genuinely missing rule.
 * An undefined list (unreadable read) yields NO findings. Pure; exported for
 * tests.
 */
export function tagRuleFindings(
  repo: VowenRepo,
  rulesets: readonly TagRulesetDetail[] | undefined,
): RuleFinding[] {
  if (!rulesets) {
    return []
  }
  let best: readonly string[] = []
  let bestCount = -1
  for (let i = 0, { length } = rulesets; i < length; i += 1) {
    const rs = rulesets[i]!
    if (
      rs.target !== 'tag' ||
      rs.enforcement !== 'active' ||
      !includeCoversVersionTags(rs.include)
    ) {
      continue
    }
    let count = 0
    for (let j = 0, { length: rlen } = REQUIRED_TAG_RULES; j < rlen; j += 1) {
      if (rs.ruleTypes.includes(REQUIRED_TAG_RULES[j]!)) {
        count += 1
      }
    }
    if (count > bestCount) {
      bestCount = count
      best = rs.ruleTypes
    }
  }
  const out: RuleFinding[] = []
  for (let i = 0, { length } = REQUIRED_TAG_RULES; i < length; i += 1) {
    const rule = REQUIRED_TAG_RULES[i]!
    if (!best.includes(rule)) {
      out.push({ repo: repo.name, owner: repo.owner, rule })
    }
  }
  return out.toSorted((a, b) => a.rule.localeCompare(b.rule))
}

/**
 * The finding name for a managed tag ruleset that exists without the
 * standing Repository-admin always-allow bypass. Remediated by the same
 * converge as a missing rule type: the canonical payload carries the bypass.
 */
export const ADMIN_BYPASS_RULE = 'repository-admin-bypass'

/**
 * The bypass finding for one repo, judged on the MANAGED ruleset by name:
 * the only allowed actor is Repository admin with always-allow. No managed
 * ruleset (the rule-type findings own that case) or an unreadable read
 * yields none. Pure; exported for tests.
 */
export function tagAdminBypassFinding(
  repo: VowenRepo,
  rulesets: readonly TagRulesetDetail[] | undefined,
): RuleFinding | undefined {
  const managed = rulesets?.find(rs => rs.name === MANAGED_RULESET_NAME)
  if (!managed || managed.bypassActors === undefined) {
    return undefined
  }
  if (
    managed.bypassActors.length === 1 &&
    hasRepositoryAdminBypass(managed.bypassActors)
  ) {
    return undefined
  }
  return { repo: repo.name, owner: repo.owner, rule: ADMIN_BYPASS_RULE }
}

/**
 * The remediations the law prescribes for a finding set: one action per
 * affected repo. The managed ruleset is declarative and identical
 * everywhere, so a repo missing only one rule still converges to the full
 * canonical shape. Pure; exported for tests so the plan — what `--fix` will
 * DO — is provable without gh.
 */
export function planFixes(findings: readonly RuleFinding[]): FixAction[] {
  const out: FixAction[] = []
  const seen = new Set<string>()
  for (let i = 0, { length } = findings; i < length; i += 1) {
    const f = findings[i]!
    const key = `${f.owner}/${f.repo}`
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    out.push({ repo: f.repo, owner: f.owner })
  }
  return out
}

/**
 * The canonical body of the managed ruleset — the exact JSON `--fix` POSTs
 * (create) or PATCHes (converge): active enforcement, `refs/tags/v*`
 * include, exactly the required rule types, and NO `creation` rule
 * (see @file — release flows push tags). Pure; exported for tests.
 */
export function rulesetPayload(): {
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
  readonly rules: ReadonlyArray<{ readonly type: string }>
} {
  const ruleObjects: Array<{ readonly type: string }> = []
  for (let i = 0, { length } = REQUIRED_TAG_RULES; i < length; i += 1) {
    ruleObjects.push({ type: REQUIRED_TAG_RULES[i]! })
  }
  return {
    name: MANAGED_RULESET_NAME,
    target: 'tag',
    enforcement: 'active',
    // The standing Repository-admin always-allow exemption: an admin locked
    // out of a repo they administer has no sanctioned path to fix the lockout.
    bypass_actors: [REPOSITORY_ADMIN_BYPASS],
    conditions: {
      ref_name: { include: [VERSION_TAG_INCLUDE], exclude: [] },
    },
    rules: ruleObjects,
  }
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

async function ghRead(args: readonly string[]): Promise<string | undefined> {
  const result = await spawn('gh', [...args], {
    stdioString: true,
    throws: false,
  })
  assertSettingsCommandResult({ status: result.code, stderr: result.stderr })
  return result.code === 0 ? String(result.stdout ?? '') : undefined
}

// One repo's tag-target ruleset details, or undefined when ANY read fails —
// list or detail — because a partial picture could invent a finding the
async function ghTagRulesetDetails(
  repo: VowenRepo,
  read: (args: readonly string[]) => Promise<string | undefined>,
): Promise<TagRulesetDetail[] | undefined> {
  const base = `repos/${repo.owner}/${repo.name}/rulesets`
  const listing = await read([
    'api',
    base,
    '--jq',
    '[.[] | {id: .id, target: .target}]',
  ])
  const ids =
    listing === undefined
      ? undefined
      : requireSettingsValue(parseTagRulesetIds(listing))
  if (ids === undefined) {
    return undefined
  }
  const details: TagRulesetDetail[] = []
  for (let i = 0, { length } = ids; i < length; i += 1) {
    const raw = await read(['api', `${base}/${ids[i]}`])
    const detail =
      raw === undefined
        ? undefined
        : requireSettingsValue(parseRulesetDetail(raw))
    if (detail === undefined) {
      return undefined
    }
    details.push(detail)
  }
  return details
}

function ghTagRulesetDetailsSync(
  repo: VowenRepo,
): TagRulesetDetail[] | undefined {
  const base = `repos/${repo.owner}/${repo.name}/rulesets`
  const listing = gh([
    'api',
    base,
    '--jq',
    '[.[] | {id: .id, target: .target}]',
  ])
  const ids =
    listing === undefined
      ? undefined
      : requireSettingsValue(parseTagRulesetIds(listing))
  if (ids === undefined) {
    return undefined
  }
  const details: TagRulesetDetail[] = []
  for (let i = 0, { length } = ids; i < length; i += 1) {
    const raw = gh(['api', `${base}/${ids[i]}`])
    const detail =
      raw === undefined
        ? undefined
        : requireSettingsValue(parseRulesetDetail(raw))
    if (detail === undefined) {
      return undefined
    }
    details.push(detail)
  }
  return details
}

/**
 * Apply one remediation: converge the managed tag ruleset to the canonical
 * shape. Returns true when GitHub accepted the write, false when it could
 * not be applied (the caller re-sweeps and the residual finding fails the
 * run). Idempotent: an existing `vowen-tag-protection` ruleset is PATCHed
 * in place — never duplicated — and no other ruleset is ever touched.
 */
function applyFix(fix: FixAction): boolean {
  const base = `repos/${fix.owner}/${fix.repo}/rulesets`
  const listing = gh([
    'api',
    base,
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
  const body = JSON.stringify(rulesetPayload())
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
    `  ${fix.repo}: ${MANAGED_RULESET_NAME} ${managedId === 'absent' ? 'created' : 'converged'} — active, ${VERSION_TAG_INCLUDE}, rules: ${REQUIRED_TAG_RULES.join(', ')}`,
  )
  return true
}

function sweepSync(
  repos: readonly VowenRepo[],
  unreadable: Set<string>,
): RuleFinding[] {
  unreadable.clear()
  const findings: RuleFinding[] = []
  for (let i = 0, { length } = repos; i < length; i += 1) {
    const repo = repos[i]!
    const details = ghTagRulesetDetailsSync(repo)
    if (
      details === undefined ||
      details.some(
        detail =>
          detail.name === MANAGED_RULESET_NAME &&
          detail.bypassActors === undefined,
      )
    ) {
      unreadable.add(`${repo.owner}/${repo.name}`)
    }
    findings.push(...tagRuleFindings(repo, details))
    const bypassGap = tagAdminBypassFinding(repo, details)
    if (bypassGap) {
      findings.push(bypassGap)
    }
  }
  return findings
}

async function sweepReadOnly(
  repos: readonly VowenRepo[],
  unreadable: Set<string>,
  read: (args: readonly string[]) => Promise<string | undefined> = ghRead,
): Promise<RuleFinding[]> {
  unreadable.clear()
  const perRepo: RuleFinding[][] = []
  const unknown = new Set<number>()
  const errors = new Map<number, unknown>()
  let next = 0
  let failed = false
  async function worker(): Promise<void> {
    while (next < repos.length && !failed) {
      const index = next++
      const repo = repos[index]!
      try {
        const details = await ghTagRulesetDetails(repo, read)
        if (
          details === undefined ||
          details.some(
            detail =>
              detail.name === MANAGED_RULESET_NAME &&
              detail.bypassActors === undefined,
          )
        ) {
          unknown.add(index)
        }
        const findings = tagRuleFindings(repo, details)
        const bypassGap = tagAdminBypassFinding(repo, details)
        if (bypassGap) {
          findings.push(bypassGap)
        }
        perRepo[index] = findings
      } catch (error) {
        errors.set(index, error)
        failed = true
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(3, repos.length) }, () => worker()),
  )
  if (failed) {
    throw errors.get(Math.min(...errors.keys()))
  }
  for (let i = 0, { length } = repos; i < length; i += 1) {
    if (unknown.has(i)) {
      const repo = repos[i]!
      unreadable.add(`${repo.owner}/${repo.name}`)
    }
  }
  return perRepo.flat()
}

/**
 * Print the sweep verdict: one OK line when clean, otherwise the remediation
 * banner plus one line per finding. Sets a strict-mode failure exit code.
 */
export function reportTagRulesetFindings(
  findings: readonly RuleFinding[],
): void {
  if (findings.length === 0) {
    return
  }
  logger.warn(
    `release-tags-are-immutable: ${findings.length} rule finding(s) — version-tag protection or bypass policy has drifted. Remediate with: pnpm run ruleset:tag-protection --fix`,
  )
  for (let i = 0, { length } = findings; i < length; i += 1) {
    const f = findings[i]!
    logger.warn(
      f.rule === RULE_DELETION
        ? `  ${f.repo}: no active tag ruleset enforces deletion on ${VERSION_TAG_INCLUDE} — release tags can be deleted`
        : f.rule === RULE_UPDATE
          ? `  ${f.repo}: no active tag ruleset enforces update on ${VERSION_TAG_INCLUDE} - existing release tags can be updated`
          : f.rule === ADMIN_BYPASS_RULE
            ? `  ${f.repo}: ${MANAGED_RULESET_NAME} must allow only Repository admin with always-allow; remove extra bypass actors`
            : `  ${f.repo}: no active tag ruleset enforces non_fast_forward on ${VERSION_TAG_INCLUDE} — release tags can be moved to a different commit`,
    )
  }
  if (MODE === 'strict') {
    process.exitCode = 1
  }
}

async function auditSelectedRepos(config: {
  repos: readonly VowenRepo[]
  fixMode: boolean
  requireReadable: boolean
}): Promise<void> {
  const { repos, fixMode, requireReadable } = config
  const unreadable = new Set<string>()
  let findings = fixMode
    ? sweepSync(repos, unreadable)
    : await sweepReadOnly(repos, unreadable)
  const fixableFindings = findings.filter(
    finding => !unreadable.has(`${finding.owner}/${finding.repo}`),
  )
  if (fixMode && fixableFindings.length > 0) {
    logger.log(
      `release-tags-are-immutable: applying the law to ${findings.length} finding(s)…`,
    )
    const fixes = planFixes(fixableFindings)
    for (let i = 0, { length } = fixes; i < length; i += 1) {
      applyFix(fixes[i]!)
    }
    // Re-sweep so success is measured against GitHub's answer, never the
    // fixer's own belief that it succeeded.
    findings = sweepSync(repos, unreadable)
  }
  if (unreadable.size > 0) {
    recordUnavailableSettingsRequest()
  }
  for (const repo of requireReadable ? unreadable : []) {
    logger.warn(
      `release-tags-are-immutable: ${repo} ruleset visibility unknown; expected readable rules and bypass_actors. Use a token with administration:write on this repository.`,
    )
  }
  if (requireReadable && unreadable.size > 0) {
    process.exitCode = 1
  }
  if (findings.length > 0 || unreadable.size === 0) {
    reportTagRulesetFindings(findings)
  }
}

async function executeSettingsCheck(): Promise<void> {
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
    repos = parseVowenRepos(readFileSync(reposPath, 'utf8'))
  } catch (e) {
    logger.warn(
      `release-tags-are-immutable: skipped (could not read vowen-repos.json — ${errorMessage(e)}).`,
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
        'release-tags-are-immutable',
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
    fixMode,
    requireReadable,
  })
}

export async function main() {
  assertLocalSettingsUser()
  await executeSettingsCheck()
  return settingsAuditResult()
}

const SCRIPT_META: ScriptMeta = {
  describe: 'audit that vowen member version tags cannot be moved or deleted',
  help: `Usage: node .vowen/scripts/check/release-tags-are-immutable.mts [flags]
  --require-readable  fail when rule or bypass actor visibility is unknown
  --fix           apply the vowen-tag-protection ruleset via gh
  --repo <name>   audit only the named roster repo(s); repeatable, comma-separable`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
