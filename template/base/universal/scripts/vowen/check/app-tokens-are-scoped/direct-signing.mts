import { isDeepStrictEqual } from 'node:util'
import { isMap, isScalar, isSeq } from 'yaml'

import type { YAMLMap } from 'yaml'

const DEFAULT_BRANCH_CONDITION =
  "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)"
const RELEASE_CREDENTIALS = {
  APP_PRIVATE_KEY: '${{ secrets.KEEL_RELEASE_APP_PRIVATE_KEY }}',
  CLIENT_ID:
    '${{ secrets.KEEL_RELEASE_CLIENT_ID || vars.KEEL_RELEASE_CLIENT_ID }}',
}
const SIGNING_READ_ACTION = './.github/actions/repo/signing-read-token'
const ACTIONS_CREDENTIALS = {
  'client-id':
    '${{ secrets.KEEL_ACTIONS_CLIENT_ID || vars.KEEL_ACTIONS_CLIENT_ID }}',
  'private-key': '${{ secrets.KEEL_ACTIONS_APP_PRIVATE_KEY }}',
}
const RELEASE_ACTION_CREDENTIALS = {
  'client-id':
    '${{ secrets.KEEL_RELEASE_CLIENT_ID || vars.KEEL_RELEASE_CLIENT_ID }}',
  'private-key': '${{ secrets.KEEL_RELEASE_APP_PRIVATE_KEY }}',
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
        brokerSigningReadersValid(discover) &&
        (jobStep(discover, 'code-sign-reader') === node ||
          jobStep(discover, 'sockeye-reader') === node) &&
        signingReadActionInputs(
          node,
          node.get('id') === 'sockeye-reader' ? 'sockeye' : 'code-sign',
        )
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
    case '.github/workflows/verify-apple-signing.yml': {
      const proof = jobs.get('sockeye-proof')
      return (
        isMap(proof) &&
        jobStep(proof, 'sockeye-token') === node &&
        signingReadActionInputs(node, 'sockeye') &&
        sockeyeProofJobValid(root, jobs)
      )
    }
    default:
      return false
  }
}

function brokerSigningReadersValid(job: YAMLMap): boolean {
  const run = jobRunStep(job, 'pnpm run signing:broker')
  return (
    signingReadActionInputs(jobStep(job, 'code-sign-reader'), 'code-sign') &&
    signingReadActionInputs(jobStep(job, 'sockeye-reader'), 'sockeye') &&
    run !== undefined &&
    literalBindingsMatch(run.get('env'), {
      GH_TOKEN: '${{ github.token }}',
      SIGNING_DISPATCH_TOKEN: '${{ steps.dispatcher.outputs.token }}',
      SIGNING_DRAFT_READ_TOKEN_CODE_SIGN:
        '${{ steps.code-sign-draft-reader.outputs.token }}',
      SIGNING_DRAFT_READ_TOKEN_SOCKEYE:
        '${{ steps.sockeye-draft-reader.outputs.token }}',
      SIGNING_READ_TOKEN_CODE_SIGN:
        '${{ steps.code-sign-reader.outputs.token }}',
      SIGNING_READ_TOKEN_SOCKEYE: '${{ steps.sockeye-reader.outputs.token }}',
    }) &&
    jobStepBeforeRun(
      job,
      'code-sign-draft-reader',
      'pnpm run signing:broker',
    ) &&
    jobStepBeforeRun(job, 'sockeye-draft-reader', 'pnpm run signing:broker')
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
      const id = node.get('id')
      const repository =
        id === 'code-sign-draft-reader'
          ? 'code-sign'
          : id === 'sockeye-draft-reader'
            ? 'sockeye'
            : undefined
      return (
        isMap(discover) &&
        repository !== undefined &&
        jobStep(discover, String(id)) === node &&
        signingDraftTokenInputs(node, repository) &&
        brokerSigningReadersValid(discover) &&
        jobStepBeforeRun(discover, String(id), 'pnpm run signing:broker')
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
    case '.github/workflows/verify-apple-signing.yml': {
      const proof = jobs.get('sockeye-proof')
      return (
        isMap(proof) &&
        jobStep(proof, 'sockeye-draft-token') === node &&
        signingDraftTokenInputs(node, 'sockeye') &&
        sockeyeProofJobValid(root, jobs)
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

const SOCKEYE_PROOF_INPUTS = [
  'sockeye_producer_run_id',
  'sockeye_arm64_request_artifact_id',
  'sockeye_x64_request_artifact_id',
]
const SOCKEYE_PROOF_INPUT_ENV = {
  ARM64_REQUEST_ARTIFACT_ID: '${{ inputs.sockeye_arm64_request_artifact_id }}',
  PRODUCER_RUN_ID: '${{ inputs.sockeye_producer_run_id }}',
  X64_REQUEST_ARTIFACT_ID: '${{ inputs.sockeye_x64_request_artifact_id }}',
}
const SOCKEYE_PROOF_RUN = `set -euo pipefail
count=0
if [[ -n "\${PRODUCER_RUN_ID}" ]]; then count=$((count + 1)); fi
if [[ -n "\${ARM64_REQUEST_ARTIFACT_ID}" ]]; then count=$((count + 1)); fi
if [[ -n "\${X64_REQUEST_ARTIFACT_ID}" ]]; then count=$((count + 1)); fi
if [[ "\${count}" -eq 0 ]]; then
  printf 'enabled=false\\n' >> "\${GITHUB_OUTPUT}"
elif [[ "\${count}" -eq 3 ]]; then
  printf 'enabled=true\\n' >> "\${GITHUB_OUTPUT}"
else
  printf 'Provide the producer run ID and both request artifact IDs together.\\n' >&2
  exit 1
fi
`

function sockeyeProofInputsValid(root: YAMLMap): boolean {
  const trigger = root.get('on')
  const dispatch = isMap(trigger) ? trigger.get('workflow_dispatch') : undefined
  const inputs = isMap(dispatch) ? dispatch.get('inputs') : undefined
  if (!isMap(inputs) || inputs.items.length !== SOCKEYE_PROOF_INPUTS.length) {
    return false
  }
  return SOCKEYE_PROOF_INPUTS.every(name => {
    const input = inputs.get(name)
    return (
      isMap(input) &&
      input.get('required') === false &&
      input.get('type') === 'string' &&
      !input.has('default')
    )
  })
}

function sockeyeProofInputJobValid(jobs: YAMLMap): boolean {
  const job = jobs.get('sockeye-proof-inputs')
  if (!isMap(job) || job.has('if') || job.has('continue-on-error')) {
    return false
  }
  const output = job.get('outputs')
  const step = jobStep(job, 'inputs')
  return (
    job.get('runs-on') === 'ubuntu-24.04' &&
    literalBindingsMatch(job.get('permissions'), {}) &&
    isMap(output) &&
    literalBindingsMatch(output, {
      enabled: '${{ steps.inputs.outputs.enabled }}',
    }) &&
    step !== undefined &&
    !step.has('if') &&
    !step.has('continue-on-error') &&
    step.get('shell') === 'bash' &&
    literalBindingsMatch(step.get('env'), SOCKEYE_PROOF_INPUT_ENV) &&
    step.get('run') === SOCKEYE_PROOF_RUN
  )
}

function sockeyeProofJobPolicyValid(job: YAMLMap): boolean {
  if (
    job.get('if') !==
      `needs.sockeye-proof-inputs.outputs.enabled == 'true' && ${DEFAULT_BRANCH_CONDITION}` ||
    !isDeepStrictEqual(job.get('needs'), 'sockeye-proof-inputs') ||
    job.get('environment') !== 'apple-signing' ||
    job.get('runs-on') !== 'macos-26' ||
    job.has('continue-on-error') ||
    !literalBindingsMatch(job.get('permissions'), {
      actions: 'read',
      contents: 'read',
    })
  ) {
    return false
  }
  return true
}

function sockeyeProofTokenStepValid(token: unknown): boolean {
  return (
    isMap(token) &&
    token.get('id') === 'sockeye-token' &&
    signingReadActionInputs(token, 'sockeye')
  )
}

function sockeyeProofDraftTokenStepValid(token: unknown): boolean {
  return (
    isMap(token) &&
    token.get('id') === 'sockeye-draft-token' &&
    signingDraftTokenInputs(token, 'sockeye')
  )
}

function sockeyeProofVerifyStepValid(verify: unknown): boolean {
  return (
    isMap(verify) &&
    verify.get('name') === 'Verify sockeye apple signing proof' &&
    verify.get('run') === 'pnpm run signing:verify:sockeye' &&
    !verify.has('if') &&
    !verify.has('continue-on-error') &&
    literalBindingsMatch(verify.get('env'), {
      SIGNING_DRAFT_READ_TOKEN:
        '${{ steps.sockeye-draft-token.outputs.token }}',
      SIGNING_READ_TOKEN: '${{ steps.sockeye-token.outputs.token }}',
      SOCKEYE_PRODUCER_RUN_ID: '${{ inputs.sockeye_producer_run_id }}',
      SOCKEYE_ARM64_REQUEST_ARTIFACT_ID:
        '${{ inputs.sockeye_arm64_request_artifact_id }}',
      SOCKEYE_X64_REQUEST_ARTIFACT_ID:
        '${{ inputs.sockeye_x64_request_artifact_id }}',
      APPLE_DEVELOPER_ID_APPLICATION_CERTS_P12:
        '${{ secrets.APPLE_DEVELOPER_ID_APPLICATION_CERTS_P12 }}',
      APPLE_DEVELOPER_ID_APPLICATION_CERTS_P12_PASS:
        '${{ secrets.APPLE_DEVELOPER_ID_APPLICATION_CERTS_P12_PASS }}',
      APPLE_TEAM_ID: '${{ secrets.APPLE_TEAM_ID || vars.APPLE_TEAM_ID }}',
    })
  )
}

function sockeyeProofBootstrapStepsValid(steps: YAMLMap[]): boolean {
  const bootstrap = steps[0]
  const setup = steps[1]
  return (
    isMap(bootstrap) &&
    bootstrap.get('name') === 'Bootstrap trusted checkout' &&
    isMap(setup) &&
    setup.get('name') === 'Set up signing runtime' &&
    setup.get('uses') === './.github/actions/repo/setup-signing'
  )
}

function sockeyeProofStepsValid(job: YAMLMap): boolean {
  const steps = job.get('steps')
  if (!isSeq(steps) || steps.items.length !== 5) {
    return false
  }
  const typedSteps = steps.items.filter(isMap)
  return (
    typedSteps.length === 5 &&
    sockeyeProofBootstrapStepsValid(typedSteps) &&
    sockeyeProofTokenStepValid(typedSteps[2]) &&
    sockeyeProofDraftTokenStepValid(typedSteps[3]) &&
    sockeyeProofVerifyStepValid(typedSteps[4])
  )
}

function sockeyeProofJobValid(root: YAMLMap, jobs: YAMLMap): boolean {
  const job = jobs.get('sockeye-proof')
  return (
    isMap(job) &&
    literalBindingsMatch(job.get('permissions'), {
      actions: 'read',
      contents: 'read',
    }) &&
    sockeyeProofJobPolicyValid(job) &&
    sockeyeProofStepsValid(job) &&
    sockeyeProofInputsValid(root) &&
    sockeyeProofInputJobValid(jobs)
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
    brokerSigningReadersValid(producer) &&
    run !== undefined &&
    minterMatches(node, 'keel', '{"contents":"write"}')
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
      'umask 077\nGITHUB_OUTPUT="$INSPECTION_OUTPUT" node template/base/universal/.github/actions/vowen/github-release-app-token/mint-app-installation-token.mjs\ncat "$INSPECTION_OUTPUT"\n' &&
    literalBindingsMatch(node.get('env'), {
      APP_PRIVATE_KEY: `\${{ secrets.KEEL_${prefix}_APP_PRIVATE_KEY }}`,
      CLIENT_ID: `\${{ secrets.KEEL_${prefix}_CLIENT_ID || vars.KEEL_${prefix}_CLIENT_ID }}`,
      OWNER: 'example-org',
      REPOSITORIES: 'keel',
      PERMISSIONS: '{}',
      INSPECT_PERMISSIONS: '1',
      INSPECTION_OUTPUT: `\${{ runner.temp }}/app-${role}-permissions.json`,
    })
  )
}
