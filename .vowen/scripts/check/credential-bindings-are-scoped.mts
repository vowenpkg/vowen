import { parseArgs } from 'node:util'

import { CREDENTIAL_DEFINITIONS } from '../auth/catalog.mts'
import type { CredentialDefinition } from '../auth/catalog.mts'
import { assertCredentialCatalogKey } from '../auth/identity.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptArgs } from '../process/script-output.mts'
import type { ScriptMeta } from '../process/main/run.mts'

export function inspectCredentialDefinitions(
  definitions: readonly CredentialDefinition[],
): readonly string[] {
  const findings: string[] = []
  const identifiers = new Set<string>()
  for (const definition of definitions) {
    assertCredentialCatalogKey(definition.definitionId, 'definition ID')
    assertCredentialCatalogKey(definition.provider, 'provider')
    assertCredentialCatalogKey(definition.purpose, 'purpose')
    if (identifiers.has(definition.definitionId)) {
      findings.push(
        `Duplicate credential definition: ${definition.definitionId}`,
      )
    }
    identifiers.add(definition.definitionId)
    findings.push(...inspectCredentialPolicy(definition))
  }

  for (let index = 0; index < definitions.length; index += 1) {
    const left = definitions[index]!
    if (!left.allowedStorage.includes('managed-keychain')) {
      continue
    }
    for (
      let candidate = index + 1;
      candidate < definitions.length;
      candidate += 1
    ) {
      const right = definitions[candidate]!
      if (
        right.allowedStorage.includes('managed-keychain') &&
        left.provider === right.provider &&
        left.purpose === right.purpose &&
        left.allowedScopes.some(scope => right.allowedScopes.includes(scope)) &&
        (left.realm.kind === 'required' ||
          right.realm.kind === 'required' ||
          left.realm.value === right.realm.value)
      ) {
        findings.push(
          `Managed address collision: ${left.definitionId}, ${right.definitionId}`,
        )
      }
    }
  }
  return findings
}

function inspectCredentialPolicy(definition: CredentialDefinition): string[] {
  const findings: string[] = []
  if (
    !definition.allowedScopes.length ||
    !definition.allowedStorage.length ||
    !definition.subjectKinds.length
  ) {
    findings.push(`Incomplete binding policy: ${definition.definitionId}`)
  }
  if (
    definition.environment &&
    !/^[A-Z_][A-Z0-9_]*$/u.test(definition.environment.name)
  ) {
    findings.push(`Invalid environment mapping: ${definition.definitionId}`)
  }
  if (definition.realm.kind === 'fixed' && !definition.realm.value) {
    findings.push(`Missing fixed realm: ${definition.definitionId}`)
  }
  return findings
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Validate credential policies and reject colliding managed Keychain addresses.',
  help: 'Usage: pnpm run check --only credential-bindings-are-scoped [--json]\nReads catalog definitions only; no credentials or local profiles are read.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => {
    parseArgs({
      args: getScriptArgs(),
      options: { quiet: { type: 'boolean' } },
    })
    const findings = inspectCredentialDefinitions(CREDENTIAL_DEFINITIONS)
    return {
      __proto__: null,
      exitCode: findings.length ? 1 : 0,
      data: { findings },
      ...(findings.length
        ? {
            error: `Credential catalog failed. Where: declared bindings. Saw ${findings.length} invalid policies; wanted unique scoped definitions. Fix: ${findings.join('; ')}.`,
          }
        : {}),
    }
  }, SCRIPT_META)
}
