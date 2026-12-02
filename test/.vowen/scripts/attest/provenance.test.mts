import assert from 'node:assert/strict'
import test from 'node:test'

import type { OidcClaims } from '../../../../.vowen/scripts/attest/claims.mts'
import {
  buildSlsaPredicate,
  GITHUB_BUILD_TYPE,
  SLSA_PREDICATE_V1_TYPE,
  workflowPathOf,
} from '../../../../.vowen/scripts/attest/provenance.mts'

test('workflowPathOf strips matching repo prefix and @ref suffix safely', () => {
  assert.equal(
    workflowPathOf(
      'octo/repo/.github/workflows/ci-gates.yml@refs/heads/main',
      'octo/repo',
    ),
    '.github/workflows/ci-gates.yml',
  )
  assert.equal(
    workflowPathOf('octo/repo/.github/workflows/ci-gates.yml', 'octo/repo'),
    '.github/workflows/ci-gates.yml',
  )
  assert.equal(
    workflowPathOf(
      'other/repo/.github/workflows/ci-gates.yml@refs/tags/v1',
      'octo/repo',
    ),
    'other/repo/.github/workflows/ci-gates.yml',
  )
  assert.equal(
    workflowPathOf('standalone/workflow.yml', 'octo/repo'),
    'standalone/workflow.yml',
  )
})

test('buildSlsaPredicate builds SLSA v1 provenance predicate from claims', () => {
  const claims: OidcClaims = {
    event_name: 'workflow_dispatch',
    job_workflow_ref:
      'octo/repo/.github/workflows/release.yml@refs/tags/v1.0.0',
    ref: 'refs/tags/v1.0.0',
    repository: 'octo/repo',
    repository_id: '111',
    repository_owner_id: '222',
    run_attempt: '2',
    run_id: '333',
    runner_environment: 'github-hosted',
    sha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
    workflow_ref: 'octo/repo/.github/workflows/release.yml@refs/tags/v1.0.0',
  }

  assert.deepEqual(buildSlsaPredicate(claims, 'https://github.com'), {
    params: {
      buildDefinition: {
        buildType: GITHUB_BUILD_TYPE,
        externalParameters: {
          workflow: {
            path: '.github/workflows/release.yml',
            ref: 'refs/tags/v1.0.0',
            repository: 'https://github.com/octo/repo',
          },
        },
        internalParameters: {
          github: {
            event_name: 'workflow_dispatch',
            repository_id: '111',
            repository_owner_id: '222',
            runner_environment: 'github-hosted',
          },
        },
        resolvedDependencies: [
          {
            digest: { gitCommit: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' },
            uri: 'git+https://github.com/octo/repo@refs/tags/v1.0.0',
          },
        ],
      },
      runDetails: {
        builder: {
          id: 'https://github.com/octo/repo/.github/workflows/release.yml@refs/tags/v1.0.0',
        },
        metadata: {
          invocationId:
            'https://github.com/octo/repo/actions/runs/333/attempts/2',
        },
      },
    },
    type: SLSA_PREDICATE_V1_TYPE,
  })
})
