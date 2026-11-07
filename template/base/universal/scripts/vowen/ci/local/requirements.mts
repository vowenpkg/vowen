import {
  CI_CREDENTIAL_ORGANIZATION,
  CI_SECRET_CREDENTIALS,
} from '../../github/ci/catalog.mts'
import { requestedWorkflowCredentials } from './credential-contract.mts'

export function describeLocalCiRequirements(
  workflow: string,
  workflowText: string,
) {
  const contract = requestedWorkflowCredentials(workflowText)
  return {
    __proto__: null,
    workflow,
    scope: 'selected-workflow-declarations',
    prerequisites: [
      {
        name: 'gh',
        required: true,
        source: 'authenticated gh CLI for --github-token',
      },
      { name: 'docker', required: true, source: 'Docker daemon' },
      {
        name: 'run-local-ci',
        required: true,
        source: 'workspace installation',
      },
      {
        name: 'sockeye',
        required: false,
        requiredFor: 'broker mode',
        source: 'PATH or KEEL_SOCKEYE_BIN',
      },
    ],
    secrets: contract.secrets.map(name => ({
      ...describeDeclaredCiSecret(name),
      __proto__: null,
      name,
      sources:
        name === 'GITHUB_TOKEN'
          ? [{ kind: 'github-cli', reference: '--github-token (gh auth)' }]
          : [
              { kind: 'environment', reference: name },
              { kind: 'sockeye', reference: name },
            ],
    })),
    variables: contract.variables.map(name => ({
      __proto__: null,
      name,
      sources: [{ kind: 'argument', reference: `--var ${name}=<value>` }],
    })),
  }
}

function describeDeclaredCiSecret(name: string): {
  __proto__?: null | undefined
  purpose?: string | undefined
  declaredOrganization?: string | undefined
} {
  const declared = CI_SECRET_CREDENTIALS.find(secret => secret.name === name)
  return declared
    ? {
        __proto__: null,
        purpose: declared.purpose,
        declaredOrganization: CI_CREDENTIAL_ORGANIZATION,
      }
    : { __proto__: null }
}
