#!/usr/bin/env node
/**
 * @file Assertion: every vowen member's canonical `ci-gates.yml` workflow
 *   actually FIRES on push — no dead CI. A repo can carry a valid
 *   `ci-gates.yml` with a `push:` trigger yet have Actions that never run on
 *   push (a fresh private repo pending org/enterprise Actions activation, a
 *   mis-scoped ruleset): the config reads green, commits land, and nothing is
 *   ever verified. A member's CI silently not running for days — letting a
 *   README lint error and a broken test matrix land unnoticed — is the incident
 *   this audit makes loud. For each repo in vowen-repos.json it reads the
 *   push-event run count of the `ci-gates.yml` workflow via `gh`
 *   (`.../actions/workflows/ci-gates.yml/runs?event=push`) and treats a
 *   concrete 0, workflow registered, never triggered on push, as dead. An
 *   `undefined` count (no `ci-gates.yml` workflow, or an unreadable/errored
 *   query) is NOT dead — only a real 0 counts, so the audit never invents a
 *   finding it cannot stand behind. Skips CLEANLY — never false-green — when it
 *   cannot or must not audit: not on the release/CI tier (a network sweep has
 *   no place in the interactive inner loop — gated on VOWEN_CHECK_RELEASE), a
 *   member checkout (the audit is vowen-only, gated on
 *   template/base/universal ownership — the synced roster no longer marks the
 *   vowen), no vowen-repos.json (a fresh clone mid-bootstrap), or `gh` is
 *   unauthenticated. Each prints an explicit "skipped (…)" and exits 0. Report
 *   mode for now (loud warning, exit 0): a known-open, out-of-repo fix
 *   (org/enterprise Actions activation) leaves the vowen with a dead-CI member,
 *   so a hard gate would false-block every push. Flip MODE to 'strict' once the
 *   vowen burns down to zero dead CI.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { sharedClaudeSkillsVowenSharedVowenReposJsonPath } from '../paths/util.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/script-meta.mts'
import { existsSync, readFileSync } from 'node:fs'
import process from 'node:process'
// prefer-async-spawn: sync-required -- the check performs synchronous probes
import { spawnSync } from 'node:child_process'

import { errorMessage, getEnvValue } from './_shared/utils.mts'

const logger = getScriptLogger()

// Report now, strict after the burn-down (see @file). Strict flips exit 1 on
// any dead CI; report warns loudly and passes so the known-open org fix does
// not false-block the vowen.
const MODE: 'report' | 'strict' = 'report'

// vowen-repos.json entries omit `owner` for the home org; the cross-org
// members (e.g. decmpfs) carry an explicit one.
const DEFAULT_OWNER = 'example-org'

export interface VowenRepo {
  readonly name: string
  readonly owner: string
}

export interface RepoCiStatus {
  readonly name: string
  readonly pushRuns: number | undefined
}

/**
 * The canonical vowen roster path — the sole sanctioned private-name list.
 * synced vowen-wide: the hook membership law
 * (`.claude/hooks/vowen/_shared/vowen-repos.mts`) imports it in every member,
 * so its presence does NOT mark the vowen. Vowen-only audits gate on
 * template/base/universal ownership — OWNS_RELOCATED_TESTS — never on this file
 * existing.
 */
export function vowenReposPath(repoRoot: string): string {
  return sharedClaudeSkillsVowenSharedVowenReposJsonPath(repoRoot)
}

/**
 * Parse vowen-repos.json into `{ owner, name }` entries, defaulting a missing
 * owner to the home org. Entries without a string `name` are skipped. Pure;
 * exported for tests.
 */
export function parseVowenRepos(json: string): VowenRepo[] {
  const data = JSON.parse(json) as {
    repos?:
      | ReadonlyArray<{
          name?: unknown | undefined
          owner?: unknown | undefined
        }>
      | undefined
  }
  const repos = Array.isArray(data.repos) ? data.repos : []
  const out: VowenRepo[] = []
  for (let i = 0, { length } = repos; i < length; i += 1) {
    const entry = repos[i]!
    if (typeof entry.name !== 'string') {
      continue
    }
    out.push({
      name: entry.name,
      owner: typeof entry.owner === 'string' ? entry.owner : DEFAULT_OWNER,
    })
  }
  return out
}

/**
 * The names of repos whose `ci-gates.yml` workflow is registered but has ZERO
 * push-triggered runs — dead CI. An `undefined` count (no workflow / unreadable
 * query) is excluded: only a concrete 0 counts. Pure; exported for tests.
 */
export function deadCiRepos(statuses: readonly RepoCiStatus[]): string[] {
  return statuses
    .filter(status => status.pushRuns === 0)
    .map(status => status.name)
    .toSorted()
}

// True when `gh` is installed and authenticated — the precondition for the
// workflow-run reads. A miss makes the audit skip cleanly, never fail.
export function ghAuthed(): boolean {
  // Main() is a sync CLI check; the auth probe must resolve inline before the
  // sweep.
  // oxlint-disable-next-line vowen/prefer-async-spawn -- main() is a sync CLI
  const result = spawnSync('gh', ['auth', 'status'], { encoding: 'utf8' })
  return result.status === 0
}

// Push-event run count of a repo's canonical `ci-gates.yml` workflow, or undefined
// when the query fails (no such workflow / network / auth). `--jq .total_count`
// yields a bare integer.
export function ghPushRunCount(repo: VowenRepo): number | undefined {
  // Main() is a sync CLI check; the sweep reads counts sequentially inline.
  // oxlint-disable-next-line vowen/prefer-async-spawn -- main() is a sync CLI
  const result = spawnSync(
    'gh',
    [
      'api',
      `repos/${repo.owner}/${repo.name}/actions/workflows/ci-gates.yml/runs?event=push&per_page=1`,
      '--jq',
      '.total_count',
    ],
    { encoding: 'utf8' },
  )
  if (result.status !== 0) {
    return undefined
  }
  const count = Number.parseInt(String(result.stdout ?? '').trim(), 10)
  return Number.isNaN(count) ? undefined : count
}

export function main(): void {
  // Release/CI tier only — a vowen-wide network sweep, never the interactive
  // inner loop. check.mts sets VOWEN_CHECK_RELEASE under --release / CI.
  if (!getEnvValue('VOWEN_CHECK_RELEASE')) {
    return
  }
  // Vowen-only: the roster syncs vowen-wide for the hook membership
  // law, so every member carries it — without this gate every member's
  // release CI would re-run the same vowen-wide sweep.
  if (!OWNS_RELOCATED_TESTS) {
    logger.log(
      'member-ci-fires-on-push: skipped (member checkout — the audit is vowen-only).',
    )
    return
  }
  const reposPath = vowenReposPath(REPO_ROOT)
  if (!existsSync(reposPath)) {
    logger.log(
      'member-ci-fires-on-push: skipped (no vowen-repos.json — fresh clone mid-bootstrap).',
    )
    return
  }
  if (!ghAuthed()) {
    logger.log(
      'member-ci-fires-on-push: skipped (gh unauthenticated — cannot audit workflow runs).',
    )
    return
  }
  let repos: VowenRepo[]
  try {
    repos = parseVowenRepos(readFileSync(reposPath, 'utf8'))
  } catch (e) {
    logger.warn(
      `member-ci-fires-on-push: skipped (could not read vowen-repos.json — ${errorMessage(e)}).`,
    )
    return
  }
  const statuses: RepoCiStatus[] = repos.map(repo => ({
    __proto__: null,
    name: repo.name,
    pushRuns: ghPushRunCount(repo),
  }))
  const dead = deadCiRepos(statuses)
  if (dead.length === 0) {
    logger.log(
      "member-ci-fires-on-push: OK — every audited member's ci-gates.yml workflow fires on push.",
    )
    return
  }
  logger.warn(
    `member-ci-fires-on-push: ${dead.length} member(s) carry a ci-gates.yml workflow that has NEVER fired on push (dead CI):`,
  )
  for (const name of dead) {
    logger.warn(`  ${name}`)
  }
  logger.warn(
    'A dead CI lands commits unverified. Check Actions enablement, org/enterprise ' +
      'Actions activation, and branch rulesets. Confirm a fix with: ' +
      'gh api "repos/<owner>/<repo>/actions/workflows/ci-gates.yml/runs?event=push" --jq .total_count',
  )
  if (MODE === 'strict') {
    process.exitCode = 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    "checks every vowen member's ci-gates.yml workflow actually fires on push — no dead CI",
  help: 'Usage: node .vowen/scripts/check/member-ci-fires-on-push.mts',
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
