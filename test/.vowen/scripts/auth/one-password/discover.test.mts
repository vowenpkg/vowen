import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { CredentialOperationError } from '../../../../../.vowen/scripts/auth/operation-error.mts'

const MOCK_KEY = Symbol.for('vowen.test.onePasswordDiscoverMocks')

interface SpawnResponse {
  status: number | null
  stdout?: string | undefined
  error?: Error | undefined
}

interface DiscoverMockState {
  spawnCalls: Array<{
    command: string
    args: string[]
    options: Record<string, unknown> | undefined
  }>
  spawnHandler: (
    command: string,
    args: string[],
    options?: Record<string, unknown>,
  ) => SpawnResponse
  withReadBehavior: 'passthrough' | 'throw-non-op'
}

const mockState: DiscoverMockState = {
  spawnCalls: [],
  spawnHandler: () => ({ status: 0, stdout: '[]' }),
  withReadBehavior: 'passthrough',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.onePasswordDiscoverMocks')]
          export function spawnSync(command, args, options) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.onePasswordDiscoverMocks')]
          export async function withOnePasswordRead(_account, _args, operation) {
            if (state.withReadBehavior === 'throw-non-op') {
              throw new Error('unexpected wrapper failure')
            }
            return await operation()
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/auth/one-password/discover.mts',
      )
    ) {
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:child-process' }
      }
      if (specifier === './request.mts') {
        return { shortCircuit: true, url: 'mock:request' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const discover =
  await import('../../../../../.vowen/scripts/auth/one-password/discover.mts')

test.after(() => {
  hooks.deregister()
})

function resetMocks(): void {
  mockState.spawnCalls = []
  mockState.spawnHandler = () => ({ status: 0, stdout: '[]' })
  mockState.withReadBehavior = 'passthrough'
}

test('onePasswordAccountArgs handles discovery failures, caching, undefined match, and env override', async t => {
  resetMocks()
  const prevAccount = process.env['ONE_PASSWORD_ACCOUNT']
  delete process.env['ONE_PASSWORD_ACCOUNT']
  t.after(() => {
    if (prevAccount === undefined) {
      delete process.env['ONE_PASSWORD_ACCOUNT']
    } else {
      process.env['ONE_PASSWORD_ACCOUNT'] = prevAccount
    }
  })

  // Timeout during account list
  mockState.spawnHandler = () => ({
    status: null,
    error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
  })
  await assert.rejects(
    () => discover.onePasswordAccountArgs(),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // Non-zero status
  mockState.spawnHandler = () => ({ status: 1, stdout: '[]' })
  await assert.rejects(
    () => discover.onePasswordAccountArgs(),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // Invalid JSON
  mockState.spawnHandler = () => ({ status: 0, stdout: '{bad' })
  await assert.rejects(
    () => discover.onePasswordAccountArgs(),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // Non-array JSON
  mockState.spawnHandler = () => ({ status: 0, stdout: '{}' })
  await assert.rejects(
    () => discover.onePasswordAccountArgs(),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // Valid array with matching vowen URL (caches result)
  mockState.spawnCalls = []
  mockState.spawnHandler = () => ({
    status: 0,
    stdout: JSON.stringify([
      { url: 123 },
      { url: 'https://other.1password.com' },
      { url: 'https://team.Vowen.1password.com' },
    ]),
  })
  assert.deepEqual(await discover.onePasswordAccountArgs(), [
    '--account',
    'https://team.Vowen.1password.com',
  ])
  // Second call uses cached vowenAccount without spawning
  assert.deepEqual(await discover.onePasswordAccountArgs(), [
    '--account',
    'https://team.Vowen.1password.com',
  ])
  assert.equal(mockState.spawnCalls.length, 1)

  // Child process check for no-match (undefined) account list case
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-op-discover-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const hookPath = path.join(dir, 'hook.mjs')
  const discoverUrl = pathToFileURL(
    fileURLToPath(
      new URL(
        '../../../../../.vowen/scripts/auth/one-password/discover.mts',
        import.meta.url,
      ),
    ),
  ).href
  writeFileSync(
    hookPath,
    `
      import { registerHooks } from 'node:module'
      registerHooks({
        load(url, context, nextLoad) {
          if (url === 'mock:child') {
            return {
              format: 'module',
              shortCircuit: true,
              source: 'export function spawnSync() { return { status: 0, stdout: undefined } }',
            }
          }
          if (url === 'mock:req') {
            return {
              format: 'module',
              shortCircuit: true,
              source: 'export async function withOnePasswordRead(_a, _b, op) { return await op() }',
            }
          }
          return nextLoad(url, context)
        },
        resolve(specifier, context, nextResolve) {
          if (context.parentURL?.endsWith('/.vowen/scripts/auth/one-password/discover.mts')) {
            if (specifier === '../../process/child-process.mts') return { shortCircuit: true, url: 'mock:child' }
            if (specifier === './request.mts') return { shortCircuit: true, url: 'mock:req' }
          }
          return nextResolve(specifier, context)
        },
      })
    `,
  )
  const child = nodeSpawnSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(hookPath).href,
      '--input-type=module',
      '-e',
      `const { onePasswordAccountArgs } = await import(${JSON.stringify(discoverUrl)}); console.log(JSON.stringify(await onePasswordAccountArgs()));`,
    ],
    { encoding: 'utf8', env: { ...process.env, ONE_PASSWORD_ACCOUNT: '' } },
  )
  assert.equal(child.status, 0)
  assert.equal(child.stdout.trim(), '[]')

  // Env override takes precedence
  process.env['ONE_PASSWORD_ACCOUNT'] = 'override.1password.com'
  assert.deepEqual(await discover.onePasswordAccountArgs(), [
    '--account',
    'override.1password.com',
  ])
})

test('discoverItemsByTags, discoverItemsInVault, and discoverItemByTags handle empty, error, and parsed payloads', async t => {
  resetMocks()
  const prevAccount = process.env['ONE_PASSWORD_ACCOUNT']
  process.env['ONE_PASSWORD_ACCOUNT'] = 'test.1password.com'
  t.after(() => {
    if (prevAccount === undefined) {
      delete process.env['ONE_PASSWORD_ACCOUNT']
    } else {
      process.env['ONE_PASSWORD_ACCOUNT'] = prevAccount
    }
  })

  assert.deepEqual(await discover.discoverItemsByTags([]), [])
  assert.deepEqual(await discover.discoverItemsInVault('   '), [])

  // Timeout error
  mockState.spawnHandler = () => ({
    status: null,
    error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
  })
  await assert.rejects(
    () => discover.discoverItemsByTags(['vowen']),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // Non-zero status
  mockState.spawnHandler = () => ({ status: 2, stdout: '' })
  await assert.rejects(
    () => discover.discoverItemsByTags(['vowen']),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // Invalid JSON
  mockState.spawnHandler = () => ({ status: 0, stdout: 'not-json' })
  await assert.rejects(
    () => discover.discoverItemsByTags(['vowen']),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // Non-array JSON
  mockState.spawnHandler = () => ({ status: 0, stdout: '{"ok":true}' })
  await assert.rejects(
    () => discover.discoverItemsByTags(['vowen']),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // Undefined stdout falls back to '[]'
  mockState.spawnHandler = () => ({ status: 0, stdout: undefined })
  assert.equal(await discover.discoverItemByTags(['vowen']), undefined)

  // Mixed valid & invalid item entries
  mockState.spawnHandler = () => ({
    status: 0,
    stdout: JSON.stringify([
      null,
      'bad',
      { id: 1, title: 'no-string-id' },
      {
        id: 'id-1',
        title: 'First Item',
        category: 42,
        tags: 'bad',
        vault: null,
      },
      {
        id: 'id-2',
        title: 'Second Item',
        category: 'API_CREDENTIAL',
        tags: ['vowen', 99, 'npm'],
        vault: { name: 'Engineering' },
      },
      {
        id: 'id-3',
        title: 'Third Item',
        vault: { name: 123 },
      },
    ]),
  })
  const items = await discover.discoverItemsByTags(['vowen', 'npm'])
  assert.equal(items.length, 3)
  assert.equal(items[0]?.category, '')
  assert.deepEqual(items[0]?.tags, [])
  assert.equal(items[0]?.vault, '')
  assert.equal(items[1]?.category, 'API_CREDENTIAL')
  assert.deepEqual(items[1]?.tags, ['vowen', 'npm'])
  assert.equal(items[1]?.vault, 'Engineering')
  assert.equal(items[2]?.vault, '')

  // discoverItemByTags returns undefined when > 1 match and item when 1 match
  assert.equal(await discover.discoverItemByTags(['vowen']), undefined)
  mockState.spawnHandler = () => ({
    status: 0,
    stdout: JSON.stringify([
      { id: 'only-id', title: 'Only Item', vault: { name: 'Private' } },
    ]),
  })
  const single = await discover.discoverItemByTags(['vowen'])
  assert.equal(single?.id, 'only-id')

  // Non-CredentialOperationError from wrapper is normalized
  mockState.withReadBehavior = 'throw-non-op'
  await assert.rejects(
    () => discover.discoverItemsByTags(['vowen']),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )
})

test('discoverItemsForCredential filters by titlePatterns and falls back to vault search', async t => {
  resetMocks()
  const prevAccount = process.env['ONE_PASSWORD_ACCOUNT']
  process.env['ONE_PASSWORD_ACCOUNT'] = 'test.1password.com'
  t.after(() => {
    if (prevAccount === undefined) {
      delete process.env['ONE_PASSWORD_ACCOUNT']
    } else {
      process.env['ONE_PASSWORD_ACCOUNT'] = prevAccount
    }
  })

  // Tagged items match without vault
  mockState.spawnHandler = () => ({
    status: 0,
    stdout: JSON.stringify([
      { id: '1', title: 'GitHub_Token Main', vault: { name: 'Team Vault' } },
      { id: '2', title: 'Other', vault: { name: 'Personal' } },
    ]),
  })
  const byTitle = await discover.discoverItemsForCredential(['vowen'], {
    titlePatterns: ['github-token-main'],
  })
  assert.deepEqual(
    byTitle.map((item: { id: string }) => item.id),
    ['1'],
  )

  // Empty titlePatterns returns all tagged items; empty result returns []
  const allTagged = await discover.discoverItemsForCredential(['vowen'], {
    titlePatterns: [],
  })
  assert.equal(allTagged.length, 2)

  // Tagged items match with vault filter directly
  const taggedInVault = await discover.discoverItemsForCredential(['vowen'], {
    vault: 'team_vault',
  })
  assert.deepEqual(
    taggedInVault.map((item: { id: string }) => item.id),
    ['1'],
  )

  // Tagged items missing from target vault -> falls back to discoverItemsInVault
  mockState.spawnHandler = (_cmd, args) => {
    if (args.includes('--tags=vowen')) {
      return { status: 0, stdout: '[]' }
    }
    return {
      status: 0,
      stdout: JSON.stringify([
        { id: '3', title: 'Deploy Key', vault: { name: 'Release Vault' } },
        { id: '4', title: 'Deploy Key', vault: { name: 'Other Vault' } },
      ]),
    }
  }
  const fallback = await discover.discoverItemsForCredential(['vowen'], {
    vault: 'release-vault',
    titlePatterns: ['deploy_key'],
  })
  assert.deepEqual(
    fallback.map((item: { id: string }) => item.id),
    ['3'],
  )

  // No tagged items and no vault -> []
  mockState.spawnHandler = () => ({ status: 0, stdout: '[]' })
  assert.deepEqual(await discover.discoverItemsForCredential(['vowen']), [])
})

test('opItemFieldNames parses labels and handles errors', async t => {
  resetMocks()
  const prevAccount = process.env['ONE_PASSWORD_ACCOUNT']
  process.env['ONE_PASSWORD_ACCOUNT'] = 'test.1password.com'
  t.after(() => {
    if (prevAccount === undefined) {
      delete process.env['ONE_PASSWORD_ACCOUNT']
    } else {
      process.env['ONE_PASSWORD_ACCOUNT'] = prevAccount
    }
  })

  mockState.spawnHandler = () => ({
    status: 0,
    stdout: JSON.stringify({
      fields: [{ label: 'token' }, { label: '' }, { label: 42 }, { id: 'x' }],
    }),
  })
  assert.deepEqual(await discover.opItemFieldNames('item-1'), ['token'])

  // Undefined stdout / missing fields -> []
  mockState.spawnHandler = () => ({ status: 0, stdout: undefined })
  assert.deepEqual(await discover.opItemFieldNames('item-1'), [])

  // Timeout
  mockState.spawnHandler = () => ({
    status: null,
    error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
  })
  await assert.rejects(
    () => discover.opItemFieldNames('item-1'),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // Non-zero status
  mockState.spawnHandler = () => ({ status: 1, stdout: '{}' })
  await assert.rejects(
    () => discover.opItemFieldNames('item-1'),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // Invalid JSON
  mockState.spawnHandler = () => ({ status: 0, stdout: '{invalid' })
  await assert.rejects(
    () => discover.opItemFieldNames('item-1'),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // Non-CredentialOperationError from wrapper
  mockState.withReadBehavior = 'throw-non-op'
  await assert.rejects(
    () => discover.opItemFieldNames('item-1'),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )
})
