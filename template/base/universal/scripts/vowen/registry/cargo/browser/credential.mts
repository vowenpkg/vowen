import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { cargoTokenProblem, resolveCratesToken } from '../placeholder.mts'
import { readPublishableCargoPackages } from '../shared.mts'
import { listGitHubConfigs } from '../trusted-publisher.mts'
import { normalizeCratesCredentialNames } from './store.mts'

export interface CratesCredentialInspectionDependencies {
  crates: typeof readPublishableCargoPackages
  resolve: typeof resolveCratesToken
  list: typeof listGitHubConfigs
}

export async function inspectCratesBrowserCredential(
  root: string,
  dependencies: CratesCredentialInspectionDependencies = {
    crates: readPublishableCargoPackages,
    resolve: resolveCratesToken,
    list: listGitHubConfigs,
  },
): Promise<{ state: 'authenticated' | 'required'; crates: readonly string[] }> {
  const crates = normalizeCratesCredentialNames(
    (await dependencies.crates(root)).map(crate => crate.name),
  )
  const token = await dependencies.resolve()
  if (!token) {
    return { state: 'required', crates }
  }
  if (cargoTokenProblem(token)) {
    throw Object.assign(
      new Error(
        'Crates credential is invalid. Where: existing credential. Saw a malformed token; wanted a current crates token. Fix: remove the malformed credential and retry browser authentication.',
      ),
      { code: 'CRATES_CREDENTIAL_INVALID' },
    )
  }
  try {
    for (const crate of crates) {
      await dependencies.list(crate, token)
    }
  } catch (error) {
    const failure = error as {
      code?: unknown | undefined
      status?: unknown | undefined
    }
    if (
      failure?.code === 'CRATES_HTTP_ERROR' &&
      (failure.status === 401 || failure.status === 403) &&
      !getEnvValue('CARGO_REGISTRY_TOKEN')
    ) {
      return { state: 'required', crates }
    }
    throw Object.assign(
      new Error(
        'Crates credential verification failed. Where: declared crate permissions. Saw rejected or uncertain registry access; wanted verified trusted-publishing access. Fix: restore registry access or replace an explicit rejected credential before retrying.',
      ),
      { code: 'CRATES_CREDENTIAL_UNVERIFIED' },
    )
  }
  return { state: 'authenticated', crates }
}
