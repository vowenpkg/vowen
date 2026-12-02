import { parseArgs } from 'node:util'

import { CREDENTIAL_DEFINITIONS } from './catalog.mts'
import { assertCredentialProfileIdentityGroups } from './group.mts'
import { currentLocalPrincipal } from './identity.mts'
import { runKeychainDiagnostic } from './keychain/diagnostics.mts'
import { readCredentialProfile } from './profile.mts'
import { assertCredentialProfileOwner } from './request.mts'
import { selectCatalogCredential } from './resolve.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptArgs } from '../process/script-output.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { ScriptResult } from '../process/script-result.mts'
import type { CredentialLocalPrincipal, CredentialProfile } from './types.mts'

export function inspectCredentialProfile(
  profile: CredentialProfile | undefined,
  principal: CredentialLocalPrincipal,
): ScriptResult {
  if (!profile) {
    return {
      exitCode: 1,
      error:
        'Credential setup is missing. Where: local user state. Saw no profile; wanted explicit account bindings. Fix: run pnpm run setup:credentials.',
      data: { status: 'unconfigured', credentialValuesRead: false },
    }
  }
  assertCredentialProfileOwner(profile, principal)
  assertCredentialProfileIdentityGroups(profile)
  const bindings = []
  for (const selection of profile.selections) {
    if (
      !CREDENTIAL_DEFINITIONS.some(
        definition => definition.definitionId === selection.definitionId,
      )
    ) {
      throw new Error(
        'Credential profile has an undeclared selection. Where: credential doctor. Wanted a catalog definition. Fix: reconcile the profile through attended setup.',
      )
    }
  }
  for (const definition of CREDENTIAL_DEFINITIONS) {
    const record = selectCatalogCredential(definition.definitionId, profile)
    if (record) {
      bindings.push({
        definitionId: definition.definitionId,
        scope: record.binding.scope,
        storage: record.binding.storage,
        verification: record.state,
      })
    }
  }
  return {
    exitCode: 0,
    data: {
      status: 'configured',
      revision: profile.revision,
      bindings,
      credentialValuesRead: false,
      providerAvailabilityChecked: false,
    },
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Check local credential bindings without reading credential values.',
  help: 'Usage: pnpm run doctor:credentials [--json] [--keychain]\nChecks metadata only. --keychain adds optional recent system-log evidence; it cannot diagnose lock state or corruption. Identity selection and authentication require attended setup.',
  json: 'result',
}

export async function runCredentialDoctor(
  args: string[],
): Promise<ScriptResult> {
  const parsed = parseArgs({
    args,
    options: { keychain: { type: 'boolean' } },
    strict: true,
  })
  if (parsed.values.keychain) {
    return { exitCode: 0, data: runKeychainDiagnostic() }
  }
  return inspectCredentialProfile(
    await readCredentialProfile(),
    currentLocalPrincipal(),
  )
}

if (isMainModule(import.meta.url)) {
  runMain(async () => runCredentialDoctor(getScriptArgs()), SCRIPT_META)
}
