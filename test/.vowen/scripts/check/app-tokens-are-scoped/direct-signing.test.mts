import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseDocument } from 'yaml'

import {
  isAppPermissionInspection,
  isDirectSigningMinter,
  isSigningDraftReadTokenCall,
  isSigningReadActionCall,
} from '../../../../../.vowen/scripts/check/app-tokens-are-scoped/direct-signing.mts'

import type { YAMLMap, YAMLSeq } from 'yaml'

function parseYamlMap(source: string): YAMLMap {
  return parseDocument(source).contents as YAMLMap
}

function getJobStep(root: YAMLMap, jobName: string, index: number): YAMLMap {
  const jobs = root.get('jobs', true) as YAMLMap
  const job = jobs.get(jobName, true) as YAMLMap
  const steps = job.get('steps', true) as YAMLSeq
  return steps.items[index] as YAMLMap
}

function getRunsStep(root: YAMLMap, index: number): YAMLMap {
  const runs = root.get('runs', true) as YAMLMap
  const steps = runs.get('steps', true) as YAMLSeq
  return steps.items[index] as YAMLMap
}

const REQUEST_APPLE_SIGNING_YAML = `
jobs:
  discover:
    if: github.ref == format('refs/heads/{0}', github.event.repository.default_branch) && !inputs.inspect_permissions
    steps:
      - id: code-sign-draft-reader
        uses: ./.github/actions/vowen/github-release-app-token
        with:
          client-id: \${{ secrets.VOWEN_RELEASE_CLIENT_ID || vars.VOWEN_RELEASE_CLIENT_ID }}
          private-key: \${{ secrets.VOWEN_RELEASE_APP_PRIVATE_KEY }}
          owner: example-org
          repositories: code-sign
      - id: code-sign-reader
        uses: ./.github/actions/repo/signing-read-token
        with:
          client-id: \${{ secrets.VOWEN_ACTIONS_CLIENT_ID || vars.VOWEN_ACTIONS_CLIENT_ID }}
          private-key: \${{ secrets.VOWEN_ACTIONS_APP_PRIVATE_KEY }}
          repository: code-sign
      - id: dispatcher
        shell: bash
        run: node .github/actions/vowen/github-release-app-token/mint-app-installation-token.mts
        env:
          APP_PRIVATE_KEY: \${{ secrets.VOWEN_RELEASE_APP_PRIVATE_KEY }}
          CLIENT_ID: \${{ secrets.VOWEN_RELEASE_CLIENT_ID || vars.VOWEN_RELEASE_CLIENT_ID }}
          OWNER: example-org
          REPOSITORIES: vowen
          PERMISSIONS: '{"contents":"write"}'
          GITHUB_ACTION_PATH: \${{ github.workspace }}/.github/actions/vowen/github-release-app-token
      - run: pnpm run signing:broker
        env:
          GH_TOKEN: \${{ github.token }}
          SIGNING_DISPATCH_TOKEN: \${{ steps.dispatcher.outputs.token }}
          SIGNING_DRAFT_READ_TOKEN_CODE_SIGN: \${{ steps.code-sign-draft-reader.outputs.token }}
          SIGNING_READ_TOKEN_CODE_SIGN: \${{ steps.code-sign-reader.outputs.token }}
  inspect:
    if: github.event_name == 'workflow_dispatch' && inputs.inspect_permissions && github.ref == format('refs/heads/{0}', github.event.repository.default_branch)
    steps:
      - id: inspect-pr
        shell: bash
        run: |
          umask 077
          GITHUB_OUTPUT="$INSPECTION_OUTPUT" node template/base/universal/.github/actions/vowen/github-release-app-token/mint-app-installation-token.mts
          cat "$INSPECTION_OUTPUT"
        env:
          APP_PRIVATE_KEY: \${{ secrets.VOWEN_PR_APP_PRIVATE_KEY }}
          CLIENT_ID: \${{ secrets.VOWEN_PR_CLIENT_ID || vars.VOWEN_PR_CLIENT_ID }}
          OWNER: example-org
          REPOSITORIES: vowen
          PERMISSIONS: '{}'
          INSPECT_PERMISSIONS: '1'
          INSPECTION_OUTPUT: \${{ runner.temp }}/app-pr-permissions.json
      - id: inspect-release
        shell: bash
        run: |
          umask 077
          GITHUB_OUTPUT="$INSPECTION_OUTPUT" node template/base/universal/.github/actions/vowen/github-release-app-token/mint-app-installation-token.mts
          cat "$INSPECTION_OUTPUT"
        env:
          APP_PRIVATE_KEY: \${{ secrets.VOWEN_RELEASE_APP_PRIVATE_KEY }}
          CLIENT_ID: \${{ secrets.VOWEN_RELEASE_CLIENT_ID || vars.VOWEN_RELEASE_CLIENT_ID }}
          OWNER: example-org
          REPOSITORIES: vowen
          PERMISSIONS: '{}'
          INSPECT_PERMISSIONS: '1'
          INSPECTION_OUTPUT: \${{ runner.temp }}/app-release-permissions.json
`

const SIGN_APPLE_ARTIFACT_YAML = `
jobs:
  validate:
    if: github.ref == format('refs/heads/{0}', github.event.repository.default_branch)
    outputs:
      repository: \${{ steps.validate.outputs.repository }}
    steps:
      - id: reader-repository
        run: pnpm run signing:resolve-reader
        env:
          REQUEST_REPOSITORY: \${{ inputs.request_repository || github.event.client_payload.request.repository }}
      - id: draft-reader
        uses: ./.github/actions/vowen/github-release-app-token
        with:
          client-id: \${{ secrets.VOWEN_RELEASE_CLIENT_ID || vars.VOWEN_RELEASE_CLIENT_ID }}
          private-key: \${{ secrets.VOWEN_RELEASE_APP_PRIVATE_KEY }}
          owner: example-org
          repositories: \${{ steps.reader-repository.outputs.repository }}
      - id: reader
        uses: ./.github/actions/repo/signing-read-token
        with:
          client-id: \${{ secrets.VOWEN_ACTIONS_CLIENT_ID || vars.VOWEN_ACTIONS_CLIENT_ID }}
          private-key: \${{ secrets.VOWEN_ACTIONS_APP_PRIVATE_KEY }}
          repository: \${{ steps.reader-repository.outputs.repository }}
      - id: validate
        run: pnpm run signing:validate
        env:
          GH_TOKEN: \${{ github.token }}
          SIGNING_DRAFT_READ_TOKEN: \${{ steps.draft-reader.outputs.token }}
          SIGNING_READ_TOKEN: \${{ steps.reader.outputs.token }}
          REQUEST_REPOSITORY: \${{ inputs.request_repository || github.event.client_payload.request.repository }}
          REQUEST_RUN_ID: \${{ inputs.request_run_id || github.event.client_payload.request.producerRunId }}
          REQUEST_ARTIFACT_ID: \${{ inputs.request_artifact_id || github.event.client_payload.requestArtifactId }}
  sign:
    needs: validate
    environment: apple-signing
    steps:
      - id: reader
        uses: ./.github/actions/repo/signing-read-token
        with:
          client-id: \${{ secrets.VOWEN_ACTIONS_CLIENT_ID || vars.VOWEN_ACTIONS_CLIENT_ID }}
          private-key: \${{ secrets.VOWEN_ACTIONS_APP_PRIVATE_KEY }}
          repository: \${{ needs.validate.outputs.repository }}
      - id: delivery
        shell: bash
        run: node .github/actions/vowen/github-release-app-token/mint-app-installation-token.mts
        env:
          APP_PRIVATE_KEY: \${{ secrets.VOWEN_RELEASE_APP_PRIVATE_KEY }}
          CLIENT_ID: \${{ secrets.VOWEN_RELEASE_CLIENT_ID || vars.VOWEN_RELEASE_CLIENT_ID }}
          OWNER: example-org
          REPOSITORIES: \${{ needs.validate.outputs.repository }}
          PERMISSIONS: '{"contents":"write"}'
          GITHUB_ACTION_PATH: \${{ github.workspace }}/.github/actions/vowen/github-release-app-token
      - run: pnpm run signing:sign
        env:
          APPLE_DEVELOPER_ID_APPLICATION_CERTS_P12: \${{ secrets.APPLE_DEVELOPER_ID_APPLICATION_CERTS_P12 }}
          APPLE_DEVELOPER_ID_APPLICATION_CERTS_P12_PASS: \${{ secrets.APPLE_DEVELOPER_ID_APPLICATION_CERTS_P12_PASS }}
          APPLE_TEAM_ID: \${{ secrets.APPLE_TEAM_ID || vars.APPLE_TEAM_ID }}
          SIGNING_DELIVERY_TOKEN: \${{ steps.delivery.outputs.token }}
          SIGNING_READ_TOKEN: \${{ steps.reader.outputs.token }}
          SIGNING_REQUEST_REFERENCE: \${{ needs.validate.outputs.reference }}
`

const SIGNING_SOURCE_ACTION_YAML = `
runs:
  using: composite
  steps:
    - id: source
      shell: bash
      run: node .github/actions/vowen/github-payload-app-token/mint-app-installation-token.mts
      env:
        APP_PRIVATE_KEY: \${{ inputs.private-key }}
        CLIENT_ID: \${{ inputs.client-id }}
        OWNER: example-org
        REPOSITORIES: code-sign
        PERMISSIONS: '{"contents":"read"}'
        GITHUB_ACTION_PATH: \${{ github.workspace }}/.github/actions/vowen/github-payload-app-token
`

const SIGNING_READ_ACTION_YAML = `
inputs:
  client-id:
    required: true
  private-key:
    required: true
  repository:
    required: true
outputs:
  token:
    value: \${{ steps.reader.outputs.token }}
runs:
  using: composite
  steps:
    - id: reader
      shell: bash
      run: node .github/actions/vowen/github-payload-app-token/mint-app-installation-token.mts
      env:
        APP_PRIVATE_KEY: \${{ inputs.private-key }}
        CLIENT_ID: \${{ inputs.client-id }}
        OWNER: example-org
        REPOSITORIES: \${{ inputs.repository }}
        PERMISSIONS: '{"actions":"read","contents":"read"}'
        GITHUB_ACTION_PATH: \${{ github.workspace }}/.github/actions/vowen/github-payload-app-token
`

describe('app-tokens-are-scoped direct-signing', () => {
  it('validates signing-read-token action calls across workflows', () => {
    const reqDoc = parseYamlMap(REQUEST_APPLE_SIGNING_YAML)
    const reqReader = getJobStep(reqDoc, 'discover', 1)
    assert.equal(
      isSigningReadActionCall(
        reqDoc,
        reqReader,
        '.github/workflows/request-apple-signing.yml',
      ),
      true,
    )

    const signDoc = parseYamlMap(SIGN_APPLE_ARTIFACT_YAML)
    const validateReader = getJobStep(signDoc, 'validate', 2)
    const signReader = getJobStep(signDoc, 'sign', 0)
    assert.equal(
      isSigningReadActionCall(
        signDoc,
        validateReader,
        '.github/workflows/sign-apple-artifact.yml',
      ),
      true,
    )
    assert.equal(
      isSigningReadActionCall(
        signDoc,
        signReader,
        '.github/workflows/sign-apple-artifact.yml',
      ),
      true,
    )

    assert.equal(
      isSigningReadActionCall(
        null,
        reqReader,
        '.github/workflows/request-apple-signing.yml',
      ),
      false,
    )
    assert.equal(
      isSigningReadActionCall(
        parseYamlMap('name: no-jobs'),
        reqReader,
        '.github/workflows/request-apple-signing.yml',
      ),
      false,
    )
    assert.equal(
      isSigningReadActionCall(reqDoc, reqReader, '.github/workflows/other.yml'),
      false,
    )

    const badValidate = parseYamlMap(SIGN_APPLE_ARTIFACT_YAML)
    const validateJob = (badValidate.get('jobs', true) as YAMLMap).get(
      'validate',
      true,
    ) as YAMLMap
    validateJob.set('continue-on-error', true)
    assert.equal(
      isSigningReadActionCall(
        badValidate,
        getJobStep(badValidate, 'validate', 2),
        '.github/workflows/sign-apple-artifact.yml',
      ),
      false,
    )
  })

  it('validates signing draft read token calls and ordering', () => {
    const reqDoc = parseYamlMap(REQUEST_APPLE_SIGNING_YAML)
    const reqDraftReader = getJobStep(reqDoc, 'discover', 0)
    assert.equal(
      isSigningDraftReadTokenCall(
        reqDoc,
        reqDraftReader,
        '.github/workflows/request-apple-signing.yml',
      ),
      true,
    )

    const signDoc = parseYamlMap(SIGN_APPLE_ARTIFACT_YAML)
    const signDraftReader = getJobStep(signDoc, 'validate', 1)
    assert.equal(
      isSigningDraftReadTokenCall(
        signDoc,
        signDraftReader,
        '.github/workflows/sign-apple-artifact.yml',
      ),
      true,
    )

    assert.equal(
      isSigningDraftReadTokenCall(
        null,
        reqDraftReader,
        '.github/workflows/request-apple-signing.yml',
      ),
      false,
    )
    assert.equal(
      isSigningDraftReadTokenCall(
        parseYamlMap('jobs: []'),
        reqDraftReader,
        '.github/workflows/request-apple-signing.yml',
      ),
      false,
    )
    assert.equal(
      isSigningDraftReadTokenCall(
        reqDoc,
        reqDraftReader,
        '.github/workflows/other.yml',
      ),
      false,
    )

    const reordered = parseYamlMap(SIGN_APPLE_ARTIFACT_YAML)
    const validateSteps = (
      (reordered.get('jobs', true) as YAMLMap).get('validate', true) as YAMLMap
    ).get('steps', true) as YAMLSeq
    const tmp = validateSteps.items[1]
    validateSteps.items[1] = validateSteps.items[0]
    validateSteps.items[0] = tmp
    assert.equal(
      isSigningDraftReadTokenCall(
        reordered,
        validateSteps.items[0] as YAMLMap,
        '.github/workflows/sign-apple-artifact.yml',
      ),
      false,
    )
  })

  it('validates direct signing minter steps across actions and workflows', () => {
    const sourceDoc = parseYamlMap(SIGNING_SOURCE_ACTION_YAML)
    assert.equal(
      isDirectSigningMinter(
        sourceDoc,
        getRunsStep(sourceDoc, 0),
        '.github/actions/repo/signing-source-token/action.yml',
      ),
      true,
    )

    const readDoc = parseYamlMap(SIGNING_READ_ACTION_YAML)
    assert.equal(
      isDirectSigningMinter(
        readDoc,
        getRunsStep(readDoc, 0),
        '.github/actions/repo/signing-read-token/action.yml',
      ),
      true,
    )

    const reqDoc = parseYamlMap(REQUEST_APPLE_SIGNING_YAML)
    assert.equal(
      isDirectSigningMinter(
        reqDoc,
        getJobStep(reqDoc, 'discover', 2),
        '.github/workflows/request-apple-signing.yml',
      ),
      true,
    )

    const signDoc = parseYamlMap(SIGN_APPLE_ARTIFACT_YAML)
    assert.equal(
      isDirectSigningMinter(
        signDoc,
        getJobStep(signDoc, 'sign', 1),
        '.github/workflows/sign-apple-artifact.yml',
      ),
      true,
    )

    assert.equal(
      isDirectSigningMinter(
        'not-a-map',
        getRunsStep(sourceDoc, 0),
        '.github/actions/repo/signing-source-token/action.yml',
      ),
      false,
    )
    assert.equal(
      isDirectSigningMinter(
        sourceDoc,
        getRunsStep(sourceDoc, 0),
        '.github/actions/repo/unknown/action.yml',
      ),
      false,
    )
    assert.equal(
      isDirectSigningMinter(
        parseYamlMap('name: missing-jobs'),
        getJobStep(reqDoc, 'discover', 2),
        '.github/workflows/request-apple-signing.yml',
      ),
      false,
    )
    assert.equal(
      isDirectSigningMinter(
        parseYamlMap('name: missing-jobs'),
        getJobStep(signDoc, 'sign', 1),
        '.github/workflows/sign-apple-artifact.yml',
      ),
      false,
    )

    const badReq = parseYamlMap(REQUEST_APPLE_SIGNING_YAML)
    const discover = (badReq.get('jobs', true) as YAMLMap).get(
      'discover',
      true,
    ) as YAMLMap
    discover.set('continue-on-error', true)
    assert.equal(
      isDirectSigningMinter(
        badReq,
        getJobStep(badReq, 'discover', 2),
        '.github/workflows/request-apple-signing.yml',
      ),
      false,
    )

    const badValidate = parseYamlMap(SIGN_APPLE_ARTIFACT_YAML)
    const validate = (badValidate.get('jobs', true) as YAMLMap).get(
      'validate',
      true,
    ) as YAMLMap
    validate.set('if', 'true')
    assert.equal(
      isDirectSigningMinter(
        badValidate,
        getJobStep(badValidate, 'sign', 1),
        '.github/workflows/sign-apple-artifact.yml',
      ),
      false,
    )
  })

  it('rejects malformed steps, bindings, and non-sequence step lists', () => {
    const nonSeqSteps = parseYamlMap(`
jobs:
  discover:
    if: github.ref == format('refs/heads/{0}', github.event.repository.default_branch) && !inputs.inspect_permissions
    steps: not-a-seq
`)
    const dummyNode = parseYamlMap('id: dispatcher')
    assert.equal(
      isDirectSigningMinter(
        nonSeqSteps,
        dummyNode,
        '.github/workflows/request-apple-signing.yml',
      ),
      false,
    )

    const badEnvScalar = parseYamlMap(REQUEST_APPLE_SIGNING_YAML)
    const dispatcherEnv = getJobStep(badEnvScalar, 'discover', 2).get(
      'env',
      true,
    ) as YAMLMap
    dispatcherEnv.set('OWNER', { nested: 'value' })
    assert.equal(
      isDirectSigningMinter(
        badEnvScalar,
        getJobStep(badEnvScalar, 'discover', 2),
        '.github/workflows/request-apple-signing.yml',
      ),
      false,
    )

    const badRunNonSeq = parseYamlMap(REQUEST_APPLE_SIGNING_YAML)
    const brokerStep = getJobStep(badRunNonSeq, 'discover', 3)
    brokerStep.set('run', 'echo other')
    assert.equal(
      isSigningReadActionCall(
        badRunNonSeq,
        getJobStep(badRunNonSeq, 'discover', 1),
        '.github/workflows/request-apple-signing.yml',
      ),
      false,
    )

    const noStepsReadAction = parseYamlMap(`
jobs:
  discover:
    steps: invalid
`)
    assert.equal(
      isSigningReadActionCall(
        noStepsReadAction,
        dummyNode,
        '.github/workflows/request-apple-signing.yml',
      ),
      false,
    )

    const badValidateSteps = parseYamlMap(SIGN_APPLE_ARTIFACT_YAML)
    const validateJob = (badValidateSteps.get('jobs', true) as YAMLMap).get(
      'validate',
      true,
    ) as YAMLMap
    validateJob.set('steps', 'invalid')
    assert.equal(
      isSigningDraftReadTokenCall(
        badValidateSteps,
        dummyNode,
        '.github/workflows/sign-apple-artifact.yml',
      ),
      false,
    )
  })

  it('validates app permission inspection steps', () => {
    const reqDoc = parseYamlMap(REQUEST_APPLE_SIGNING_YAML)
    const inspectPr = getJobStep(reqDoc, 'inspect', 0)
    const inspectRelease = getJobStep(reqDoc, 'inspect', 1)

    assert.equal(
      isAppPermissionInspection(
        reqDoc,
        inspectPr,
        '.github/workflows/request-apple-signing.yml',
      ),
      true,
    )
    assert.equal(
      isAppPermissionInspection(
        reqDoc,
        inspectRelease,
        '.github/workflows/request-apple-signing.yml',
      ),
      true,
    )

    assert.equal(
      isAppPermissionInspection(
        reqDoc,
        inspectPr,
        '.github/workflows/other.yml',
      ),
      false,
    )
    assert.equal(
      isAppPermissionInspection(
        'not-a-map',
        inspectPr,
        '.github/workflows/request-apple-signing.yml',
      ),
      false,
    )

    const badInspectJob = parseYamlMap(REQUEST_APPLE_SIGNING_YAML)
    const inspectJob = (badInspectJob.get('jobs', true) as YAMLMap).get(
      'inspect',
      true,
    ) as YAMLMap
    inspectJob.set('continue-on-error', true)
    assert.equal(
      isAppPermissionInspection(
        badInspectJob,
        getJobStep(badInspectJob, 'inspect', 0),
        '.github/workflows/request-apple-signing.yml',
      ),
      false,
    )

    const unknownStep = parseYamlMap('id: inspect-other')
    assert.equal(
      isAppPermissionInspection(
        reqDoc,
        unknownStep,
        '.github/workflows/request-apple-signing.yml',
      ),
      false,
    )

    const badStepIf = parseYamlMap(REQUEST_APPLE_SIGNING_YAML)
    const prStep = getJobStep(badStepIf, 'inspect', 0)
    prStep.set('if', 'always()')
    assert.equal(
      isAppPermissionInspection(
        badStepIf,
        prStep,
        '.github/workflows/request-apple-signing.yml',
      ),
      false,
    )
  })
})
