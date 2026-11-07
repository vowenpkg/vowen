import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

export interface StagingPromotionFinding {
  code: string
  location: string
}

export interface StagingWorkflowSet {
  promotion: unknown
  gates: unknown
  publication: unknown
  otherWorkflows?: Record<string, unknown> | undefined
}

function record(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {}
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function expression(value: unknown): string {
  if (typeof value !== 'string') {
    return ''
  }
  const trimmed = value.trim()
  const content =
    trimmed.startsWith('${{') && trimmed.endsWith('}}')
      ? trimmed.slice(3, -2)
      : trimmed
  return content.replace(/\s+/g, ' ').trim()
}

function sameObject(
  actual: unknown,
  expected: Record<string, unknown>,
): boolean {
  const entries = Object.entries(record(actual))
  return (
    entries.length === Object.keys(expected).length &&
    entries.every(([key, value]) => value === expected[key])
  )
}

function hasExactItems(value: unknown, expected: string[]): boolean {
  const actual = array(value)
  return (
    actual.length === expected.length &&
    expected.every(item => actual.includes(item))
  )
}

interface StagingRequirement {
  condition: boolean
  code: string
  location: string
}

type StagingReporter = (requirement: StagingRequirement) => void

function analyzePromotionWorkflow(
  workflows: StagingWorkflowSet,
  requireCondition: StagingReporter,
): void {
  const promotion = record(workflows.promotion)
  const trigger = record(promotion['on'])
  const workflowRun = record(trigger['workflow_run'])
  requireCondition({
    condition:
      Object.keys(trigger).length === 1 &&
      hasExactItems(workflowRun['workflows'], ['ci: gates']) &&
      hasExactItems(workflowRun['types'], ['completed']),
    code: 'trusted-trigger',
    location: 'promotion.on',
  })
  requireCondition({
    condition: sameObject(promotion['permissions'], {}),
    code: 'minimal-permissions',
    location: 'promotion.permissions',
  })
  requireCondition({
    condition: sameObject(promotion['concurrency'], {
      group: 'keel-pack-promotion',
      'cancel-in-progress': false,
    }),
    code: 'serialized-promotion',
    location: 'promotion.concurrency',
  })
  const jobs = record(promotion['jobs'])
  requireCondition({
    condition: hasExactItems(Object.keys(jobs), ['promote']),
    code: 'single-promotion-job',
    location: 'promotion.jobs',
  })
  const job = record(jobs['promote'])
  const expectedCondition =
    "github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push' && startsWith(github.event.workflow_run.head_branch, 'staging/') && github.event.workflow_run.head_repository.full_name == github.repository"
  requireCondition({
    condition: expression(job['if']) === expectedCondition,
    code: 'successful-owned-staging',
    location: 'promotion.jobs.promote.if',
  })
  requireCondition({
    condition: sameObject(job['permissions'], {
      contents: 'read',
      actions: 'read',
      packages: 'read',
    }),
    code: 'minimal-permissions',
    location: 'promotion.jobs.promote.permissions',
  })
  requireCondition({
    condition:
      !job['continue-on-error'] &&
      !job['container'] &&
      !job['services'] &&
      !job['environment'],
    code: 'trusted-job',
    location: 'promotion.jobs.promote',
  })
  requireCondition({
    condition: job['runs-on'] === 'ubuntu-24.04',
    code: 'hosted-runner',
    location: 'promotion.jobs.promote.runs-on',
  })
  requireCondition({
    condition:
      !promotion['env'] &&
      !job['env'] &&
      !promotion['defaults'] &&
      !job['defaults'],
    code: 'no-inherited-overrides',
    location: 'promotion',
  })

  analyzePromotionSteps(job, requireCondition)
}

function analyzePromotionSteps(
  job: Record<string, unknown>,
  requireCondition: StagingReporter,
): void {
  const steps = array(job['steps']).map(record)
  requireCondition({
    condition:
      steps.length === 5 &&
      steps.every(
        (step, index) =>
          step['id'] ===
          ['bootstrap', 'setup', 'verify', 'release_token', 'promote'][index],
      ),
    code: 'verification-before-mint',
    location: 'promotion.jobs.promote.steps',
  })
  for (let i = 0, { length } = steps; i < length; i += 1) {
    const step = steps[i]!
    const allowed = [
      'name',
      'id',
      ...(step['id'] === 'bootstrap'
        ? ['run', 'shell', 'env']
        : step['id'] === 'release_token' || step['id'] === 'setup'
          ? ['uses', 'with']
          : ['run', 'env']),
    ]
    requireCondition({
      condition: Object.keys(step).every(key => allowed.includes(key)),
      code: 'step-surface',
      location: `promotion.steps.${String(step['id'])}`,
    })
    requireCondition({
      condition: !step['if'] && !step['continue-on-error'],
      code: 'unconditional-security-step',
      location: `promotion.steps.${String(step['id'])}`,
    })
  }
  const byId = Object.fromEntries(steps.map(step => [String(step['id']), step]))
  const bootstrap = record(byId['bootstrap'])
  const bootstrapEnvironment = record(bootstrap['env'])
  requireCondition({
    condition:
      bootstrapEnvironment['TRIGGER_REF'] === '${{ github.workflow_sha }}' &&
      !JSON.stringify(bootstrap).includes('head_sha'),
    code: 'trusted-checkout',
    location: 'promotion.steps.bootstrap',
  })
  const bootstrapRun =
    typeof bootstrap['run'] === 'string' ? bootstrap['run'] : ''
  requireCondition({
    condition:
      bootstrap['shell'] === 'bash' &&
      bootstrapRun.trim() ===
        [
          'set -euo pipefail',
          'git init -q',
          'git config --local advice.detachedHead false',
          'git remote add origin "${SERVER_URL}/${REPOSITORY}"',
          'AUTH_B64="$(printf \'x-access-token:%s\' "${GITHUB_TOKEN}" | base64 | tr -d \'\\n\')"',
          'export GIT_CONFIG_COUNT=1',
          'export GIT_CONFIG_KEY_0="http.${SERVER_URL}/.extraheader"',
          'export GIT_CONFIG_VALUE_0="AUTHORIZATION: basic ${AUTH_B64}"',
          'git fetch --no-tags --depth 1 origin "${TRIGGER_REF}"',
          'git checkout -q --detach FETCH_HEAD',
          'test "$(git rev-parse HEAD)" = "${TRIGGER_REF}"',
        ].join('\n'),
    code: 'trusted-checkout',
    location: 'promotion.steps.bootstrap.run',
  })
  requireCondition({
    condition: sameObject(bootstrapEnvironment, {
      GITHUB_TOKEN: '${{ github.token }}',
      SERVER_URL: '${{ github.server_url }}',
      REPOSITORY: '${{ github.repository }}',
      TRIGGER_REF: '${{ github.workflow_sha }}',
    }),
    code: 'bootstrap-inputs',
    location: 'promotion.steps.bootstrap.env',
  })
  const setup = record(byId['setup'])
  requireCondition({
    condition:
      setup['uses'] === './.github/actions/vowen/setup-and-install' &&
      sameObject(setup['with'], {
        checkout: 'false',
        'keel-api-token': '${{ secrets.KEEL_API_TOKEN_FOR_CLI_AND_SFW }}',
      }),
    code: 'trusted-install',
    location: 'promotion.steps.setup',
  })
  const verify = record(byId['verify'])
  requireCondition({
    condition:
      verify['run'] ===
        'pnpm run staging:verify --run-id "$SOURCE_CI_RUN" --json' &&
      sameObject(verify['env'], {
        GH_TOKEN: '${{ github.token }}',
        SOURCE_CI_RUN: '${{ github.event.workflow_run.id }}',
      }),
    code: 'verify-candidate',
    location: 'promotion.steps.verify',
  })
  const mint = record(byId['release_token'])
  requireCondition({
    condition:
      mint['uses'] === './.github/actions/vowen/github-release-app-token' &&
      sameObject(mint['with'], {
        'client-id':
          '${{ secrets.KEEL_RELEASE_CLIENT_ID || vars.KEEL_RELEASE_CLIENT_ID }}',
        'private-key': '${{ secrets.KEEL_RELEASE_APP_PRIVATE_KEY }}',
        owner: '${{ github.repository_owner }}',
        repositories: '${{ github.event.repository.name }}',
      }),
    code: 'release-app-only',
    location: 'promotion.steps.release_token',
  })
  const promote = record(byId['promote'])
  requireCondition({
    condition:
      promote['run'] ===
        'pnpm run staging:promote --run-id "$SOURCE_CI_RUN" --json' &&
      sameObject(promote['env'], {
        GH_TOKEN: '${{ github.token }}',
        SOURCE_CI_RUN: '${{ github.event.workflow_run.id }}',
        STAGING_RELEASE_TOKEN: '${{ steps.release_token.outputs.token }}',
        STAGING_RELEASE_APP_SLUG: '${{ steps.release_token.outputs.slug }}',
      }),
    code: 'exact-promotion-command',
    location: 'promotion.steps.promote',
  })
}

function analyzeStagingCi(
  workflows: StagingWorkflowSet,
  requireCondition: StagingReporter,
): void {
  const gates = record(workflows.gates)
  const gatesTrigger = record(gates['on'])
  requireCondition({
    condition: array(record(gatesTrigger['push'])['branches']).includes(
      'staging/**',
    ),
    code: 'staging-push-ci',
    location: 'gates.on.push',
  })
  const concurrency = record(gates['concurrency'])
  // Cancel-in-progress must cover PR and staging pushes; an extra clause
  // (e.g. also cancelling superseded default-branch runs) is fine on top.
  const cancelExpr = expression(concurrency['cancel-in-progress'])
  requireCondition({
    condition:
      concurrency['group'] === '${{ github.workflow }}-${{ github.ref }}' &&
      cancelExpr.includes("github.event_name == 'pull_request'") &&
      cancelExpr.includes("startsWith(github.ref, 'refs/heads/staging/')"),
    code: 'staging-latest-ci',
    location: 'gates.concurrency',
  })
  const gatesJobs = record(gates['jobs'])
  const coverage = record(gatesJobs['cover-shards'])
  requireCondition({
    condition:
      expression(coverage['if']) ===
      "github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' || startsWith(github.ref, 'refs/tags/') || startsWith(github.ref, 'refs/heads/staging/')",
    code: 'full-staging-coverage',
    location: 'gates.jobs.cover-shards.if',
  })
  const coverageSteps = array(coverage['steps']).map(record)
  requireCondition({
    condition: coverageSteps.some(
      step =>
        record(step['with'])['main-script'] ===
          'pnpm run ci:gates --stage=cover-shard --shard="$COVERAGE_SHARD/$COVERAGE_SHARD_COUNT"' &&
        !step['if'] &&
        !step['continue-on-error'],
    ),
    code: 'full-staging-tests',
    location: 'gates.jobs.cover-shards.steps',
  })
  const aggregate = record(gatesJobs['cover'])
  requireCondition({
    condition:
      hasExactItems(aggregate['needs'], ['cover-shards']) &&
      expression(aggregate['if']) ===
        "!cancelled() && needs.cover-shards.result != 'skipped'" &&
      !aggregate['continue-on-error'] &&
      !coverage['continue-on-error'],
    code: 'required-coverage-result',
    location: 'gates.jobs.cover',
  })
}

function analyzeStagingPublication(
  workflows: StagingWorkflowSet,
  requireCondition: StagingReporter,
): void {
  const publication = record(workflows.publication)
  const publicationTriggers = record(publication['on'])
  requireCondition({
    condition:
      !('push' in publicationTriggers) &&
      !('pull_request' in publicationTriggers),
    code: 'no-direct-branch-publication',
    location: 'publication.on',
  })
  const publicationJobs = record(publication['jobs'])
  const coordinator = record(publicationJobs['orchestrate'])
  const defaultBranchPublication =
    "github.event_name == 'workflow_run' && github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push' && github.event.workflow_run.head_branch == github.event.repository.default_branch && github.event.workflow_run.head_repository.full_name == github.repository"
  requireCondition({
    condition: [
      defaultBranchPublication,
      `github.event_name == 'schedule' || (${defaultBranchPublication})`,
    ].includes(expression(coordinator['if'])),
    code: 'default-branch-publication',
    location: 'publication.jobs.orchestrate.if',
  })
}

function analyzeOtherPromotionWorkflows(
  workflows: StagingWorkflowSet,
  requireCondition: StagingReporter,
): void {
  for (const [name, workflow] of Object.entries(
    workflows.otherWorkflows ?? {},
  )) {
    for (const [jobName, otherJob] of Object.entries(
      record(record(workflow)['jobs']),
    )) {
      const steps = array(record(otherJob)['steps']).map(record)
      for (let index = 0, { length } = steps; index < length; index += 1) {
        const step = steps[index]!
        const command = `${String(step['run'] ?? '')} ${String(record(step['with'])['main-script'] ?? '')}`
        requireCondition({
          condition:
            !command.includes('staging:promote') &&
            !command.includes('scripts/repo/staging/promote.mts'),
          code: 'canonical-promotion-entry',
          location: `${name}.jobs.${jobName}`,
        })
      }
    }
  }
}

export function analyzeStagingPromotion(
  workflows: StagingWorkflowSet,
): StagingPromotionFinding[] {
  const findings: StagingPromotionFinding[] = []
  function requireCondition(requirement: StagingRequirement): void {
    if (!requirement.condition) {
      findings.push({ code: requirement.code, location: requirement.location })
    }
  }
  analyzePromotionWorkflow(workflows, requireCondition)
  analyzeStagingCi(workflows, requireCondition)
  analyzeStagingPublication(workflows, requireCondition)
  analyzeOtherPromotionWorkflows(workflows, requireCondition)
  return findings
}
