import { isDeepStrictEqual } from 'node:util'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { parseDocument } from 'yaml'
import { hostedRunnerLabel } from '../github/runner-images.mts'

export const CODEQL_ACTION_SHA = 'cdf488f595d80d6e07e03d4674febd5ab45fa938'
export const CODEQL_ACTION_VERSION = 'v4.37.9'
export const CODEQL_WORKFLOW_PATH = '.github/workflows/scan-codeql.yml'
export const CODEQL_CANCEL_IN_PROGRESS_CONDITION =
  "${{ github.event_name == 'pull_request' || github.ref != format('refs/heads/{0}', github.event.repository.default_branch) }}"
export const CODEQL_PUSH_CONDITION =
  "github.event_name != 'push' || github.ref == format('refs/heads/{0}', github.event.repository.default_branch) || github.ref_protected"

export function isApprovedCodeqlAction(ref: string): boolean {
  return ['init', 'analyze', 'upload-sarif'].some(
    action => ref === `github/codeql-action/${action}@${CODEQL_ACTION_SHA}`,
  )
}

function record(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {}
}

function yamlValue(source: string): unknown {
  const document = parseDocument(source)
  if (document.errors.length) {
    return undefined
  }
  return document.toJS({ maxAliasCount: 0 })
}

function sameKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return isDeepStrictEqual(Object.keys(value).toSorted(), keys.toSorted())
}

function requiredStep(value: unknown): Record<string, unknown> {
  const step = record(value)
  return step['if'] === undefined && step['continue-on-error'] === undefined
    ? step
    : {}
}

function analysisStepsValid(steps: unknown[]): boolean {
  const init = requiredStep(steps[1])
  const build = record(steps[2])
  const analyze = requiredStep(steps[3])
  const swiftBuild = '.github/actions/repo/codeql-swift-build/run.sh'
  const swiftCondition = `matrix.language == 'swift' && hashFiles('${swiftBuild}') != ''`
  const inputs = record(init['with'])
  return (
    steps.length === 4 &&
    sameKeys(build, ['name', 'if', 'shell', 'run']) &&
    build['if'] === swiftCondition &&
    build['shell'] === 'bash' &&
    build['run'] === `bash ${swiftBuild}` &&
    init['uses'] === `github/codeql-action/init@${CODEQL_ACTION_SHA}` &&
    sameKeys(init, ['name', 'uses', 'with']) &&
    sameKeys(inputs, [
      'languages',
      'build-mode',
      'dependency-caching',
      'tools',
      'config',
    ]) &&
    inputs['languages'] === '${{ matrix.language }}' &&
    inputs['build-mode'] ===
      `\${{ ${swiftCondition} && 'manual' || matrix.build-mode }}` &&
    inputs['dependency-caching'] === true &&
    inputs['tools'] === 'linked' &&
    typeof inputs['config'] === 'string' &&
    isDeepStrictEqual(yamlValue(inputs['config']), {
      'threat-models': ['remote'],
    }) &&
    analyze['uses'] === `github/codeql-action/analyze@${CODEQL_ACTION_SHA}` &&
    sameKeys(analyze, ['name', 'uses', 'with']) &&
    isDeepStrictEqual(analyze['with'], {
      category: '/language:${{ matrix.language }}',
      upload: 'always',
    })
  )
}

export const CODEQL_CHECKOUT_SCRIPT = [
  'set -euo pipefail',
  '[[ "${TRIGGER_SHA}" =~ ^[0-9a-f]{40}$ ]] || exit 1',
  'git init -q',
  'git remote remove origin 2>/dev/null || true',
  'git remote add origin "${SERVER_URL}/${REPOSITORY}"',
  'AUTH_B64="$(printf \'x-access-token:%s\' "${GITHUB_TOKEN}" | base64 | tr -d \'\\n\')"',
  'export GIT_CONFIG_COUNT=1',
  'export GIT_CONFIG_KEY_0="http.${SERVER_URL}/.extraheader"',
  'export GIT_CONFIG_VALUE_0="AUTHORIZATION: basic ${AUTH_B64}"',
  'git fetch --no-tags --depth=1 origin "${TRIGGER_SHA}"',
  'git checkout -q --detach FETCH_HEAD',
].join('\n')

export const CODEQL_PLAN_SCRIPT =
  "set -euo pipefail\nnode --input-type=module <<'NODE'\nimport { execFileSync } from 'node:child_process'\nimport { appendFileSync } from 'node:fs'\nimport { planCodeqlMatrix } from './.github/actions/vowen/_shared/codeql-languages.mjs'\nconst paths = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\\0')\nappendFileSync(process.env.GITHUB_OUTPUT, `matrix=${JSON.stringify(planCodeqlMatrix(paths))}\\n`)\nNODE"

function checkoutStepValid(value: unknown): boolean {
  const step = requiredStep(value)
  return (
    sameKeys(step, ['name', 'shell', 'env', 'run']) &&
    step['shell'] === 'bash' &&
    isDeepStrictEqual(step['env'], {
      GITHUB_TOKEN: '${{ github.token }}',
      SERVER_URL: '${{ github.server_url }}',
      REPOSITORY: '${{ github.repository }}',
      TRIGGER_SHA: '${{ github.sha }}',
    }) &&
    typeof step['run'] === 'string' &&
    step['run'].trim() === CODEQL_CHECKOUT_SCRIPT
  )
}

function triggersValid(value: unknown): boolean {
  const triggers = record(value)
  return (
    sameKeys(triggers, [
      'push',
      'pull_request',
      'schedule',
      'workflow_dispatch',
    ]) &&
    isDeepStrictEqual(triggers['push'], { branches: ['**'] }) &&
    triggers['pull_request'] === null &&
    triggers['workflow_dispatch'] === null &&
    isDeepStrictEqual(triggers['schedule'], [{ cron: '37 3 * * 1' }])
  )
}

function jobShapeValid(
  workflow: Record<string, unknown>,
  jobs: Record<string, unknown>,
  job: Record<string, unknown>,
): boolean {
  return (
    sameKeys(jobs, ['plan', 'analyze']) &&
    sameKeys(workflow, [
      'name',
      'run-name',
      'on',
      'permissions',
      'concurrency',
      'jobs',
    ]) &&
    sameKeys(job, [
      'name',
      'needs',
      'runs-on',
      'timeout-minutes',
      'permissions',
      'strategy',
      'steps',
    ]) &&
    job['needs'] === 'plan' &&
    job['runs-on'] === '${{ matrix.runner }}' &&
    job['timeout-minutes'] === 45
  )
}

function planJobValid(value: unknown): boolean {
  const job = record(value)
  const steps = Array.isArray(job['steps']) ? job['steps'] : []
  const plan = requiredStep(steps[1])
  return (
    sameKeys(job, [
      'cache-mode',
      'name',
      'if',
      'runs-on',
      'timeout-minutes',
      'outputs',
      'steps',
    ]) &&
    job['cache-mode'] === 'none' &&
    job['if'] === CODEQL_PUSH_CONDITION &&
    job['runs-on'] === hostedRunnerLabel('linux-x64') &&
    job['timeout-minutes'] === 5 &&
    isDeepStrictEqual(job['outputs'], {
      matrix: '${{ steps.languages.outputs.matrix }}',
    }) &&
    steps.length === 2 &&
    checkoutStepValid(steps[0]) &&
    sameKeys(plan, ['name', 'id', 'shell', 'run']) &&
    plan['id'] === 'languages' &&
    plan['shell'] === 'bash' &&
    typeof plan['run'] === 'string' &&
    plan['run'].trim() === CODEQL_PLAN_SCRIPT
  )
}

export function codeqlWorkflowProblems(
  source: string,
  languages: readonly string[],
): string[] {
  let workflow: Record<string, unknown>
  try {
    workflow = record(yamlValue(source))
  } catch {
    return ['CodeQL workflow YAML is invalid']
  }
  const problems: string[] = []
  const jobs = record(workflow['jobs'])
  const job = record(jobs['analyze'])
  const strategy = record(job['strategy'])
  const steps = Array.isArray(job['steps']) ? job['steps'] : []
  if (!triggersValid(workflow['on'])) {
    problems.push(
      'CodeQL must scan pushes, pull requests, weekly schedules and dispatches',
    )
  }
  if (
    !isDeepStrictEqual(workflow['concurrency'], {
      group: '${{ github.workflow }}-${{ github.ref }}',
      'cancel-in-progress': CODEQL_CANCEL_IN_PROGRESS_CONDITION,
    })
  ) {
    problems.push(
      'CodeQL must preserve active default-branch analysis and cancel superseded branch analysis',
    )
  }
  if (!jobShapeValid(workflow, jobs, job) || !planJobValid(jobs['plan'])) {
    problems.push(
      'CodeQL analysis must remain mandatory on the standard runner',
    )
  }
  if (
    !languages.length ||
    !isDeepStrictEqual(strategy, {
      'fail-fast': false,
      matrix: '${{ fromJSON(needs.plan.outputs.matrix) }}',
    })
  ) {
    problems.push('CodeQL must analyze every required language independently')
  }
  if (
    !isDeepStrictEqual(workflow['permissions'], { contents: 'read' }) ||
    !isDeepStrictEqual(job['permissions'], {
      actions: 'read',
      contents: 'read',
      'security-events': 'write',
    })
  ) {
    problems.push(
      'CodeQL requires only content reads, action reads and security result uploads',
    )
  }
  if (!checkoutStepValid(steps[0]) || !analysisStepsValid(steps)) {
    problems.push(
      `CodeQL requires the event revision, approved ${CODEQL_ACTION_VERSION} action pin, default queries, remote threat model and complete result uploads`,
    )
  }
  return problems
}
