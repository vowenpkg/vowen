#!/usr/bin/env node
import process from 'node:process'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'

import { assertCredentialProfileIdentityGroups } from '../auth/group.mts'
import {
  CREDENTIAL_DEFINITIONS,
  credentialDefinition,
} from '../auth/catalog.mts'
import {
  credentialBindingId,
  currentLocalPrincipal,
} from '../auth/identity.mts'
import {
  credentialMigrationDependencies,
  migrateCredentialGroup,
} from '../auth/migration.mts'
import {
  activateCredentialProfile,
  createCredentialProfile,
  readCredentialProfile,
} from '../auth/profile.mts'
import { assertCredentialProfileOwner } from '../auth/request.mts'
import { discoverItemsForCredential } from '../auth/one-password/discover.mts'
import { credentialImporter, verifyImportedCredential } from '../auth/setup.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { isJsonRequested, runMain } from '../process/main/run.mts'
import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'

import type { CredentialDefinition } from '../auth/catalog.mts'
import type { CredentialMigrationReceipt } from '../auth/migration.mts'
import type {
  CredentialBinding,
  CredentialBindingRecord,
  CredentialLocalPrincipal,
  CredentialProfile,
  CredentialProfileActivation,
  CredentialStorageKind,
} from '../auth/types.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import type { ScriptResult } from '../process/script-result.mts'

type CredentialMigration = (
  proposal: CredentialProfile,
  baseline: CredentialProfile,
  source?: 'one-password' | undefined,
) => Promise<CredentialMigrationReceipt>

type CredentialSetupRequest =
  | { kind: 'list' }
  | {
      definitionIds: readonly string[]
      kind: 'setup'
      source?: 'one-password' | undefined
    }

interface CredentialSetupLogger {
  log(message: string): unknown
}

const logger = getScriptLogger()

export interface CredentialSetupOptions {
  activate?:
    | ((activation: CredentialProfileActivation) => Promise<CredentialProfile>)
    | undefined
  json?: boolean | undefined
  logger?: CredentialSetupLogger | undefined
  migrate?: CredentialMigration | undefined
  principal?: (() => CredentialLocalPrincipal) | undefined
  profile?: (() => Promise<CredentialProfile | undefined>) | undefined
  question?: ((prompt: string) => Promise<string>) | undefined
  terminal?: (() => boolean) | undefined
}

function nullPrototypeRecord<T extends object>(value: T): T {
  return Object.assign(Object.create(null), value) as T
}
async function chooseCredentialValue(
  label: string,
  choices: readonly string[],
  question: (prompt: string) => Promise<string>,
): Promise<string> {
  if (choices.length === 1) {
    return choices[0]!
  }
  const answer = (await question(`${label} (${choices.join(', ')}): `)).trim()
  if (!choices.includes(answer)) {
    throw new Error(
      `Credential selection is invalid. Where: ${label}. Saw an undeclared choice; wanted one listed value. Fix: rerun attended setup and select a listed value.`,
    )
  }
  return answer
}
function credentialDefinitionList(config: {
  json: boolean
  logger: CredentialSetupLogger
}): ScriptResult {
  const { json, logger: setupLogger } = config
  const definitions = CREDENTIAL_DEFINITIONS.map(definition => ({
    __proto__: null,
    definitionId: definition.definitionId,
    provider: definition.provider,
    scopes: definition.allowedScopes,
  }))
  if (!json) {
    for (let index = 0, { length } = definitions; index < length; index += 1) {
      setupLogger.log(definitions[index]!.definitionId)
    }
  }
  return nullPrototypeRecord({ data: definitions, exitCode: 0 })
}
function credentialDefinitionsForSetup(
  definitionIds: readonly string[],
): CredentialDefinition[] {
  return definitionIds.map(definitionId => {
    const definition = credentialDefinition(definitionId)
    if (!definition || !definition.environment) {
      throw new Error(
        `Credential setup cannot import ${definitionId}. Wanted a declared credential with an environment mapping. Fix: choose a definition from setup:credentials --list.`,
      )
    }
    return definition
  })
}
function credentialMigrationForSetup(
  config: CredentialSetupOptions,
): CredentialMigration {
  const safeConfig = { __proto__: null, ...config } as CredentialSetupOptions
  return (
    safeConfig.migrate ??
    (async (proposal, baseline, source) =>
      await migrateCredentialGroup(
        proposal,
        baseline,
        credentialMigrationDependencies(
          currentLocalPrincipal,
          credentialImporter({ source }),
          verifyImportedCredential,
        ),
      ))
  )
}

function credentialSetupRequest(
  argv: readonly string[],
): CredentialSetupRequest {
  const { positionals, values } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: { list: { type: 'boolean' }, source: { type: 'string' } },
  })
  const source =
    values.source === undefined
      ? undefined
      : ['one-password', '1password', 'op'].includes(values.source)
        ? 'one-password'
        : undefined
  if (values.list && positionals.length === 0 && values.source === undefined) {
    return nullPrototypeRecord({ kind: 'list' })
  }
  if (
    values.list ||
    positionals.length === 0 ||
    new Set(positionals).size !== positionals.length ||
    (values.source !== undefined && source === undefined)
  ) {
    throw new Error(
      'Credential setup rejected its arguments. Where: setup:credentials. Wanted unique definition IDs and optional --source one-password|1password|op. Fix: use --list to select declared definitions.',
    )
  }
  return nullPrototypeRecord({
    definitionIds: positionals,
    kind: 'setup',
    ...(source === undefined ? {} : { source }),
  })
}

function credentialSetupStorage(
  definitions: readonly CredentialDefinition[],
  source: 'one-password' | undefined,
): 'managed-keychain' | 'sockeye' {
  if (source !== undefined) {
    const storage = definitions.map(
      definition => definition.onePassword?.storage,
    )
    const selected = storage[0]
    if (
      (selected === 'managed-keychain' || selected === 'sockeye') &&
      storage.every(value => value === selected)
    ) {
      return selected === 'managed-keychain' ? 'managed-keychain' : 'sockeye'
    }
    if (
      selected === undefined &&
      storage.every(value => value === undefined) &&
      definitions.every(definition =>
        definition.allowedStorage.includes('managed-keychain'),
      )
    ) {
      return 'managed-keychain'
    }
    return 'sockeye'
  }
  if (
    !definitions.every(definition =>
      definition.allowedStorage.includes('managed-keychain'),
    )
  ) {
    return 'sockeye'
  }
  return 'managed-keychain'
}

async function selectCredentialSetupStorage(
  definitions: readonly CredentialDefinition[],
  source: 'one-password' | undefined,
  question: (prompt: string) => Promise<string>,
): Promise<'managed-keychain' | 'sockeye'> {
  const defaultStorage = credentialSetupStorage(definitions, source)
  if (defaultStorage === 'sockeye') {
    return defaultStorage
  }
  const method = await chooseCredentialValue(
    'Credential setup method',
    ['protected-import', 'provider-login'],
    question,
  )
  return method === 'provider-login' ? 'managed-keychain' : 'sockeye'
}

function credentialSetupTerminal(config: CredentialSetupOptions): boolean {
  const safeConfig = { __proto__: null, ...config } as CredentialSetupOptions
  return (
    safeConfig.terminal ??
    (() => Boolean(process.stdin.isTTY && process.stderr.isTTY))
  )()
}

async function withCredentialSetupQuestion<T>(
  config: CredentialSetupOptions,
  operation: (question: (prompt: string) => Promise<string>) => Promise<T>,
): Promise<T> {
  const safeConfig = { __proto__: null, ...config } as CredentialSetupOptions
  const terminal = safeConfig.question
    ? undefined
    : createInterface({ input: process.stdin, output: process.stderr })
  const question =
    safeConfig.question ??
    (async (prompt: string) => await terminal!.question(prompt))
  try {
    return await operation(question)
  } finally {
    terminal?.close()
  }
}

function credentialBindingRecord(
  binding: CredentialBinding,
  storage: CredentialStorageKind,
): CredentialBindingRecord {
  const storedBinding = { __proto__: null, ...binding, storage }
  return nullPrototypeRecord({
    binding: storedBinding,
    bindingId: credentialBindingId(storedBinding),
    state: storage === 'managed-keychain' ? 'selected' : 'stored',
  })
}

async function credentialSetupRealm(
  definition: CredentialDefinition,
  question: (prompt: string) => Promise<string>,
): Promise<string> {
  if (definition.setupRealm !== undefined) {
    return definition.setupRealm
  }
  if (definition.realm.kind === 'fixed') {
    return definition.realm.value!
  }
  return (
    await question(`${definition.provider} workspace or account realm: `)
  ).trim()
}

export async function collectCredentialBinding(
  definition: CredentialDefinition,
  principal: CredentialLocalPrincipal,
  question: (prompt: string) => Promise<string>,
): Promise<CredentialBinding> {
  const scope = await chooseCredentialValue(
    'Ownership scope',
    definition.allowedScopes,
    question,
  )
  const setupSubject = definition.setupSubject
  const kind =
    setupSubject?.kind ??
    (await chooseCredentialValue(
      'Provider account kind',
      definition.subjectKinds,
      question,
    ))
  const realm = await credentialSetupRealm(definition, question)
  const account =
    setupSubject?.account ??
    (
      await question(
        `${definition.provider} account login or stable account ID: `,
      )
    ).trim()
  const id =
    setupSubject?.id ??
    (setupSubject
      ? ''
      : (await question('Stable provider account ID (optional): ')).trim())
  if (
    (scope !== 'personal' && scope !== 'keel-security') ||
    (kind !== 'application' && kind !== 'service-account' && kind !== 'user')
  ) {
    throw new Error(
      'Credential catalog has an invalid account policy. Fix: repair the catalog before setup.',
    )
  }
  const binding: CredentialBinding = {
    definitionId: definition.definitionId,
    localPrincipal: principal,
    scope,
    provider: definition.provider,
    realm,
    subject: { account, kind, ...(id ? { id } : {}) },
    purpose: definition.purpose,
    storage: 'sockeye',
  }
  credentialBindingId(binding)
  return binding
}

async function collectCredentialRecords(
  definitions: readonly CredentialDefinition[],
  principal: CredentialLocalPrincipal,
  question: (prompt: string) => Promise<string>,
  storage: CredentialStorageKind,
): Promise<CredentialBindingRecord[]> {
  const records: CredentialBindingRecord[] = []
  const groups = new Map<string, CredentialBinding>()
  for (let index = 0, { length } = definitions; index < length; index += 1) {
    const definition = definitions[index]!
    const grouped = definition.identityGroup
      ? groups.get(definition.identityGroup)
      : undefined
    const binding = grouped
      ? {
          __proto__: null,
          ...grouped,
          definitionId: definition.definitionId,
          purpose: definition.purpose,
        }
      : await collectCredentialBinding(definition, principal, question)
    if (definition.identityGroup) {
      groups.set(definition.identityGroup, binding)
    }
    records.push(credentialBindingRecord(binding, storage))
  }
  return records
}

function credentialProposal(
  principal: CredentialLocalPrincipal,
  bindings: readonly CredentialBindingRecord[],
): CredentialProfile {
  return nullPrototypeRecord({
    ...createCredentialProfile(principal),
    bindings,
    selections: bindings.map(record => ({
      __proto__: null,
      bindingId: record.bindingId,
      definitionId: record.binding.definitionId,
    })),
  })
}

// The 1Password vault answers every setup question: the org scope, the socket
// workspace realm, and the item's own name for the account. No prompts.
async function onePasswordBinding(
  definition: CredentialDefinition,
  principal: CredentialLocalPrincipal,
  storage: CredentialStorageKind,
  discover: typeof discoverItemsForCredential = discoverItemsForCredential,
): Promise<CredentialBindingRecord> {
  const tags = ['keel', definition.provider, definition.purpose]
  const lookup = definition.onePassword
  const candidates = await discover(
    lookup?.tags ?? tags,
    lookup === undefined
      ? { titlePatterns: [definition.definitionId] }
      : { titlePatterns: lookup.itemTitles, vault: lookup.vault },
  )
  if (candidates.length !== 1) {
    const location = lookup
      ? `in the ${lookup.vault} vault`
      : `tagged ${tags.join('+')}`
    throw new Error(
      `1Password discovery found ${candidates.length} matching ${definition.definitionId} items ${location}. Saw an ambiguous or missing item; wanted exactly one. Fix: add one item with a declared title.`,
    )
  }
  const scope =
    definition.setupScope ??
    (definition.allowedScopes.length === 1
      ? definition.allowedScopes[0]
      : undefined)
  if (
    scope === undefined ||
    (definition.setupRealm === undefined &&
      definition.realm.kind !== 'fixed') ||
    definition.setupSubject === undefined
  ) {
    throw new Error(
      `1Password setup metadata is incomplete for ${definition.definitionId}. Fix: declare its scope, fixed realm, and subject in the credential catalog.`,
    )
  }
  const binding: CredentialBinding = nullPrototypeRecord({
    definitionId: definition.definitionId,
    localPrincipal: principal,
    scope,
    provider: definition.provider,
    realm: definition.setupRealm ?? definition.realm.value!,
    subject: definition.setupSubject,
    purpose: definition.purpose,
    storage,
  })
  return credentialBindingRecord(binding, storage)
}

function credentialHasCompleteSetupMetadata(
  definition: CredentialDefinition,
): boolean {
  return (
    (definition.setupScope !== undefined ||
      definition.allowedScopes.length === 1) &&
    (definition.setupRealm !== undefined ||
      definition.realm.kind === 'fixed') &&
    definition.setupSubject !== undefined
  )
}

async function selectManagedCredentialProfile(
  config: CredentialSetupOptions,
  baseline: CredentialProfile,
  principal: CredentialLocalPrincipal,
  proposal: CredentialProfile,
): Promise<ScriptResult> {
  const safeConfig = { __proto__: null, ...config } as CredentialSetupOptions
  const selections = new Map(
    baseline.selections.map(selection => [selection.definitionId, selection]),
  )
  const records = new Map(
    baseline.bindings.map(record => [record.bindingId, record]),
  )
  for (
    let index = 0, { length } = proposal.selections;
    index < length;
    index += 1
  ) {
    const selection = proposal.selections[index]!
    selections.set(selection.definitionId, selection)
  }
  for (
    let index = 0, { length } = proposal.bindings;
    index < length;
    index += 1
  ) {
    const record = proposal.bindings[index]!
    if (!records.has(record.bindingId)) {
      records.set(record.bindingId, record)
    }
  }
  const activation: CredentialProfileActivation = nullPrototypeRecord({
    bindings: [...records.values()],
    expectedRevision: baseline.revision,
    localPrincipal: principal,
    selections: [...selections.values()],
  })
  const profile = nullPrototypeRecord({
    ...baseline,
    bindings: activation.bindings ?? baseline.bindings,
    identities: activation.identities ?? baseline.identities,
    localPrincipal: activation.localPrincipal ?? baseline.localPrincipal,
    selections: activation.selections,
  }) satisfies CredentialProfile
  assertCredentialProfileIdentityGroups(profile)
  await (safeConfig.activate ?? activateCredentialProfile)(activation)
  return nullPrototypeRecord({
    data: {
      __proto__: null,
      credentialsStored: false,
      definitions: proposal.selections.map(selection => selection.definitionId),
      next: 'Run the provider login command for the selected account.',
      status: 'selected',
    },
    exitCode: 0,
  })
}

async function migrateProtectedCredentialProfile(
  config: CredentialSetupOptions,
  proposal: CredentialProfile,
  baseline: CredentialProfile,
  source: 'one-password' | undefined,
): Promise<ScriptResult> {
  const receipt = await credentialMigrationForSetup(config)(
    proposal,
    baseline,
    source,
  )
  return nullPrototypeRecord({
    data: {
      __proto__: null,
      definitions: proposal.selections.map(selection => selection.definitionId),
      operationId: receipt.operationId,
      sourceRetained: true,
      status: receipt.state,
    },
    exitCode: 0,
  })
}

export async function setupCredentials(
  argv: readonly string[],
  options: CredentialSetupOptions = {},
): Promise<ScriptResult> {
  const safeConfig = { __proto__: null, ...options } as CredentialSetupOptions
  const request = credentialSetupRequest(argv)
  if (request.kind === 'list') {
    return credentialDefinitionList({
      json: safeConfig.json ?? isJsonRequested(process.argv.slice(2)),
      logger: safeConfig.logger ?? logger,
    })
  }
  const definitions = credentialDefinitionsForSetup(request.definitionIds)
  const principal = (safeConfig.principal ?? currentLocalPrincipal)()
  const baseline =
    (await (safeConfig.profile ?? readCredentialProfile)()) ??
    createCredentialProfile(principal)
  assertCredentialProfileOwner(baseline, principal)
  if (request.source === 'one-password') {
    const storage = credentialSetupStorage(definitions, request.source)
    const discoveries = new Map<
      string,
      ReturnType<typeof discoverItemsForCredential>
    >()
    const discover = (
      tags: readonly string[],
      discoveryOptions: Parameters<typeof discoverItemsForCredential>[1],
    ) => {
      const key = JSON.stringify([
        tags,
        discoveryOptions?.titlePatterns,
        discoveryOptions?.vault,
      ])
      const saved = discoveries.get(key)
      if (saved !== undefined) {
        return saved
      }
      const items = discoverItemsForCredential(tags, discoveryOptions)
      discoveries.set(key, items)
      return items
    }
    // The vault answers for EVERY definition, or the attended flow runs:
    // a partial vault presence would strand the unanswered definitions.
    let vaultBindings: CredentialBindingRecord[] | undefined
    try {
      vaultBindings = await Promise.all(
        definitions.map(definition =>
          onePasswordBinding(definition, principal, storage, discover),
        ),
      )
    } catch (error) {
      if (
        definitions.every(
          definition =>
            definition.onePassword !== undefined &&
            credentialHasCompleteSetupMetadata(definition),
        )
      ) {
        throw error
      }
      vaultBindings = undefined
    }
    if (vaultBindings !== undefined) {
      return storage === 'managed-keychain'
        ? await selectManagedCredentialProfile(
            safeConfig,
            baseline,
            principal,
            credentialProposal(principal, vaultBindings),
          )
        : await migrateProtectedCredentialProfile(
            safeConfig,
            credentialProposal(principal, vaultBindings),
            baseline,
            request.source,
          )
    }
  }
  if (!credentialSetupTerminal(safeConfig)) {
    throw new Error(
      'Credential setup requires a foreground terminal. Where: setup:credentials. Saw redirected input or output; wanted attended selection. Fix: run setup in your terminal.',
    )
  }
  const { proposal, storage: selectedStorage } =
    await withCredentialSetupQuestion(safeConfig, async question => {
      const storage = await selectCredentialSetupStorage(
        definitions,
        request.source,
        question,
      )
      const bindings = await collectCredentialRecords(
        definitions,
        principal,
        question,
        storage,
      )
      return {
        __proto__: null,
        proposal: credentialProposal(principal, bindings),
        storage,
      }
    })
  return selectedStorage === 'managed-keychain'
    ? await selectManagedCredentialProfile(
        safeConfig,
        baseline,
        principal,
        proposal,
      )
    : await migrateProtectedCredentialProfile(
        safeConfig,
        proposal,
        baseline,
        request.source,
      )
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Select provider-login metadata or import credentials into protected Keychain storage.',
  help: 'Usage: pnpm run setup:credentials <definition...> [--source one-password|1password|op] [--json]\nUse --list for definitions. Select ownership scope and actual provider account in your terminal. Choose provider login to activate managed metadata, or protected import to store credentials before group activation. Source credentials remain unchanged.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => setupCredentials(getScriptArgs()), SCRIPT_META)
}
