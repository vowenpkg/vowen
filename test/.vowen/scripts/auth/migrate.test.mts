import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { credentialBindingId } from '../../../../.vowen/scripts/auth/identity.mts'
import { credentialMigrationId } from '../../../../.vowen/scripts/auth/migration.mts'
import type { CredentialMigrationReceipt } from '../../../../.vowen/scripts/auth/migration.mts'
import {
  CREDENTIAL_PROFILE_SCHEMA_VERSION,
  type CredentialBinding,
  type CredentialLocalPrincipal,
  type CredentialProfile,
} from '../../../../.vowen/scripts/auth/types.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/auth/migrate.mts', import.meta.url),
)

interface MigrateMockState {
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.authMigrateMocks')
const mockState: MigrateMockState = {
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:auth-migrate-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:auth-migrate-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authMigrateMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:auth-migrate-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authMigrateMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/auth/migrate.mts')) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:auth-migrate-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:auth-migrate-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:auth-migrate-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { SCRIPT_META, resumeCredentialMigration } =
  await import('../../../../.vowen/scripts/auth/migrate.mts')

test.after(() => {
  hooks.deregister()
})

const PRINCIPAL: CredentialLocalPrincipal = {
  id: 'uid:1000',
  username: 'alice',
}

function makeReceipt(
  principal: CredentialLocalPrincipal = PRINCIPAL,
  state: 'pending' | 'active' = 'pending',
): CredentialMigrationReceipt {
  const binding: CredentialBinding = {
    definitionId: 'anthropic-api-key',
    localPrincipal: principal,
    provider: 'anthropic',
    purpose: 'api-key',
    realm: 'global',
    scope: 'personal',
    storage: 'fnox',
    subject: { account: 'alice@example.com', kind: 'user' },
  }
  const bindingId = credentialBindingId(binding)
  const record = {
    binding,
    bindingId,
    state: 'selected' as const,
  }
  const proposal: CredentialProfile = {
    bindings: [record],
    identities: [],
    localPrincipal: principal,
    revision: 1,
    schemaVersion: CREDENTIAL_PROFILE_SCHEMA_VERSION,
    selections: [{ bindingId, definitionId: 'anthropic-api-key' }],
  }
  const baseline: CredentialProfile = {
    bindings: [],
    identities: [],
    localPrincipal: principal,
    revision: 1,
    schemaVersion: CREDENTIAL_PROFILE_SCHEMA_VERSION,
    selections: [],
  }
  return {
    operationId: credentialMigrationId(proposal),
    schemaVersion: 1,
    proposal,
    baseline,
    completed: state === 'active' ? [bindingId] : [],
    state,
  }
}

function withEnvVars(
  t: test.TestContext,
  entries: Record<string, string | undefined>,
): void {
  const previous = new Map<
    string,
    { had: boolean; value: string | undefined }
  >()
  for (const [key, value] of Object.entries(entries)) {
    previous.set(key, {
      had: Object.hasOwn(process.env, key),
      value: process.env[key],
    })
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  t.after(() => {
    for (const [key, entry] of previous.entries()) {
      if (entry.had && entry.value !== undefined) {
        process.env[key] = entry.value
      } else {
        delete process.env[key]
      }
    }
  })
}

test('entrypoint registers SCRIPT_META and runMain callback invokes resumeCredentialMigration', async () => {
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta, SCRIPT_META)
  assert.match(SCRIPT_META.describe, /Inspect or resume/)
  assert.equal(SCRIPT_META.json, 'result')

  mockState.scriptArgs = []
  await assert.rejects(
    () => entry.fn(),
    /Credential migration requires one operation ID/,
  )
})

test('resumeCredentialMigration validates arguments, operation ID, and profile ownership', async () => {
  const receipt = makeReceipt()

  await assert.rejects(
    () => resumeCredentialMigration([]),
    /Credential migration requires one operation ID/,
  )
  await assert.rejects(
    () => resumeCredentialMigration(['a'.repeat(64), 'b'.repeat(64)]),
    /Credential migration requires one operation ID/,
  )
  await assert.rejects(
    () => resumeCredentialMigration(['bad-id']),
    /Credential migration operation ID is invalid/,
  )

  const otherReceipt = makeReceipt({ id: 'uid:9999', username: 'other' })
  await assert.rejects(
    () =>
      resumeCredentialMigration(['0'.repeat(64)], {
        principal: () => PRINCIPAL,
        read: async () => otherReceipt,
      }),
    /Credential migration path mismatch/,
  )

  const foreignReceipt = makeReceipt({ id: 'uid:2000', username: 'bob' })
  await assert.rejects(
    () =>
      resumeCredentialMigration([foreignReceipt.operationId], {
        principal: () => PRINCIPAL,
        read: async () => foreignReceipt,
      }),
    /Credential owner mismatch/,
  )

  const mixedBaselineReceipt: CredentialMigrationReceipt = {
    ...receipt,
    baseline: foreignReceipt.baseline,
  }
  await assert.rejects(
    () =>
      resumeCredentialMigration([receipt.operationId], {
        principal: () => PRINCIPAL,
        read: async () => mixedBaselineReceipt,
      }),
    /Credential owner mismatch/,
  )
})

test('resumeCredentialMigration inspects metadata by default and applies when --apply is passed', async () => {
  const receipt = makeReceipt()
  let resumeCalls = 0

  const inspected = await resumeCredentialMigration([receipt.operationId], {
    principal: () => PRINCIPAL,
    read: async () => receipt,
    resume: async saved => {
      resumeCalls += 1
      return saved
    },
  })
  assert.equal(resumeCalls, 0)
  assert.deepEqual(inspected, {
    exitCode: 0,
    data: {
      operationId: receipt.operationId,
      status: 'pending',
      applied: false,
      completed: 0,
      total: 1,
      sourceRetained: true,
    },
  })

  const applied = await resumeCredentialMigration(
    [receipt.operationId, '--apply'],
    {
      principal: () => PRINCIPAL,
      read: async () => receipt,
      resume: async saved => {
        resumeCalls += 1
        return {
          ...saved,
          completed: [saved.proposal.bindings[0]!.bindingId],
          state: 'active',
        }
      },
    },
  )
  assert.equal(resumeCalls, 1)
  assert.deepEqual(applied, {
    exitCode: 0,
    data: {
      operationId: receipt.operationId,
      status: 'active',
      applied: true,
      completed: 1,
      total: 1,
      sourceRetained: true,
    },
  })
})

test('resumeCredentialMigration uses default storage, principal, and resume dependencies when omitted', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-auth-migrate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const vowenHome = path.join(dir, 'home')
  const stateDir = path.join(dir, 'state')
  const credDir = path.join(stateDir, 'credentials')
  const migrationsDir = path.join(credDir, 'migrations')
  mkdirSync(migrationsDir, { recursive: true, mode: 0o700 })
  chmodSync(stateDir, 0o700)
  chmodSync(credDir, 0o700)
  chmodSync(migrationsDir, 0o700)

  withEnvVars(t, {
    VOWEN_HOME: vowenHome,
    VOWEN_STATE_DIR: stateDir,
  })

  const uid =
    typeof process.getuid === 'function' ? process.getuid() : undefined
  const username = os.userInfo().username
  const realPrincipal: CredentialLocalPrincipal = {
    id: uid === undefined ? `username:${username}` : `uid:${uid}`,
    username,
  }
  const receipt = makeReceipt(realPrincipal, 'pending')
  const receiptFile = path.join(migrationsDir, `${receipt.operationId}.json`)
  writeFileSync(receiptFile, `${JSON.stringify(receipt)}\n`, { mode: 0o600 })
  chmodSync(receiptFile, 0o600)

  const inspected = await resumeCredentialMigration([receipt.operationId])
  assert.equal(inspected.exitCode, 0)
  assert.deepEqual(inspected.data, {
    operationId: receipt.operationId,
    status: 'pending',
    applied: false,
    completed: 0,
    total: 1,
    sourceRetained: true,
  })

  // Without TTY, default resume hits credentialImporter() which requires a foreground terminal.
  await assert.rejects(
    () => resumeCredentialMigration([receipt.operationId, '--apply']),
    /Credential setup requires a foreground terminal/,
  )
})

test('CLI entrypoint responds to --describe --json in isolated subprocess', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-auth-migrate-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const res = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    {
      cwd: dir,
      encoding: 'utf8',
      timeout: 15_000,
      env: { ...process.env, VOWEN_HOME: dir, VOWEN_STATE_DIR: dir },
    },
  )
  assert.equal(res.status, 0, res.stderr)
  const parsed = JSON.parse(res.stdout) as {
    name: string
    description: string
  }
  assert.equal(parsed.name, 'migrate.mts')
  assert.equal(parsed.description, SCRIPT_META.describe)
})
