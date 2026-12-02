import { isDeepStrictEqual } from 'node:util'
import { isMap, isScalar, isSeq } from 'yaml'

import type { YAMLMap } from 'yaml'

const DEFAULT_BRANCH_CONDITION =
  "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)"
const RELEASE_CREDENTIALS = {
  APP_PRIVATE_KEY: '${{ secrets.VOWEN_RELEASE_APP_PRIVATE_KEY }}',
  CLIENT_ID:
    '${{ secrets.VOWEN_RELEASE_CLIENT_ID || vars.VOWEN_RELEASE_CLIENT_ID }}',
}
const SIGNING_READ_ACTION = './.github/actions/repo/signing-read-token'
const ACTIONS_CREDENTIALS = {
  'client-id':
    '${{ secrets.VOWEN_ACTIONS_CLIENT_ID || vars.VOWEN_ACTIONS_CLIENT_ID }}',
  'private-key': '${{ secrets.VOWEN_ACTIONS_APP_PRIVATE_KEY }}',
}
const RELEASE_ACTION_CREDENTIALS = {
  'client-id':
    '${{ secrets.VOWEN_RELEASE_CLIENT_ID || vars.VOWEN_RELEASE_CLIENT_ID }}',
  'private-key': '${{ secrets.VOWEN_RELEASE_APP_PRIVATE_KEY }}',
  owner: 'example-org',
}
const SIGNING_DRAFT_TOKEN_ACTION =
  './.github/actions/vowen/github-release-app-token'

function literalBindingsMatch(
  value: unknown,
  expected: Record<string, string>,
): boolean {
  return (
    isMap(value) &&
    value.items.length === Object.keys(expected).length &&
    value.items.every(
      pair =>
        isScalar(pair.key) &&
        isScalar(pair.value) &&
        typeof pair.key.value === 'string' &&
        Object.hasOwn(expected, pair.key.value) &&
        expected[pair.key.value] === pair.value.value,
    )
  )
}

function minterMatches(
  node: YAMLMap,
  repositories: string,
  permissions: string,
  source = false,
  payload = source,
): boolean {
  const action = `.github/actions/vowen/github-${payload ? 'payload' : 'release'}-app-token`
  return (
    node.get('shell') === 'bash' &&
    !node.has('if') &&
    !node.has('continue-on-error') &&
    node.get('run') === `node ${action}/mint-app-installation-token.mjs` &&
    literalBindingsMatch(node.get('env'), {
      ...(source
        ? {
            APP_PRIVATE_KEY: '${{ inputs.private-key }}',
            CLIENT_ID: '${{ inputs.client-id }}',
          }
        : RELEASE_CREDENTIALS),
      OWNER: 'example-org',
      REPOSITORIES: repositories,
      PERMISSIONS: permissions,
      GITHUB_ACTION_PATH: `\${{ github.workspace }}/${action}`,
    })
  )
}

function jobStep(job: unknown, id: string): YAMLMap | undefined {
  const steps = isMap(job) ? job.get('steps') : undefined
  if (!isSeq(steps)) {
    return undefined
  }
  const matches = steps.items.filter(
    step => isMap(step) && step.get('id') === id,
  )
  return matches.length === 1 && isMap(matches[0]) ? matches[0] : undefined
}

function jobRunStep(job: unknown, command: string): YAMLMap | undefined {
  const steps = isMap(job) ? job.get('steps') : undefined
  if (!isSeq(steps)) {
    return undefined
  }
  const matches = steps.items.filter(
    step => isMap(step) && step.get('run') === command,
  )
  return matches.length === 1 && isMap(matches[0]) ? matches[0] : undefined
}

function jobStepBefore(
  job: unknown,
  firstId: string,
  secondId: string,
): boolean {
  const steps = isMap(job) ? job.get('steps') : undefined
  if (!isSeq(steps)) {
    return false
  }
  const first = jobStep(job, firstId)
  const second = jobStep(job, secondId)
  return (
    first !== undefined &&
    second !== undefined &&
    steps.items.indexOf(first) < steps.items.indexOf(second)
  )
}

function jobStepBeforeRun(
  job: unknown,
  firstId: string,
  command: string,
): boolean {
  const steps = isMap(job) ? job.get('steps') : undefined
  const first = jobStep(job, firstId)
  const second = jobRunStep(job, command)
  return (
    isSeq(steps) &&
    first !== undefined &&
    second !== undefined &&
    steps.items.indexOf(first) < steps.items.indexOf(second)
  )
}

function signingReadActionInputs(
  node: YAMLMap | undefined,
  repository: string,
): boolean {
  return (
    node !== undefined &&
    node.get('uses') === SIGNING_READ_ACTION &&
    !node.has('if') &&
    !node.has('continue-on-error') &&
    literalBindingsMatch(node.get('with'), {
      ...ACTIONS_CREDENTIALS,
      repository,
    })
  )
}

export function isSigningReadActionCall(
  root: unknown,
  node: YAMLMap,
  relativePath: string,
): boolean {
  if (!isMap(root)) {
    return false
  }
  const jobs = root.get('jobs')
  if (!isMap(jobs)) {
    return false
  }
  switch (relativePath) {
    case '.github/workflows/request-apple-signing.yml': {
      const discover = jobs.get('discover')
      return (
        isMap(discover) &&
        codeSignReaderValid(discover) &&
        jobStep(discover, 'code-sign-reader') === node &&
        signingReadActionInputs(node, 'code-sign')
      )
    }
    case '.github/workflows/sign-apple-artifact.yml': {
      const validate = jobs.get('validate')
      const sign = jobs.get('sign')
      return (
        (isMap(validate) &&
          jobStep(validate, 'reader') === node &&
          signingReadActionInputs(
            node,
            '${{ steps.reader-repository.outputs.repository }}',
          ) &&
          validationBound(validate)) ||
        (isMap(sign) &&
          jobStep(sign, 'reader') === node &&
          signingReadActionInputs(
            node,
            '${{ needs.validate.outputs.repository }}',
          ))
      )
    }
    default:
      return false
  }
}

function codeSignReaderValid(job: YAMLMap): boolean {
  const run = jobRunStep(job, 'pnpm run signing:broker')
  return (
    signingReadActionInputs(jobStep(job, 'code-sign-reader'), 'code-sign') &&
    run !== undefined &&
    literalBindingsMatch(run.get('env'), {
      GH_TOKEN: '${{ github.token }}',
      SIGNING_DISPATCH_TOKEN: '${{ steps.dispatcher.outputs.token }}',
      SIGNING_DRAFT_READ_TOKEN_CODE_SIGN:
        '${{ steps.code-sign-draft-reader.outputs.token }}',
      SIGNING_READ_TOKEN_CODE_SIGN:
        '${{ steps.code-sign-reader.outputs.token }}',
    }) &&
    jobStepBeforeRun(job, 'code-sign-draft-reader', 'pnpm run signing:broker')
  )
}

function signingDraftTokenInputs(node: YAMLMap, repository: string): boolean {
  return (
    node.get('uses') === SIGNING_DRAFT_TOKEN_ACTION &&
    !node.has('if') &&
    !node.has('continue-on-error') &&
    literalBindingsMatch(node.get('with'), {
      ...RELEASE_ACTION_CREDENTIALS,
      repositories: repository,
    })
  )
}

export function isSigningDraftReadTokenCall(
  root: unknown,
  node: YAMLMap,
  relativePath: string,
): boolean {
  if (!isMap(root) || node.get('uses') !== SIGNING_DRAFT_TOKEN_ACTION) {
    return false
  }
  const jobs = root.get('jobs')
  if (!isMap(jobs)) {
    return false
  }
  switch (relativePath) {
    case '.github/workflows/request-apple-signing.yml': {
      const discover = jobs.get('discover')
      return (
        isMap(discover) &&
        jobStep(discover, 'code-sign-draft-reader') === node &&
        signingDraftTokenInputs(node, 'code-sign') &&
        codeSignReaderValid(discover) &&
        jobStepBeforeRun(
          discover,
          'code-sign-draft-reader',
          'pnpm run signing:broker',
        )
      )
    }
    case '.github/workflows/sign-apple-artifact.yml': {
      const validate = jobs.get('validate')
      return (
        isMap(validate) &&
        jobStep(validate, 'draft-reader') === node &&
        signingDraftTokenInputs(
          node,
          '${{ steps.reader-repository.outputs.repository }}',
        ) &&
        validationBound(validate) &&
        jobStepBefore(validate, 'reader-repository', 'draft-reader') &&
        jobStepBefore(validate, 'draft-reader', 'validate')
      )
    }
    default:
      return false
  }
}

function signingReaderRepositoryResolverBound(job: YAMLMap): boolean {
  const resolver = jobRunStep(job, 'pnpm run signing:resolve-reader')
  const readers = jobStep(job, 'reader')
  const readerInputs = readers?.get('with')
  return (
    resolver !== undefined &&
    resolver.get('id') === 'reader-repository' &&
    !resolver.has('if') &&
    !resolver.has('continue-on-error') &&
    literalBindingsMatch(resolver.get('env'), {
      REQUEST_REPOSITORY:
        '${{ inputs.request_repository || github.event.client_payload.request.repository }}',
    }) &&
    readers !== undefined &&
    isMap(readerInputs) &&
    readerInputs.get('repository') ===
      '${{ steps.reader-repository.outputs.repository }}'
  )
}

function signingReadActionMinter(root: YAMLMap, node: YAMLMap): boolean {
  const inputs = root.get('inputs')
  const runs = root.get('runs')
  const outputs = root.get('outputs')
  return (
    isMap(inputs) &&
    inputs.items.length === 3 &&
    ['client-id', 'private-key', 'repository'].every(name => {
      const input = inputs.get(name)
      return (
        isMap(input) && input.get('required') === true && !input.has('default')
      )
    }) &&
    !inputs.has('permissions') &&
    isMap(outputs) &&
    isMap(outputs.get('token')) &&
    isMap(runs) &&
    runs.get('using') === 'composite' &&
    jobStep(runs, 'reader') === node &&
    minterMatches(
      node,
      '${{ inputs.repository }}',
      '{"actions":"read","contents":"read"}',
      true,
    )
  )
}

function validationBound(job: unknown): boolean {
  if (
    !isMap(job) ||
    job.get('if') !== DEFAULT_BRANCH_CONDITION ||
    job.has('continue-on-error')
  ) {
    return false
  }
  const outputs = job.get('outputs')
  const validate = jobStep(job, 'validate')
  return (
    isMap(outputs) &&
    outputs.get('repository') === '${{ steps.validate.outputs.repository }}' &&
    signingReaderRepositoryResolverBound(job) &&
    validate !== undefined &&
    !validate.has('if') &&
    !validate.has('continue-on-error') &&
    validate.get('run') === 'pnpm run signing:validate' &&
    literalBindingsMatch(validate.get('env'), {
      GH_TOKEN: '${{ github.token }}',
      SIGNING_DRAFT_READ_TOKEN: '${{ steps.draft-reader.outputs.token }}',
      SIGNING_READ_TOKEN: '${{ steps.reader.outputs.token }}',
      REQUEST_REPOSITORY:
        '${{ inputs.request_repository || github.event.client_payload.request.repository }}',
      REQUEST_RUN_ID:
        '${{ inputs.request_run_id || github.event.client_payload.request.producerRunId }}',
      REQUEST_ARTIFACT_ID:
        '${{ inputs.request_artifact_id || github.event.client_payload.requestArtifactId }}',
    })
  )
}

function signingRunBound(job: unknown): boolean {
  const run = jobRunStep(job, 'pnpm run signing:sign')
  return (
    run !== undefined &&
    !run.has('if') &&
    !run.has('continue-on-error') &&
    literalBindingsMatch(run.get('env'), {
      APPLE_DEVELOPER_ID_APPLICATION_CERTS_P12:
        '${{ secrets.APPLE_DEVELOPER_ID_APPLICATION_CERTS_P12 }}',
      APPLE_DEVELOPER_ID_APPLICATION_CERTS_P12_PASS:
        '${{ secrets.APPLE_DEVELOPER_ID_APPLICATION_CERTS_P12_PASS }}',
      APPLE_TEAM_ID: '${{ secrets.APPLE_TEAM_ID || vars.APPLE_TEAM_ID }}',
      SIGNING_DELIVERY_TOKEN: '${{ steps.delivery.outputs.token }}',
      SIGNING_READ_TOKEN: '${{ steps.reader.outputs.token }}',
      SIGNING_REQUEST_REFERENCE: '${{ needs.validate.outputs.reference }}',
    })
  )
}

function directSigningSourceMinter(root: YAMLMap, node: YAMLMap): boolean {
  const runs = root.get('runs')
  return (
    isMap(runs) &&
    runs.get('using') === 'composite' &&
    jobStep(runs, 'source') === node &&
    minterMatches(node, 'code-sign', '{"contents":"read"}', true)
  )
}

function directSigningRequestMinter(root: YAMLMap, node: YAMLMap): boolean {
  const jobs = root.get('jobs')
  if (!isMap(jobs)) {
    return false
  }
  const producer = jobs.get('discover')
  if (
    !isMap(producer) ||
    producer.get('if') !==
      `${DEFAULT_BRANCH_CONDITION} && !inputs.inspect_permissions` ||
    producer.has('continue-on-error')
  ) {
    return false
  }
  const run = jobRunStep(producer, 'pnpm run signing:broker')
  return (
    jobStep(producer, 'dispatcher') === node &&
    codeSignReaderValid(producer) &&
    run !== undefined &&
    minterMatches(node, 'vowen', '{"contents":"write"}')
  )
}

function directSigningDeliveryMinter(root: YAMLMap, node: YAMLMap): boolean {
  const jobs = root.get('jobs')
  if (!isMap(jobs)) {
    return false
  }
  const producer = jobs.get('validate')
  if (
    !isMap(producer) ||
    producer.get('if') !== DEFAULT_BRANCH_CONDITION ||
    producer.has('continue-on-error')
  ) {
    return false
  }
  const sign = jobs.get('sign')
  return (
    isMap(sign) &&
    isDeepStrictEqual(sign.get('needs'), 'validate') &&
    sign.get('environment') === 'apple-signing' &&
    !sign.has('if') &&
    !sign.has('continue-on-error') &&
    jobStep(sign, 'delivery') === node &&
    validationBound(producer) &&
    signingReadActionInputs(
      jobStep(sign, 'reader'),
      '${{ needs.validate.outputs.repository }}',
    ) &&
    signingRunBound(sign) &&
    minterMatches(
      node,
      '${{ needs.validate.outputs.repository }}',
      '{"contents":"write"}',
    )
  )
}

export function isDirectSigningMinter(
  root: unknown,
  node: YAMLMap,
  relativePath: string,
): boolean {
  if (!isMap(root)) {
    return false
  }
  switch (relativePath) {
    case '.github/actions/repo/signing-source-token/action.yml':
      return directSigningSourceMinter(root, node)
    case '.github/actions/repo/signing-read-token/action.yml':
      return signingReadActionMinter(root, node)
    case '.github/workflows/request-apple-signing.yml':
      return directSigningRequestMinter(root, node)
    case '.github/workflows/sign-apple-artifact.yml':
      return directSigningDeliveryMinter(root, node)
    default:
      return false
  }
}

export function isAppPermissionInspection(
  root: unknown,
  node: YAMLMap,
  relativePath: string,
): boolean {
  if (
    relativePath !== '.github/workflows/request-apple-signing.yml' ||
    !isMap(root)
  ) {
    return false
  }
  const jobs = root.get('jobs')
  const job = isMap(jobs) ? jobs.get('inspect') : undefined
  if (
    !isMap(job) ||
    job.get('if') !==
      `github.event_name == 'workflow_dispatch' && inputs.inspect_permissions && ${DEFAULT_BRANCH_CONDITION}` ||
    job.has('continue-on-error')
  ) {
    return false
  }
  const role =
    node.get('id') === 'inspect-pr'
      ? 'pr'
      : node.get('id') === 'inspect-release'
        ? 'release'
        : undefined
  if (
    !role ||
    jobStep(job, `inspect-${role}`) !== node ||
    node.get('shell') !== 'bash' ||
    node.has('if') ||
    node.has('continue-on-error')
  ) {
    return false
  }
  const prefix = role.toUpperCase()
  return (
    node.get('run') ===
      'umask 077\nGITHUB_OUTPUT="$INSPECTION_OUTPUT" node template/base/universal/.github/actions/vowen/github-release-app-token/mint-app-installation-token.mts\ncat "$INSPECTION_OUTPUT"\n' &&
    literalBindingsMatch(node.get('env'), {
      APP_PRIVATE_KEY: `\${{ secrets.VOWEN_${prefix}_APP_PRIVATE_KEY }}`,
      CLIENT_ID: `\${{ secrets.VOWEN_${prefix}_CLIENT_ID || vars.VOWEN_${prefix}_CLIENT_ID }}`,
      OWNER: 'example-org',
      REPOSITORIES: 'vowen',
      PERMISSIONS: '{}',
      INSPECT_PERMISSIONS: '1',
      INSPECTION_OUTPUT: `\${{ runner.temp }}/app-${role}-permissions.json`,
    })
  )
}
