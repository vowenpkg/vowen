import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { CredentialOperationError } from '../../../../.vowen/scripts/auth/operation-error.mts'

interface SpawnSyncResult {
  error?: Error | undefined
  status: number | null
  stdout?: unknown
}

interface ResolversMockState {
  accountArgs: string[]
  onePasswordReadCalls: Array<Record<string, unknown>>
  onePasswordReadValue: string | undefined
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => SpawnSyncResult
  withReadCalls: Array<{ account: string; args: readonly string[] }>
}

const MOCK_KEY = Symbol.for('vowen.test.authResolversMocks')

const mockState: ResolversMockState = {
  accountArgs: [],
  onePasswordReadCalls: [],
  onePasswordReadValue: undefined,
  spawnCalls: [],
  spawnHandler: () => ({ status: 0, stdout: '' }),
  withReadCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:auth-resolvers-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authResolversMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:auth-resolvers-op-discover') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authResolversMocks')]
          export async function onePasswordAccountArgs() {
            return [...state.accountArgs]
          }
        `,
      }
    }
    if (url === 'mock:auth-resolvers-op-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authResolversMocks')]
          export async function withOnePasswordRead(account, args, operation) {
            state.withReadCalls.push({ account, args })
            return await operation()
          }
        `,
      }
    }
    if (url === 'mock:auth-resolvers-one-password') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authResolversMocks')]
          export async function readOnePasswordField(lookup) {
            state.onePasswordReadCalls.push(lookup)
            return state.onePasswordReadValue
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/auth/resolvers.mts')) {
      if (specifier === '../process/child-process.mts') {
        return {
          shortCircuit: true,
          url: 'mock:auth-resolvers-child-process',
        }
      }
      if (specifier === './one-password/discover.mts') {
        return {
          shortCircuit: true,
          url: 'mock:auth-resolvers-op-discover',
        }
      }
      if (specifier === './one-password/request.mts') {
        return {
          shortCircuit: true,
          url: 'mock:auth-resolvers-op-request',
        }
      }
      if (specifier === './one-password.mts') {
        return {
          shortCircuit: true,
          url: 'mock:auth-resolvers-one-password',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  DEFAULT_SECRET_RESOLVERS,
  SECRET_RESOLVER_NAMES,
  secretResolversFromSetting,
} = await import('../../../../.vowen/scripts/auth/resolvers.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.accountArgs = []
  mockState.onePasswordReadCalls.length = 0
  mockState.onePasswordReadValue = undefined
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => ({ status: 0, stdout: '' })
  mockState.withReadCalls.length = 0
}

function writeVowenSettings(repoRoot: string, value: unknown): void {
  const dir = path.join(repoRoot, '.config', 'repo')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'vowen.json'), JSON.stringify(value), 'utf8')
}

test('secretResolversFromSetting falls back to default for missing or invalid configs', async t => {
  resetMocks()
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-resolvers-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))

  assert.deepEqual(DEFAULT_SECRET_RESOLVERS, ['one-password'])
  assert.deepEqual(SECRET_RESOLVER_NAMES, [
    'one-password',
    'bitwarden',
    'vault',
    'aws-secrets-manager',
  ])

  assert.deepEqual(
    (await secretResolversFromSetting(root)).map(r => r.name),
    ['one-password'],
  )

  writeVowenSettings(root, { credentials: null })
  assert.deepEqual(
    (await secretResolversFromSetting(root)).map(r => r.name),
    ['one-password'],
  )

  writeVowenSettings(root, { credentials: ['invalid'] })
  assert.deepEqual(
    (await secretResolversFromSetting(root)).map(r => r.name),
    ['one-password'],
  )

  writeVowenSettings(root, {
    credentials: { secretResolvers: ['vault', 42] },
  })
  assert.deepEqual(
    (await secretResolversFromSetting(root)).map(r => r.name),
    ['one-password'],
  )
})

test('secretResolversFromSetting builds configured resolvers and filters unknown names', async t => {
  resetMocks()
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-resolvers-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))

  writeVowenSettings(root, {
    credentials: {
      secretResolvers: [
        'one-password',
        'bitwarden',
        'unknown-provider',
        'vault',
        'aws-secrets-manager',
      ],
    },
  })

  const resolvers = await secretResolversFromSetting(root)
  assert.deepEqual(
    resolvers.map(r => r.name),
    ['one-password', 'bitwarden', 'vault', 'aws-secrets-manager'],
  )
})

test('one-password resolver diagnose and discover handle all outcomes', async t => {
  resetMocks()
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-resolvers-op-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const [op] = await secretResolversFromSetting(root)
  assert.ok(op)

  mockState.accountArgs = ['--account', 'team.1password.com']
  mockState.spawnHandler = () => ({ status: 0, stdout: '  alice@vowen.dev \n' })
  assert.equal(await op.diagnose(), 'connected as alice@vowen.dev')
  assert.deepEqual(mockState.withReadCalls, [
    {
      account: 'team.1password.com',
      args: ['whoami', '--account', 'team.1password.com'],
    },
  ])

  mockState.accountArgs = []
  const enoent = Object.assign(new Error('not found'), { code: 'ENOENT' })
  mockState.spawnHandler = () => ({ error: enoent, status: null })
  assert.equal(await op.diagnose(), '1Password CLI not on PATH')

  const etimedout = Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })
  mockState.spawnHandler = () => ({ error: etimedout, status: 0 })
  await assert.rejects(() => op.diagnose(), CredentialOperationError)

  mockState.spawnHandler = () => ({ error: new Error('plain'), status: 1 })
  await assert.rejects(() => op.diagnose(), CredentialOperationError)

  mockState.onePasswordReadValue = 'op-secret'
  assert.equal(
    await op.discover({ fieldLabels: ['token'], tags: ['vowen'] }),
    'op-secret',
  )
  assert.deepEqual(mockState.onePasswordReadCalls[0], {
    fieldLabels: ['token'],
    tags: ['vowen'],
  })

  assert.equal(
    await op.discover({
      fieldLabels: ['token'],
      tags: ['vowen'],
      titlePatterns: ['API Token'],
      vault: 'Eng',
    }),
    'op-secret',
  )
  assert.deepEqual(mockState.onePasswordReadCalls[1], {
    fieldLabels: ['token'],
    tags: ['vowen'],
    titlePatterns: ['API Token'],
    vault: 'Eng',
  })
})

test('bitwarden, vault, and aws-secrets-manager resolvers handle diagnose and discover', async t => {
  resetMocks()
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-resolvers-all-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  writeVowenSettings(root, {
    credentials: {
      secretResolvers: ['bitwarden', 'vault', 'aws-secrets-manager'],
    },
  })

  const [bw, vault, aws] = await secretResolversFromSetting(root)
  assert.ok(bw && vault && aws)

  // Missing / non-zero / non-string / whitespace stdout cases in cliOut
  mockState.spawnHandler = () => ({ status: 1, stdout: 'ignored' })
  assert.equal(await bw.diagnose(), 'bw CLI not on PATH')
  assert.equal(await vault.diagnose(), 'vault CLI not on PATH')
  assert.equal(await aws.diagnose(), 'aws CLI not authed')

  mockState.spawnHandler = () => ({ status: 0, stdout: '   ' })
  assert.equal(await bw.diagnose(), 'bw CLI not on PATH')

  mockState.spawnHandler = () => ({ status: 0, stdout: null })
  assert.equal(await vault.diagnose(), 'vault CLI not on PATH')

  // Connected / authed diagnose output (including truncation > 120 chars)
  const longText = 'x'.repeat(150)
  mockState.spawnHandler = () => ({ status: 0, stdout: ` ${longText}\n` })
  assert.equal(await bw.diagnose(), `bw status: ${'x'.repeat(120)}`)
  assert.equal(await vault.diagnose(), 'x'.repeat(120))
  mockState.spawnHandler = () => ({ status: 0, stdout: '123456789012\n' })
  assert.equal(await aws.diagnose(), 'aws account 123456789012')

  // Bitwarden discover
  assert.equal(
    await bw.discover({ fieldLabels: ['password'], tags: [] }),
    undefined,
  )
  assert.equal(
    await bw.discover({ fieldLabels: ['password'], tags: ['a', 'b'] }),
    undefined,
  )
  mockState.spawnHandler = () => ({ status: 0, stdout: 'bw-secret\n' })
  assert.equal(
    await bw.discover({ fieldLabels: ['password'], tags: ['item-123'] }),
    'bw-secret',
  )
  assert.deepEqual(mockState.spawnCalls.at(-1)?.args, [
    'get',
    'password',
    'item-123',
  ])

  // Vault discover
  assert.equal(
    await vault.discover({ fieldLabels: ['token'], tags: [] }),
    undefined,
  )
  assert.equal(
    await vault.discover({ fieldLabels: [], tags: ['secret/app'] }),
    undefined,
  )
  mockState.spawnHandler = () => ({ status: 0, stdout: 'vault-secret\n' })
  assert.equal(
    await vault.discover({ fieldLabels: ['token'], tags: ['secret/app'] }),
    'vault-secret',
  )
  assert.deepEqual(mockState.spawnCalls.at(-1)?.args, [
    'kv',
    'get',
    '-field=token',
    'secret/app',
  ])

  // AWS discover
  assert.equal(
    await aws.discover({ fieldLabels: ['token'], tags: [] }),
    undefined,
  )
  assert.equal(
    await aws.discover({ fieldLabels: [], tags: ['prod/api-key'] }),
    undefined,
  )
  mockState.spawnHandler = () => ({ status: 0, stdout: 'aws-secret\n' })
  assert.equal(
    await aws.discover({ fieldLabels: ['token'], tags: ['prod/api-key'] }),
    'aws-secret',
  )
  assert.deepEqual(mockState.spawnCalls.at(-1)?.args, [
    'secretsmanager',
    'get-secret-value',
    '--secret-id',
    'prod/api-key',
    '--query',
    'SecretString',
    '--output',
    'text',
  ])
})
