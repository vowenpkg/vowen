import { readFileSync } from 'node:fs'
import path from 'node:path'

import { CI_VARIABLE_FALLBACK_NAMES } from '../../github/ci/catalog.mts'
import { CI_CREDENTIAL_DEFINITIONS } from '../../auth/catalog.mts'
import { readFnoxCredential } from '../../auth/fnox-store.mts'
import { currentLocalPrincipal } from '../../auth/identity.mts'
import { readCredentialProfile } from '../../auth/profile.mts'
import { credentialRequests } from '../../auth/request.mts'
import { requestedWorkflowCredentials } from './credential-contract.mts'

export async function loadLocalCiFnoxCredentials(config: {
  readonly root: string
  readonly workflow: string
  readonly environment: Readonly<Record<string, string | undefined>>
}): Promise<Record<string, string>> {
  const workflow = path.resolve(config.root, config.workflow)
  const contract = requestedWorkflowCredentials(readFileSync(workflow, 'utf8'))
  const definitions = contract.secrets.flatMap(name => {
    if (name === 'GITHUB_TOKEN' || CI_VARIABLE_FALLBACK_NAMES.includes(name)) {
      return []
    }
    const definition = CI_CREDENTIAL_DEFINITIONS.find(
      candidate => candidate.environment?.name === name,
    )
    if (!definition) {
      throw new Error(
        `Credential definition is unavailable. Where: ${name}. Saw an undeclared workflow secret. Fix: declare its credential in the CI catalog before Local CI use.`,
      )
    }
    return [definition.definitionId]
  })
  if (definitions.length === 0)
    return Object.create(null) as Record<string, string>

  const profile = await readCredentialProfile()
  if (!profile) {
    throw new Error(
      'Credential profile is missing. Where: Local CI. Saw no local setup. Fix: run setup:credentials before Local CI.',
    )
  }
  const requests = credentialRequests(
    definitions,
    profile,
    currentLocalPrincipal(),
  )
  const credentials: Record<string, string> = Object.create(null)
  for (const request of requests) {
    const value =
      config.environment[request.environment] ??
      (request.record.binding.storage === 'fnox'
        ? readFnoxCredential(request.record.bindingId)
        : undefined)
    if (!value) {
      throw new Error(
        `Credential is unavailable. Where: ${request.environment}. Saw no value in Fnox or the environment. Fix: run setup:credentials and store the selected value with Fnox.`,
      )
    }
    credentials[request.environment] = value
  }
  return credentials
}
