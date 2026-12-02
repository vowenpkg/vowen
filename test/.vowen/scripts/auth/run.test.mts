import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { credentialBindingId } from '../../../../.vowen/scripts/auth/identity.mts'
import {
  CREDENTIAL_PROFILE_SCHEMA_VERSION,
  type CredentialBinding,
  type CredentialLocalPrincipal,
  type CredentialProfile,
} from '../../../../.vowen/scripts/auth/types.mts'

interface RunMockState {
  env: Record<string, string | undefined> | undefined
  fnoxValues: Record<string, string | undefined>
  principal: CredentialLocalPrincipal
  profile: CredentialProfile | undefined
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnCode: number | null
}

const MOCK_KEY = Symbol.for('vowen.test.authRunMocks')
const TEST_PRINCIPAL: CredentialLocalPrincipal = {
  id: 'uid:501',
  username: 'tester',
}

function makeFnoxProfile(
  definitionId: string,
  provider: string,
  purpose: string,
  realm = 'global',
): CredentialProfile {
  const binding: CredentialBinding = {
    definitionId,
    localPrincipal: TEST_PRINCIPAL,
    provider,
    purpose,
    realm,
    scope: 'personal',
    storage: 'fnox',
    subject: { account: 'default', kind: 'user' },
  }
  const bindingId = credentialBindingId(binding)
  return {
    bindings: [{ binding, bindingId, state: 'stored' }],
    identities: [],
    localPrincipal: TEST_PRINCIPAL,
    revision: 1,
    schemaVersion: CREDENTIAL_PROFILE_SCHEMA_VERSION,
    selections: [{ bindingId, definitionId }],
  }
}

const mockState: RunMockState = {
  env: {},
  fnoxValues: {},
  principal: TEST_PRINCIPAL,
  profile: undefined,
  spawnCalls: [],
  spawnCode: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:auth-run-safe-env') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authRunMocks')]
          export function safeProcessEnv() {
            return state.env
          }
        `,
      }
    }
    if (url === 'mock:auth-run-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authRunMocks')]
          export async function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return {
              code: state.spawnCode,
              signal: null,
              stdout: '',
              stderr: '',
            }
          }
        `,
      }
    }
    if (url === 'mock:auth-run-fnox-store') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authRunMocks')]
          export function readFnoxCredential(bindingId) {
            return state.fnoxValues[bindingId]
          }
        `,
      }
    }
    if (url === 'mock:auth-run-identity') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authRunMocks')]
          export * from ${JSON.stringify(
            new URL(
              '../../../../.vowen/scripts/auth/identity.mts',
              import.meta.url,
            ).href,
          )}
          export function currentLocalPrincipal() {
            return state.principal
          }
        `,
      }
    }
    if (url === 'mock:auth-run-profile') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authRunMocks')]
          export async function readCredentialProfile() {
            return state.profile
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/auth/run.mts')) {
      if (specifier === '../process/safe-env.mts') {
        return { shortCircuit: true, url: 'mock:auth-run-safe-env' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:auth-run-child-process' }
      }
      if (specifier === './fnox-store.mts') {
        return { shortCircuit: true, url: 'mock:auth-run-fnox-store' }
      }
      if (specifier === './identity.mts') {
        return { shortCircuit: true, url: 'mock:auth-run-identity' }
      }
      if (specifier === './profile.mts') {
        return { shortCircuit: true, url: 'mock:auth-run-profile' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { runCredentialCommand, runWithCredentials, SCRIPT_META } =
  await import('../../../../.vowen/scripts/auth/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.env = {}
  mockState.fnoxValues = {}
  mockState.principal = TEST_PRINCIPAL
  mockState.profile = undefined
  mockState.spawnCalls.length = 0
  mockState.spawnCode = 0
}

test('SCRIPT_META exposes expected metadata', () => {
  assert.equal(SCRIPT_META.json, 'result')
  assert.match(SCRIPT_META.help, /--exec/)
})

test('runWithCredentials rejects missing, empty, or flag-like --exec commands', async () => {
  const deps = {
    environment: {},
    launch: async () => 0,
    principal: () => TEST_PRINCIPAL,
    profile: async () =>
      makeFnoxProfile('anthropic-api-key', 'anthropic', 'api-key'),
    read: () => undefined,
  }

  for (const argv of [
    ['anthropic-api-key'],
    ['--exec', 'echo'],
    ['anthropic-api-key', '--exec'],
    ['anthropic-api-key', '--exec', '--bad-flag'],
  ]) {
    await assert.rejects(() => runWithCredentials(argv, deps), {
      message: /Credential command is incomplete/,
    })
  }
})

test('runWithCredentials rejects missing profile', async () => {
  await assert.rejects(
    () =>
      runWithCredentials(['anthropic-api-key', '--exec', 'node', '-v'], {
        environment: {},
        launch: async () => 0,
        principal: () => TEST_PRINCIPAL,
        profile: async () => undefined,
        read: () => undefined,
      }),
    { message: /Credential profile is missing/ },
  )
})

test('runWithCredentials injects requested credentials and passthrough env only', async () => {
  const profile = makeFnoxProfile('anthropic-api-key', 'anthropic', 'api-key')
  const bindingId = profile.bindings[0]!.bindingId
  const launched: Array<{
    args: string[]
    command: string
    env: NodeJS.ProcessEnv
  }> = []

  const result = await runWithCredentials(
    ['anthropic-api-key', '--exec', 'node', '-e', 'process.exit(0)'],
    {
      environment: {
        LANG: 'en_US.UTF-8',
        PATH: '/usr/bin',
        SECRET_LEAK: 'do-not-forward',
      },
      launch: async (command, args, env) => {
        launched.push({ args, command, env })
        return 0
      },
      principal: () => TEST_PRINCIPAL,
      profile: async () => profile,
      read: id => (id === bindingId ? 'sk-ant-test' : undefined),
    },
  )

  assert.deepEqual(result, { data: { requested: 1 }, exitCode: 0 })
  assert.equal(launched.length, 1)
  assert.equal(launched[0]!.command, 'node')
  assert.deepEqual(launched[0]!.args, ['-e', 'process.exit(0)'])
  assert.equal(launched[0]!.env['ANTHROPIC_API_KEY'], 'sk-ant-test')
  assert.equal(launched[0]!.env['LANG'], 'en_US.UTF-8')
  assert.equal(launched[0]!.env['PATH'], '/usr/bin')
  assert.equal(launched[0]!.env['SECRET_LEAK'], undefined)
})

test('runWithCredentials prefers environment value over fnox read and fails when absent', async () => {
  const profile = makeFnoxProfile('anthropic-api-key', 'anthropic', 'api-key')
  let readCalled = false
  let launchedEnv: NodeJS.ProcessEnv | undefined

  const res = await runWithCredentials(
    ['anthropic-api-key', '--exec', 'echo', 'ok'],
    {
      environment: { ANTHROPIC_API_KEY: 'env-override' },
      launch: async (_cmd, _args, env) => {
        launchedEnv = env
        return 3
      },
      principal: () => TEST_PRINCIPAL,
      profile: async () => profile,
      read: () => {
        readCalled = true
        return 'fnox-val'
      },
    },
  )

  assert.equal(res.exitCode, 3)
  assert.equal(readCalled, false)
  assert.equal(launchedEnv?.['ANTHROPIC_API_KEY'], 'env-override')

  await assert.rejects(
    () =>
      runWithCredentials(['anthropic-api-key', '--exec', 'echo', 'ok'], {
        environment: {},
        launch: async () => 0,
        principal: () => TEST_PRINCIPAL,
        profile: async () => profile,
        read: () => undefined,
      }),
    { message: /Credential is unavailable\. Where: ANTHROPIC_API_KEY/ },
  )
})

test('runCredentialCommand wires default dependencies and falls back null exit code to 1', async () => {
  resetMocks()
  const profile = makeFnoxProfile('anthropic-api-key', 'anthropic', 'api-key')
  const bindingId = profile.bindings[0]!.bindingId
  mockState.profile = profile
  mockState.fnoxValues[bindingId] = 'fnox-token'
  mockState.env = undefined
  mockState.spawnCode = null

  const result = await runCredentialCommand([
    'anthropic-api-key',
    '--exec',
    'echo',
    'hi',
  ])

  assert.deepEqual(result, { data: { requested: 1 }, exitCode: 1 })
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]!.command, 'echo')
  assert.deepEqual(mockState.spawnCalls[0]!.args, ['hi'])
  assert.equal(
    (mockState.spawnCalls[0]!.options['env'] as NodeJS.ProcessEnv)[
      'ANTHROPIC_API_KEY'
    ],
    'fnox-token',
  )
})

test('run.mts executes runMain when invoked as main module', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-auth-run-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  const runUrl = pathToFileURL(path.resolve('.vowen/scripts/auth/run.mts')).href
  const identityUrl = pathToFileURL(
    path.resolve('.vowen/scripts/auth/identity.mts'),
  ).href

  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
const targetParent = ${JSON.stringify(runUrl)}
const identityReal = ${JSON.stringify(identityUrl)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:child-safe-env') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function safeProcessEnv() { return { ANTHROPIC_API_KEY: "cli-token", LANG: "C" } }',
      }
    }
    if (url === 'mock:child-spawn') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export async function spawn() { return { code: 0, signal: null, stdout: "", stderr: "" } }',
      }
    }
    if (url === 'mock:child-profile') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { credentialBindingId } from \${JSON.stringify(identityReal)}
          const principal = { id: "uid:1", username: "cli" }
          const binding = {
            definitionId: "anthropic-api-key",
            localPrincipal: principal,
            provider: "anthropic",
            purpose: "api-key",
            realm: "global",
            scope: "personal",
            storage: "fnox",
            subject: { account: "default", kind: "user" },
          }
          const bindingId = credentialBindingId(binding)
          export async function readCredentialProfile() {
            return {
              bindings: [{ binding, bindingId, state: "stored" }],
              identities: [],
              localPrincipal: principal,
              revision: 1,
              schemaVersion: 1,
              selections: [{ bindingId, definitionId: "anthropic-api-key" }],
            }
          }
        \`,
      }
    }
    if (url === 'mock:child-identity') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export * from \${JSON.stringify(identityReal)}
          export function currentLocalPrincipal() { return { id: "uid:1", username: "cli" } }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetParent) {
      if (specifier === '../process/safe-env.mts') return { shortCircuit: true, url: 'mock:child-safe-env' }
      if (specifier === '../process/child-process.mts') return { shortCircuit: true, url: 'mock:child-spawn' }
      if (specifier === './profile.mts') return { shortCircuit: true, url: 'mock:child-profile' }
      if (specifier === './identity.mts') return { shortCircuit: true, url: 'mock:child-identity' }
    }
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const child = spawnSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(preloadPath).href,
      '.vowen/scripts/auth/run.mts',
      'anthropic-api-key',
      '--exec',
      'echo',
      'hello',
    ],
    { encoding: 'utf8' },
  )

  assert.equal(child.status, 0, child.stderr)
})
