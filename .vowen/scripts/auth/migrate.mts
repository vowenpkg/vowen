#!/usr/bin/env node
import { parseArgs } from 'node:util'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptArgs } from '../process/script-output.mts'
import { currentLocalPrincipal } from './identity.mts'
import {
  credentialMigrationDependencies,
  migrateCredentialGroup,
  parseCredentialMigration,
} from './migration.mts'
import { credentialMigrationPath } from '../paths/auth.mts'
import { readCredentialMetadata } from './profile/storage.mts'
import { assertCredentialProfileOwner } from './request.mts'
import { credentialImporter, verifyImportedCredential } from './setup.mts'

import type { CredentialMigrationReceipt } from './migration.mts'
import type { CredentialLocalPrincipal } from './types.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import type { ScriptResult } from '../process/script-result.mts'

export interface CredentialResumeOptions {
  principal?: (() => CredentialLocalPrincipal) | undefined
  read?: ((filename: string) => Promise<unknown | undefined>) | undefined
  resume?:
    | ((
        receipt: CredentialMigrationReceipt,
      ) => Promise<CredentialMigrationReceipt>)
    | undefined
}

export async function resumeCredentialMigration(
  argv: readonly string[],
  options: CredentialResumeOptions = {},
): Promise<ScriptResult> {
  const { positionals, values } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: { apply: { type: 'boolean' } },
  })
  if (positionals.length !== 1) {
    throw new Error(
      'Credential migration requires one operation ID. Where: credentials:migrate. Wanted the ID reported by setup. Fix: pass the ID, then use --apply to resume attended imports.',
    )
  }
  const filename = credentialMigrationPath(positionals[0]!)
  const receipt = parseCredentialMigration(
    await (options.read ?? readCredentialMetadata)(filename),
  )
  if (receipt.operationId !== positionals[0]) {
    throw new Error(
      'Credential migration path mismatch. Fix: select the operation ID stored in this receipt.',
    )
  }
  const principal = (options.principal ?? currentLocalPrincipal)()
  assertCredentialProfileOwner(receipt.proposal, principal)
  assertCredentialProfileOwner(receipt.baseline, principal)
  const resume =
    options.resume ??
    (async saved =>
      await migrateCredentialGroup(
        saved.proposal,
        saved.baseline,
        credentialMigrationDependencies(
          currentLocalPrincipal,
          credentialImporter(),
          verifyImportedCredential,
        ),
      ))
  const result = values.apply ? await resume(receipt) : receipt
  return {
    exitCode: 0,
    data: {
      operationId: result.operationId,
      status: result.state,
      applied: Boolean(values.apply),
      completed: result.completed.length,
      total: result.proposal.bindings.length,
      sourceRetained: true,
    },
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'Inspect or resume a selected local credential import.',
  help: 'Usage: pnpm run credentials:migrate <operation-id> [--apply] [--json]\nThe default inspects metadata only. --apply resumes attended imports and profile activation. Source credentials are retained.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => resumeCredentialMigration(getScriptArgs()), SCRIPT_META)
}
