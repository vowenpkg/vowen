#!/usr/bin/env node
/**
 * Audit selected repositories with the signed-in local developer's permissions.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import process from 'node:process'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'
import {
  assertLocalSettingsUser,
  filterSettingsRepos,
  recordUnavailableSettingsRequest,
  selectLocalSettingsRepos,
  settingsAuditResult,
} from '../checks/local-settings.mts'
import {
  parseRepoFilter,
  unmatchedSelectorMessage,
} from '../checks/repo-filter.mts'
import {
  CODEQL_QUERY_SUITE,
  expectedPosture,
  securityPostureFindings,
} from '../prose/security-posture-law.mts'
import {
  parseAutomatedSecurityFixes,
  parseDependabotYml,
  parseLinguistLanguages,
  parseRepoSecurity,
  parseVulnerabilityAlerts,
} from '../security/posture-probe.mts'
import { keelReposPath, parseKeelRepos } from './member-ci-fires-on-push.mts'
import { readCodeqlPosture } from '../security/codeql-posture.mts'
import {
  securityPostureGhAnswer,
  sweepSecurityPostureReads,
} from '../security/posture-gh-read.mts'

import type {
  CodeScanningProbe,
  ExpectedPosture,
  PostureProbes,
  SecurityPostureFinding,
} from '../prose/security-posture-law.mts'
import type { GhAnswer } from '../security/posture-probe.mts'
import type { ScriptResult } from '../process/script-result.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import type { KeelRepo } from './member-ci-fires-on-push.mts'

const logger = getScriptLogger()

// Report mode, deliberately. A NEW gate has never been green, and this one is
// red on most of the keel by construction: promoting it before the burn-down
// would block every open PR on a backlog no single PR can clear. Promotion to
// 'strict' is its own work item, after the keel converges.
const MODE: 'report' | 'strict' = 'report'

/**
 * One repo's audited posture: what the law wanted, what GitHub said, and the
 * two severities kept apart so an advisory can never fail a run.
 */
export interface RepoPosture {
  readonly codeScanning?: CodeScanningProbe | undefined
  readonly advisories: readonly SecurityPostureFinding[]
  readonly expected: ExpectedPosture
  readonly findings: readonly SecurityPostureFinding[]
  readonly owner: string
  readonly repo: string
}

/**
 * What `--fix` will do to one repo, and what it deliberately will not. Every
 * boolean is a single idempotent API call; `refusals` are the owed actions the
 * fixer is not allowed to take.
 */
export interface SecurityFixPlan {
  /**
   * The sanitised language set to PATCH, or undefined to leave the default
   * setup alone.
   */
  readonly codeqlLanguages: readonly string[] | undefined
  readonly disableAutomatedSecurityFixes: boolean
  readonly enableSecretScanning: boolean
  readonly enableVulnerabilityAlerts: boolean
  readonly owner: string
  readonly refusals: readonly string[]
  readonly repo: string
}

/**
 * The body `--fix` PATCHes to `code-scanning/default-setup`. Pure; exported so
 * the exact bytes that would reach GitHub are provable without gh.
 */
export function defaultSetupPayload(languages: readonly string[]): {
  readonly languages: readonly string[]
  readonly query_suite: string
  readonly state: string
} {
  return {
    languages: [...languages],
    query_suite: CODEQL_QUERY_SUITE,
    state: 'configured',
  }
}

/**
 * The body `--fix` PATCHes to `repos/{owner}/{repo}` to turn secret scanning
 * and push protection on. Push protection cannot be enabled without secret
 * scanning, so both go in one call. Pure; exported for tests.
 */
export function secretScanningPayload(): {
  readonly security_and_analysis: {
    readonly secret_scanning: { readonly status: string }
    readonly secret_scanning_push_protection: { readonly status: string }
  }
} {
  return {
    security_and_analysis: {
      secret_scanning: { status: 'enabled' },
      secret_scanning_push_protection: { status: 'enabled' },
    },
  }
}

/**
 * The remediation for one audited repo. Findings drive it, never advisories —
 * which is how clause `private-scanning-is-advisory` keeps `--fix` off the
 * nine paid-GHAS repos without a visibility test in every branch. Two
 * categories are refused outright and named instead: dependabot.yml drift
 * (cascade-owned) and any scanning change on a non-public repo. Pure;
 * exported so the plan is provable without gh.
 */
export function planRepoFix(posture: RepoPosture): SecurityFixPlan {
  const rules = new Set(posture.findings.map(f => f.rule))
  const refusals: string[] = []
  if (rules.has('dependabot-yml-is-canonical')) {
    refusals.push(
      '.github/dependabot.yml drift — cascade-owned; re-sync from template/base/universal, never write it remotely',
    )
  }
  for (const advisory of posture.advisories) {
    if (advisory.rule === 'private-scanning-is-advisory') {
      refusals.push(
        'code scanning needs paid GHAS on this repo — a budget decision, not a settings fix',
      )
    }
  }
  const wantsCodeScanning =
    rules.has('public-code-scanning-configured') ||
    rules.has('one-js-extractor') ||
    rules.has('languages-match-presence')
  const advanced = posture.codeScanning?.setup === 'advanced'
  if (advanced && wantsCodeScanning) {
    refusals.push(
      'advanced CodeQL setup requires a workflow repair; default setup will not be enabled over it',
    )
  }
  return {
    codeqlLanguages:
      wantsCodeScanning && !advanced
        ? posture.expected.codeqlLanguages
        : undefined,
    disableAutomatedSecurityFixes: rules.has(
      'automated-security-fixes-disabled',
    ),
    enableSecretScanning: rules.has('public-secret-scanning-enabled'),
    enableVulnerabilityAlerts: rules.has('vulnerability-alerts-enabled'),
    owner: posture.owner,
    refusals,
    repo: posture.repo,
  }
}

/**
 * True when the plan would issue no API call at all. Pure; exported for tests.
 */
export function isNoOpFix(plan: SecurityFixPlan): boolean {
  return (
    plan.codeqlLanguages === undefined &&
    !plan.disableAutomatedSecurityFixes &&
    !plan.enableSecretScanning &&
    !plan.enableVulnerabilityAlerts
  )
}

// One `gh` call, exit code and both streams preserved. NEVER piped: for
// vulnerability-alerts and the GHAS 403 the status is the entire answer.
function gh(args: readonly string[], input?: string | undefined): GhAnswer {
  // Main() is a sync CLI check; reads and fixes apply sequentially inline.
  // oxlint-disable-next-line keel/prefer-async-spawn -- main() is a sync CLI
  const result = spawnSync('gh', args, {
    encoding: 'utf8',
    ...(input === undefined ? {} : { input }),
  })
  return securityPostureGhAnswer(args, result)
}

function readPostureProbe<T>(
  endpoint: string,
  parse: (answer: GhAnswer) => T | undefined,
  read: (args: readonly string[]) => GhAnswer = gh,
): T | undefined {
  const answer = read(['api', endpoint])
  const probe = parse(answer)
  if (answer.ok && probe === undefined) {
    throw new Error(
      `GitHub settings response is malformed at ${endpoint}. Expected a readable posture payload. Verify the API response and retry.`,
    )
  }
  return probe
}

function readPresentLanguages(
  repo: KeelRepo,
  read: (args: readonly string[]) => GhAnswer,
): string[] {
  const remote = readPostureProbe(
    `repos/${repo.owner}/${repo.name}/languages`,
    parseLinguistLanguages,
    read,
  )
  return remote ?? []
}

// Read one repo's whole posture. Every unreadable answer stays undefined and
// therefore yields nothing — see the law's contract on unreadable probes.
function auditRepo(
  repo: KeelRepo,
  read: (args: readonly string[]) => GhAnswer = gh,
): RepoPosture | undefined {
  const base = `repos/${repo.owner}/${repo.name}`
  const repoProbe = readPostureProbe(base, parseRepoSecurity, read)
  if (!repoProbe?.visibility) {
    recordUnavailableSettingsRequest()
    return undefined
  }
  const expected = expectedPosture({
    presentLanguages: readPresentLanguages(repo, read),
    visibility: repoProbe.visibility,
  })
  const probes: PostureProbes = {
    automatedSecurityFixes: readPostureProbe(
      `${base}/automated-security-fixes`,
      parseAutomatedSecurityFixes,
      read,
    ),
    codeScanning: readCodeqlPosture({
      base,
      defaultBranch: repoProbe.defaultBranch,
      languages: expected.codeqlLanguages,
      read,
    }),
    dependabotYml: readPostureProbe(
      `${base}/contents/.github/dependabot.yml`,
      parseDependabotYml,
      read,
    ),
    secretScanning: repoProbe.secretScanning,
    vulnerabilityAlerts: readPostureProbe(
      `${base}/vulnerability-alerts`,
      parseVulnerabilityAlerts,
      read,
    ),
  }
  const all = securityPostureFindings(expected, probes)
  return {
    advisories: all.filter(f => f.severity === 'advisory'),
    codeScanning: probes.codeScanning,
    expected,
    findings: all.filter(f => f.severity === 'finding'),
    owner: repo.owner,
    repo: repo.name,
  }
}

function sweep(repos: readonly KeelRepo[]): RepoPosture[] {
  const out: RepoPosture[] = []
  for (let i = 0, { length } = repos; i < length; i += 1) {
    const posture = auditRepo(repos[i]!)
    if (posture) {
      out.push(posture)
    }
  }
  return out
}

function initialSweep(
  repos: readonly KeelRepo[],
  config: { fixMode?: boolean | undefined },
): Promise<RepoPosture[]> {
  return config.fixMode
    ? Promise.resolve(sweep(repos))
    : sweepSecurityPostureReads(repos, auditRepo, gh)
}

// Apply one plan. Each call is idempotent, so a partially-converged repo is
// safe to re-run; the re-sweep, not this function's return, decides success.
function applyFix(plan: SecurityFixPlan): void {
  const base = `repos/${plan.owner}/${plan.repo}`
  const label = `  ${plan.repo}:`
  for (let i = 0, { length } = plan.refusals; i < length; i += 1) {
    logger.log(`${label} NOT fixed — ${plan.refusals[i]!}`)
  }
  if (plan.codeqlLanguages) {
    const body = JSON.stringify(defaultSetupPayload(plan.codeqlLanguages))
    const answer = gh(
      [
        'api',
        '-X',
        'PATCH',
        `${base}/code-scanning/default-setup`,
        '--input',
        '-',
      ],
      body,
    )
    logger.log(
      answer.ok
        ? `${label} code scanning configured — ${plan.codeqlLanguages.join(', ')}`
        : `${label} code-scanning PATCH failed`,
    )
  }
  if (plan.enableVulnerabilityAlerts) {
    const answer = gh(['api', '-X', 'PUT', `${base}/vulnerability-alerts`])
    logger.log(
      answer.ok
        ? `${label} vulnerability alerts enabled`
        : `${label} vulnerability-alerts PUT failed`,
    )
  }
  if (plan.disableAutomatedSecurityFixes) {
    // DELETE is the disable verb for this endpoint — there is no `{enabled:
    // false}` body to PUT.
    const answer = gh([
      'api',
      '-X',
      'DELETE',
      `${base}/automated-security-fixes`,
    ])
    logger.log(
      answer.ok
        ? `${label} automated-security-fixes disabled (alerts still flow)`
        : `${label} automated-security-fixes DELETE failed`,
    )
  }
  if (plan.enableSecretScanning) {
    const answer = gh(
      ['api', '-X', 'PATCH', base, '--input', '-'],
      JSON.stringify(secretScanningPayload()),
    )
    logger.log(
      answer.ok
        ? `${label} secret scanning + push protection enabled`
        : `${label} secret-scanning PATCH failed`,
    )
  }
}

function report(postures: readonly RepoPosture[]): number {
  let findingCount = 0
  for (let i = 0, { length } = postures; i < length; i += 1) {
    const posture = postures[i]!
    for (let j = 0, count = posture.advisories.length; j < count; j += 1) {
      logger.log(
        `  ${posture.repo}: advisory — ${posture.advisories[j]!.detail}`,
      )
    }
    for (let j = 0, count = posture.findings.length; j < count; j += 1) {
      const finding = posture.findings[j]!
      findingCount += 1
      logger.warn(`  ${posture.repo}: [${finding.rule}] ${finding.detail}`)
    }
  }
  return findingCount
}

async function auditSecurityPosture(): Promise<void> {
  const fixMode = process.argv.includes('--fix')
  const reposPath = keelReposPath(REPO_ROOT)
  if (!existsSync(reposPath)) {
    logger.log(
      'security-posture-matches-law: skipped (no keel-repos.json — fresh clone mid-bootstrap).',
    )
    return
  }
  let repos: KeelRepo[]
  try {
    repos = parseKeelRepos(readFileSync(reposPath, 'utf8'))
  } catch (e) {
    logger.warn(
      `security-posture-matches-law: skipped (could not read keel-repos.json — ${errorMessage(e)}).`,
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
        'security-posture-matches-law',
        selection.unmatched,
      ),
    )
    process.exitCode = 1
    return
  }
  repos = filterSettingsRepos(selection.selected, {
    requireAdmin: fixMode,
  }).selected
  if (repos.length === 0) {
    return
  }
  let postures = await initialSweep(repos, { fixMode })
  if (fixMode) {
    const plans = postures.map(planRepoFix).filter(p => !isNoOpFix(p))
    if (plans.length > 0) {
      logger.log(
        `security-posture-matches-law: applying the law to ${plans.length} repo(s)…`,
      )
      for (let i = 0, { length } = plans; i < length; i += 1) {
        applyFix(plans[i]!)
      }
      // Re-sweep so the verdict comes from GitHub's fresh answer, never from
      // the fixer's belief that it succeeded.
      postures = sweep(repos)
    }
  }
  const findingCount = report(postures)
  const { data } = settingsAuditResult()
  if (
    findingCount === 0 &&
    data &&
    typeof data === 'object' &&
    'status' in data &&
    data.status === 'pass'
  ) {
    logger.log(
      `security-posture-matches-law: OK — ${postures.length} repo(s) match the posture law.`,
    )
    return
  }
  if (findingCount === 0) {
    return
  }
  logger.warn(
    `security-posture-matches-law: ${findingCount} finding(s) across ${postures.length} repo(s). Remediate with: node scripts/vowen/check/security-posture-matches-law.mts --fix`,
  )
  if (MODE === 'strict') {
    process.exitCode = 1
  }
}

export async function main(): Promise<ScriptResult> {
  assertLocalSettingsUser()
  await auditSecurityPosture()
  return settingsAuditResult()
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'audits every keel repo GitHub security posture against the keel posture law',
  help: `Usage: node scripts/vowen/check/security-posture-matches-law.mts [flags]
  --fix          apply the posture law to drifted repos
  --repo <name>  limit the sweep to named repos (repeatable, comma-separable)`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
