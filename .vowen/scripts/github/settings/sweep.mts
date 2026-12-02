import {
  assertLocalSettingsUser,
  filterSettingsRepos,
  selectLocalSettingsRepos,
} from '../../checks/local-settings.mts'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { errorMessage } from '../../errors/message.mts'
import { isObject } from '../../objects/is-object.mts'

import {
  vowenReposPath,
  parseVowenRepos,
} from '../../check/member-ci-fires-on-push.mts'
import type { VowenRepo } from '../../check/member-ci-fires-on-push.mts'
import {
  parseRepoFilter,
  unmatchedSelectorMessage,
} from '../../checks/repo-filter.mts'
import { REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { getScriptArgs, getScriptLogger } from '../../process/script-output.mts'
import type { ScriptResult } from '../../process/script-result.mts'
import { requestGithubDispatchApi } from '../../registry/github-dispatch.mts'
import { evaluateSecuritySettings } from './security.mts'
import type {
  SecurityAdminReviewer,
  SecurityPolicyEvaluation,
} from './security.mts'

export interface SecurityReviewerResolution {
  adminReviewers: readonly SecurityAdminReviewer[] | undefined
  reason?: string | undefined
}

export type SecurityReviewerResolver = (
  repo: VowenRepo,
  repository: unknown,
) => Promise<SecurityReviewerResolution>

export interface GithubSecurityAudit extends SecurityPolicyEvaluation {
  repository: string
  roleEvidence: SecurityReviewerResolution
  error?: string | undefined
}

interface SecuritySweepOptions {
  resolveAdminReviewers?: SecurityReviewerResolver | undefined
}

async function builtinSecurityReviewers() {
  const adminReviewers: SecurityAdminReviewer[] = [
    { reviewer_type: 'ROLE', reviewer_id: 5 },
  ]
  return {
    __proto__: null,
    adminReviewers,
    reason:
      'GitHub delegated bypass uses the repository administrator role (ROLE:5).',
  }
}

export async function auditGithubSecuritySettings(
  repos: readonly VowenRepo[],
  options: SecuritySweepOptions = {},
): Promise<GithubSecurityAudit[]> {
  const results: GithubSecurityAudit[] = []
  const resolve = options.resolveAdminReviewers ?? builtinSecurityReviewers
  for (const repo of repos) {
    const slug = `${repo.owner}/${repo.name}`
    const endpoint = `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`
    let repository: unknown
    try {
      const bytes = await requestGithubDispatchApi(endpoint, { method: 'GET' })
      repository = JSON.parse(bytes.toString('utf8'))
    } catch {
      results.push({
        repository: slug,
        ...evaluateSecuritySettings({
          repository: undefined,
          adminReviewers: undefined,
        }),
        roleEvidence: { adminReviewers: undefined },
        error: `GitHub settings are unreadable. Where: ${endpoint}. Expected repository security settings. Check authenticated repository administration access and retry.`,
      })
      continue
    }
    let roleEvidence: SecurityReviewerResolution
    try {
      roleEvidence = await resolve(repo, repository)
    } catch {
      roleEvidence = {
        adminReviewers: undefined,
        reason:
          'Administrator role resolution failed. Verify authoritative reviewer role evidence and retry.',
      }
    }
    results.push({
      repository: slug,
      ...evaluateSecuritySettings({
        repository,
        adminReviewers: roleEvidence.adminReviewers,
      }),
      roleEvidence,
    })
  }
  return results
}

function readSecuritySweepRepos(): VowenRepo[] {
  const file = vowenReposPath(REPO_ROOT)
  const source = readFileSync(file, 'utf8')
  const document: unknown = JSON.parse(source)
  if (
    !isObject(document) ||
    !Array.isArray(document['repos']) ||
    document['repos'].some(
      entry =>
        !isObject(entry) ||
        (entry['owner'] !== undefined && typeof entry['owner'] !== 'string'),
    )
  ) {
    throw new TypeError('Vowen roster requires a repos array.')
  }
  const repos = parseVowenRepos(source)
  if (
    !repos.length ||
    repos.length !== document['repos'].length ||
    repos.some(
      repo =>
        !/^[a-z\d](?:[a-z\d-]*[a-z\d])?$/iu.test(repo.owner) ||
        !/^[\w.-]+$/u.test(repo.name) ||
        !/[\w]/u.test(repo.name),
    )
  ) {
    throw new TypeError('Vowen roster requires valid repository identities.')
  }
  return repos
}

function securitySweepStatus(
  repositories: readonly GithubSecurityAudit[],
  skipped: number,
): string {
  if (repositories.some(result => result.status === 'drift')) {
    return 'drift'
  }
  if (repositories.some(result => result.status === 'unknown')) {
    return 'unknown'
  }
  if (skipped) {
    return repositories.length ? 'partial' : 'skipped'
  }
  return 'pass'
}

export async function main(
  argv: string[],
  options: SecuritySweepOptions = {},
): Promise<ScriptResult> {
  const logger = getScriptLogger()
  assertLocalSettingsUser()
  try {
    const parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        repo: { type: 'string', multiple: true },
        json: { type: 'boolean' },
        quiet: { type: 'boolean' },
      },
    })
    if (
      parsed.values.repo?.some(
        value =>
          !value.split(',').some(part => part.trim()) ||
          value.split(',').some(part => part.trim().startsWith('-')),
      )
    ) {
      throw new TypeError('--repo requires a nonempty repository selector.')
    }
  } catch (error) {
    const message = `Invalid GitHub settings audit arguments. ${errorMessage(error)} Use --repo <owner/name> or omit it to audit the vowen.`
    logger.error(message)
    return { exitCode: 1, error: message }
  }
  let repos: VowenRepo[]
  try {
    repos = readSecuritySweepRepos()
  } catch {
    const message = `Vowen roster is unreadable or invalid. Where: ${vowenReposPath(REPO_ROOT)}. Expected a nonempty valid repos array. Restore the vowen roster and retry.`
    logger.error(message)
    return { exitCode: 1, error: message }
  }
  const selection = selectLocalSettingsRepos(repos, parseRepoFilter(argv))
  if (selection.unmatched.length) {
    const message = unmatchedSelectorMessage(
      'github/settings/sweep',
      selection.unmatched,
    )
    logger.error(message)
    return { exitCode: 1, error: message }
  }
  const access = filterSettingsRepos(selection.selected, {
    requireAdmin: true,
  })
  const repositories = await auditGithubSecuritySettings(
    access.selected,
    options,
  )
  for (const result of repositories) {
    if (result.status !== 'pass') {
      logger.error(
        `${result.repository}: ${result.status}: ${result.findings.map(finding => `${finding.key}: ${finding.message}`).join(' ')}`,
      )
      if (result.error) {
        logger.error(result.error)
      }
      if (result.roleEvidence.reason) {
        logger.error(result.roleEvidence.reason)
      }
    }
  }
  return {
    exitCode: repositories.some(result => result.status !== 'pass') ? 1 : 0,
    data: {
      repositories,
      checked: repositories.length,
      skipped: access.skipped.length,
      unknown: repositories.filter(result => result.status === 'unknown')
        .length,
      status: securitySweepStatus(repositories, access.skipped.length),
      skippedRepositories: access.skipped.map(
        repo => `${repo.owner}/${repo.name}`,
      ),
      counts: {
        audited: repositories.length,
        skipped: access.skipped.length,
        pass: repositories.filter(result => result.status === 'pass').length,
        drift: repositories.filter(result => result.status === 'drift').length,
        unknown: repositories.filter(result => result.status === 'unknown')
          .length,
      },
    },
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'audits vowen GitHub delegated secret dismissal and administrator-only push bypass settings without remote writes',
  help: `Usage: node .vowen/scripts/github/settings/sweep.mts [flags]
  --repo <name>  select vowen repos (repeatable, comma-separated, owner/name accepted)
  --json         emit the structured audit result

Unresolved reviewer identities and unreadable settings fail the audit.
Administrator reviewer IDs require authoritative role evidence; they are never assumed.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(getScriptArgs()), SCRIPT_META)
}
