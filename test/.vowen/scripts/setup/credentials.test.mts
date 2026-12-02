import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  CREDENTIAL_DEFINITIONS,
  credentialDefinition,
} from '../../../../.vowen/scripts/auth/catalog.mts'
import type { CredentialDefinition } from '../../../../.vowen/scripts/auth/catalog.mts'
import type { CredentialMigrationReceipt } from '../../../../.vowen/scripts/auth/migration.mts'
import type {
  CredentialLocalPrincipal,
  CredentialProfile,
} from '../../../../.vowen/scripts/auth/types.mts'

interface DiscoverCall {
  options: Record<string, unknown> | undefined
  tags: readonly string[]
}

interface CredMockState {
  discoverCalls: DiscoverCall[]
  discoverHandler: (
    tags: readonly string[],
    options: Record<string, unknown> | undefined,
  ) => Array<{
    category: string
    id: string
    tags: readonly string[]
    title: string
    vault: string
  }>
  importerCalls: Array<Record<string, unknown> | undefined>
  logs: string[]
  migrateCalls: Array<{
    baseline: CredentialProfile
    proposal: CredentialProfile
  }>
  principal: CredentialLocalPrincipal
  profileResult: CredentialProfile | undefined
  readlineClosed: number
  readlineHandler: (prompt: string) => string
  readlinePrompts: string[]
}

const DEFAULT_PRINCIPAL: CredentialLocalPrincipal = {
  id: 'uid:1000',
  username: 'vowen-test',
}

const MOCK_KEY = Symbol.for('vowen.test.credentialsMocks')
const mockState: CredMockState = {
  discoverCalls: [],
  discoverHandler: () => [],
  importerCalls: [],
  logs: [],
  migrateCalls: [],
  principal: DEFAULT_PRINCIPAL,
  profileResult: undefined,
  readlineClosed: 0,
  readlineHandler: () => '',
  readlinePrompts: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const identityUrl = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/auth/identity.mts'),
).href
const profileUrl = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/auth/profile.mts'),
).href
const scriptOutputUrl = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/process/script-output.mts'),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cred-readline') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.credentialsMocks')]
          export function createInterface() {
            return {
              close() {
                state.readlineClosed += 1
              },
              async question(prompt) {
                state.readlinePrompts.push(prompt)
                return state.readlineHandler(prompt)
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:cred-identity') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { credentialBindingId } from ${JSON.stringify(identityUrl)}
          const state = globalThis[Symbol.for('vowen.test.credentialsMocks')]
          export function currentLocalPrincipal() {
            return state.principal
          }
        `,
      }
    }
    if (url === 'mock:cred-profile') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { createCredentialProfile } from ${JSON.stringify(profileUrl)}
          const state = globalThis[Symbol.for('vowen.test.credentialsMocks')]
          export async function readCredentialProfile() {
            return state.profileResult
          }
        `,
      }
    }
    if (url === 'mock:cred-migration') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.credentialsMocks')]
          export function credentialMigrationDependencies(principal, importer, verify) {
            return { importer, principal, verify }
          }
          export async function migrateCredentialGroup(proposal, baseline, deps) {
            state.migrateCalls.push({ baseline, deps, proposal })
            await deps.importer('ENV', proposal.bindings[0].bindingId)
            await deps.verify('ENV', proposal.bindings[0].bindingId)
            return {
              baseline,
              completed: proposal.bindings.map(record => record.bindingId),
              operationId: 'op-default-migration',
              proposal,
              schemaVersion: 1,
              state: 'active',
            }
          }
        `,
      }
    }
    if (url === 'mock:cred-discover') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.credentialsMocks')]
          export function discoverItemsForCredential(tags, options) {
            state.discoverCalls.push({ options, tags })
            return state.discoverHandler(tags, options)
          }
        `,
      }
    }
    if (url === 'mock:cred-setup') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.credentialsMocks')]
          export function credentialImporter(options) {
            state.importerCalls.push(options)
            return async () => 0
          }
          export async function verifyImportedCredential() {
            return 0
          }
        `,
      }
    }
    if (url === 'mock:cred-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { getScriptArgs } from ${JSON.stringify(scriptOutputUrl)}
          const state = globalThis[Symbol.for('vowen.test.credentialsMocks')]
          export function getScriptLogger() {
            const record = message => state.logs.push(String(message))
            return {
              error: record,
              fail: record,
              info: record,
              log: record,
              warn: record,
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/setup/credentials.mts')) {
      const mapping: Record<string, string> = {
        '../auth/identity.mts': 'mock:cred-identity',
        '../auth/migration.mts': 'mock:cred-migration',
        '../auth/one-password/discover.mts': 'mock:cred-discover',
        '../auth/profile.mts': 'mock:cred-profile',
        '../auth/setup.mts': 'mock:cred-setup',
        '../process/script-output.mts': 'mock:cred-script-output',
        'node:readline/promises': 'mock:cred-readline',
      }
      const mapped = mapping[specifier]
      if (mapped !== undefined) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { collectCredentialBinding, SCRIPT_META, setupCredentials } =
  await import('../../../../.vowen/scripts/setup/credentials.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMocks(): void {
  mockState.discoverCalls.length = 0
  mockState.discoverHandler = () => []
  mockState.importerCalls.length = 0
  mockState.logs.length = 0
  mockState.migrateCalls.length = 0
  mockState.principal = DEFAULT_PRINCIPAL
  mockState.profileResult = undefined
  mockState.readlineClosed = 0
  mockState.readlineHandler = () => ''
  mockState.readlinePrompts.length = 0
}

function makeFakeMigrate(calls: CredentialMigrationReceipt[] = []) {
  return async (
    proposal: CredentialProfile,
    baseline: CredentialProfile,
  ): Promise<CredentialMigrationReceipt> => {
    const receipt: CredentialMigrationReceipt = {
      baseline,
      completed: proposal.bindings.map(record => record.bindingId),
      operationId: 'op-test-123',
      proposal,
      schemaVersion: 1,
      state: 'active',
    }
    calls.push(receipt)
    return receipt
  }
}

test('SCRIPT_META declares credential setup metadata', () => {
  assert.equal(SCRIPT_META.json, 'result')
  assert.match(SCRIPT_META.describe, /protected Keychain storage/u)
  assert.match(SCRIPT_META.help, /setup:credentials/u)
})

test('setupCredentials --list supports plain, json, and default logger/argv modes', async () => {
  resetMocks()
  const logged: string[] = []
  const plain = await setupCredentials(['--list'], {
    json: false,
    logger: { log: message => logged.push(message) },
  })
  assert.equal(plain.exitCode, 0)
  assert.equal(logged.length, CREDENTIAL_DEFINITIONS.length)
  assert.ok(logged.includes('anthropic-api-key'))
  assert.equal(
    (plain.data as Array<{ definitionId: string }>).length,
    CREDENTIAL_DEFINITIONS.length,
  )

  const silentLogs: string[] = []
  const asJson = await setupCredentials(['--list'], {
    json: true,
    logger: { log: message => silentLogs.push(message) },
  })
  assert.equal(asJson.exitCode, 0)
  assert.equal(silentLogs.length, 0)

  // Default options path uses module logger and isJsonRequested(process.argv.slice(2))
  const defaulted = await setupCredentials(['--list'])
  assert.equal(defaulted.exitCode, 0)
  assert.equal(mockState.logs.length, CREDENTIAL_DEFINITIONS.length)
})

test('setupCredentials rejects invalid CLI arguments and non-importable definitions', async () => {
  resetMocks()

  for (const args of [
    [],
    ['--list', 'anthropic-api-key'],
    ['--list', '--source', 'one-password'],
    ['anthropic-api-key', 'anthropic-api-key'],
    ['anthropic-api-key', '--source', 'keychain'],
  ]) {
    await assert.rejects(
      () => setupCredentials(args),
      /Credential setup rejected its arguments\./u,
    )
  }

  await assert.rejects(
    () => setupCredentials(['does-not-exist']),
    /Credential setup cannot import does-not-exist\./u,
  )
  await assert.rejects(
    () => setupCredentials(['crates-api-token']),
    /Credential setup cannot import crates-api-token\./u,
  )
})

test('setupCredentials checks profile ownership and requires a foreground terminal for attended setup', async () => {
  resetMocks()

  await assert.rejects(
    () =>
      setupCredentials(['anthropic-api-key'], {
        principal: () => DEFAULT_PRINCIPAL,
        profile: async () => ({
          bindings: [],
          identities: [],
          localPrincipal: { id: 'uid:9999', username: 'someone-else' },
          revision: 1,
          schemaVersion: 1,
          selections: [],
        }),
      }),
    /Credential owner mismatch\./u,
  )

  await assert.rejects(
    () =>
      setupCredentials(['anthropic-api-key'], {
        terminal: () => false,
      }),
    /Credential setup requires a foreground terminal\./u,
  )

  // Default terminal() check in non-TTY test process also throws
  const stdinDesc = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: false,
  })
  try {
    await assert.rejects(
      () => setupCredentials(['anthropic-api-key']),
      /Credential setup requires a foreground terminal\./u,
    )
  } finally {
    if (stdinDesc) {
      Object.defineProperty(process.stdin, 'isTTY', stdinDesc)
    } else {
      delete (process.stdin as { isTTY?: boolean }).isTTY
    }
  }
})

test('collectCredentialBinding handles setupSubject.id, invalid selections, and invalid catalog policies', async () => {
  const baseDef = credentialDefinition('anthropic-api-key')!

  await assert.rejects(
    () =>
      collectCredentialBinding(baseDef, DEFAULT_PRINCIPAL, async () => 'bad'),
    /Credential selection is invalid\./u,
  )

  const withSubjectId: CredentialDefinition = {
    allowedScopes: ['personal'],
    allowedStorage: ['fnox'],
    definitionId: 'synthetic-api-key',
    environment: { name: 'SYNTHETIC_API_KEY' },
    provider: 'synthetic',
    purpose: 'api-key',
    realm: { kind: 'fixed', value: 'global' },
    setupRealm: 'custom-realm',
    setupSubject: {
      account: 'svc-acct',
      id: 'id-42',
      kind: 'service-account',
    },
    subjectKinds: ['service-account'],
  }
  const binding = await collectCredentialBinding(
    withSubjectId,
    DEFAULT_PRINCIPAL,
    async () => {
      throw new Error('should not prompt when all values are fixed')
    },
  )
  assert.equal(binding.realm, 'custom-realm')
  assert.deepEqual(binding.subject, {
    account: 'svc-acct',
    id: 'id-42',
    kind: 'service-account',
  })

  const invalidScopeDef = {
    ...withSubjectId,
    allowedScopes: ['invalid-scope'],
  } as unknown as CredentialDefinition
  await assert.rejects(
    () =>
      collectCredentialBinding(
        invalidScopeDef,
        DEFAULT_PRINCIPAL,
        async () => '',
      ),
    /Credential catalog has an invalid account policy\./u,
  )

  const invalidKindDef = {
    ...withSubjectId,
    setupSubject: { account: 'svc-acct', kind: 'bot' },
    subjectKinds: ['bot'],
  } as unknown as CredentialDefinition
  await assert.rejects(
    () =>
      collectCredentialBinding(
        invalidKindDef,
        DEFAULT_PRINCIPAL,
        async () => '',
      ),
    /Credential catalog has an invalid account policy\./u,
  )
})

test('setupCredentials attended flow collects bindings, reuses identity groups, and runs default readline + migration', async () => {
  resetMocks()
  mockState.readlineHandler = prompt => {
    if (prompt.startsWith('Ownership scope')) {
      return 'personal'
    }
    if (prompt.startsWith('Provider account kind')) {
      return 'service-account'
    }
    if (prompt.includes('realm')) {
      return 'fw-org'
    }
    if (prompt.includes('account login')) {
      return 'fw-user'
    }
    if (prompt.includes('Stable provider account ID')) {
      return 'acct-99'
    }
    return ''
  }

  // Uses default readline (no options.question) and default migration (no options.migrate)
  const groupedResult = await setupCredentials(
    ['fireworks-account-id', 'fireworks-api-key'],
    {
      terminal: () => true,
    },
  )

  assert.equal(groupedResult.exitCode, 0)
  assert.deepEqual(
    { ...(groupedResult.data as Record<string, unknown>) },
    {
      definitions: ['fireworks-account-id', 'fireworks-api-key'],
      operationId: 'op-default-migration',
      sourceRetained: true,
      status: 'active',
    },
  )
  assert.equal(mockState.readlineClosed, 1)
  // Second grouped definition reused the first binding without re-prompting
  assert.equal(mockState.readlinePrompts.length, 5)
  assert.equal(mockState.migrateCalls.length, 1)
  assert.equal(mockState.migrateCalls[0]?.proposal.bindings.length, 2)
  assert.equal(
    mockState.migrateCalls[0]?.proposal.bindings[0]?.binding.subject.id,
    'acct-99',
  )
  assert.equal(
    mockState.migrateCalls[0]?.proposal.bindings[1]?.binding.definitionId,
    'fireworks-api-key',
  )
  assert.deepEqual(mockState.importerCalls, [{ source: undefined }])

  // Single-choice subjectKind (claude-oauth-token) + empty optional id + setupSubject without id (socket-api-token)
  resetMocks()
  const receipts: CredentialMigrationReceipt[] = []
  const answers = ['vowen-security', 'claude-user', '', 'personal']
  let cursor = 0
  const multiResult = await setupCredentials(
    ['claude-oauth-token', 'socket-api-token'],
    {
      migrate: makeFakeMigrate(receipts),
      question: async () => answers[cursor++] ?? '',
      terminal: () => true,
    },
  )
  assert.equal(multiResult.exitCode, 0)
  assert.equal(cursor, 4)
  assert.equal(receipts.length, 1)
  assert.deepEqual(receipts[0]?.proposal.bindings[0]?.binding.subject, {
    account: 'claude-user',
    kind: 'user',
  })
  assert.equal(
    receipts[0]?.proposal.bindings[1]?.binding.realm,
    'socket workspace',
  )
  assert.deepEqual(receipts[0]?.proposal.bindings[1]?.binding.subject, {
    account: 'SOCKET_API_TOKEN',
    kind: 'user',
  })
})

test('setupCredentials --source one-password handles discovery, caching, strict errors, and fallback', async () => {
  resetMocks()

  // 1. Complete metadata with shared discovery cache across two release-app definitions
  mockState.discoverHandler = () => [
    {
      category: 'API Credential',
      id: 'item-1',
      tags: ['vowen', 'github-app', 'publish'],
      title: 'Release App',
      vault: 'vowen-security',
    },
  ]
  const receipts: CredentialMigrationReceipt[] = []
  const cached = await setupCredentials(
    [
      'github-ci-vowen-release-app-private-key',
      'github-ci-vowen-release-client-id',
      '--source',
      '1password',
    ],
    {
      migrate: makeFakeMigrate(receipts),
      terminal: () => false,
    },
  )
  assert.equal(cached.exitCode, 0)
  assert.equal(mockState.discoverCalls.length, 1)
  assert.equal(receipts[0]?.proposal.bindings.length, 2)
  assert.equal(
    receipts[0]?.proposal.bindings[0]?.binding.scope,
    'vowen-security',
  )
  assert.equal(receipts[0]?.proposal.bindings[0]?.binding.realm, 'github.com')

  // 2. Socket API token via --source op uses setupScope + setupRealm + itemTitles
  resetMocks()
  mockState.discoverHandler = () => [
    {
      category: 'API Credential',
      id: 'item-socket',
      tags: ['vowen', 'socket', 'socket-api-token'],
      title: 'api(socket): CLI and package security - API token',
      vault: 'Eng',
    },
  ]
  const socketResult = await setupCredentials(
    ['socket-api-token', '--source', 'op'],
    {
      migrate: makeFakeMigrate(),
      terminal: () => false,
    },
  )
  assert.equal(socketResult.exitCode, 0)
  assert.equal(mockState.discoverCalls[0]?.options?.['vault'], 'Eng')

  // 3. Complete 1Password metadata with 0 items throws loudly without falling back
  resetMocks()
  mockState.discoverHandler = () => []
  await assert.rejects(
    () =>
      setupCredentials(
        ['github-ci-vowen-release-app-private-key', '--source', 'one-password'],
        { terminal: () => true },
      ),
    /1Password discovery found 0 matching github-ci-vowen-release-app-private-key items in the vowen-security vault\./u,
  )

  // 4. Incomplete metadata (no onePassword lookup) with 0 items falls back to attended setup
  resetMocks()
  mockState.discoverHandler = () => []
  const fallbackAnswers = ['personal', 'user', 'anthropic-acct', '']
  let idx = 0
  const fallbackMissing = await setupCredentials(
    ['anthropic-api-key', '--source', 'one-password'],
    {
      migrate: makeFakeMigrate(),
      question: async () => fallbackAnswers[idx++] ?? '',
      terminal: () => true,
    },
  )
  assert.equal(fallbackMissing.exitCode, 0)

  // 5. Incomplete setup metadata even when 1Password returns 1 item hits metadata error and falls back
  resetMocks()
  mockState.discoverHandler = () => [
    {
      category: 'API Credential',
      id: 'item-anthropic',
      tags: ['vowen', 'anthropic', 'api-key'],
      title: 'anthropic-api-key',
      vault: 'Private',
    },
  ]
  idx = 0
  const fallbackIncomplete = await setupCredentials(
    ['anthropic-api-key', '--source', 'one-password'],
    {
      migrate: makeFakeMigrate(),
      question: async () => fallbackAnswers[idx++] ?? '',
      terminal: () => true,
    },
  )
  assert.equal(fallbackIncomplete.exitCode, 0)
})

test('CLI entrypoint runs setupCredentials via node --import registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-credentials-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const scriptPath = path.resolve(
    process.cwd(),
    '.vowen/scripts/setup/credentials.mts',
  )
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier, context)
  },
})
`,
  )

  const run = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath, '--list', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(run.status, 0, run.stderr)
  const parsed = JSON.parse(run.stdout) as {
    data: Array<{ definitionId: string }>
    exitCode: number
    ok: boolean
  }
  assert.equal(parsed.ok, true)
  assert.equal(parsed.exitCode, 0)
  assert.equal(parsed.data.length, CREDENTIAL_DEFINITIONS.length)
})
