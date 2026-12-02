import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { CredentialAddress } from '../../../../../.vowen/scripts/auth/types.mts'

interface CredentialsMockState {
  omitEnvironmentFor?: string | undefined
  readCatalogCredential?:
    | ((id: string) => Promise<string | undefined>)
    | undefined
  readSecret?:
    | ((address: CredentialAddress) => Promise<string | undefined>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.ai.provider-credentials.test.mocks')
const mockState: CredentialsMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/provider/credentials.mts'),
).href
const CATALOG_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'auth/catalog.mts'),
).href
const KEYCHAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'auth/keychain/store.mts'),
).href
const RESOLVE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'auth/resolve.mts'),
).href
const MOCK_QUERY = '?provider-credentials-mock=1'

const CATALOG_WRAPPER_SOURCE = `
import * as realCatalog from ${JSON.stringify(CATALOG_URL)}
const state = globalThis[Symbol.for('vowen.ai.provider-credentials.test.mocks')]
export const CLAUDE_KEYCHAIN_ACCOUNT = realCatalog.CLAUDE_KEYCHAIN_ACCOUNT
export const CLAUDE_KEYCHAIN_SERVICE = realCatalog.CLAUDE_KEYCHAIN_SERVICE
export function credentialDefinition(id) {
  if (state.omitEnvironmentFor === id) {
    return { definitionId: id }
  }
  return realCatalog.credentialDefinition(id)
}
`

const KEYCHAIN_WRAPPER_SOURCE = `
const state = globalThis[Symbol.for('vowen.ai.provider-credentials.test.mocks')]
export async function readSecret(address) {
  if (state.readSecret) {
    return await state.readSecret(address)
  }
  return undefined
}
`

const RESOLVE_WRAPPER_SOURCE = `
const state = globalThis[Symbol.for('vowen.ai.provider-credentials.test.mocks')]
export async function readCatalogCredential(id) {
  if (state.readCatalogCredential) {
    return await state.readCatalogCredential(id)
  }
  return undefined
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === TARGET_URL ||
      context.parentURL?.startsWith(`${TARGET_URL}?`)
    ) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === CATALOG_URL ||
        resolved.url === KEYCHAIN_URL ||
        resolved.url === RESOLVE_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${CATALOG_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: CATALOG_WRAPPER_SOURCE,
      }
    }
    if (url === `${KEYCHAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: KEYCHAIN_WRAPPER_SOURCE,
      }
    }
    if (url === `${RESOLVE_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: RESOLVE_WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  CLAUDE_KEYCHAIN_ACCOUNT,
  CLAUDE_KEYCHAIN_SERVICE,
  CREDENTIAL_SLOTS,
  isUnderTest,
  readCredential,
  readKeychainCredential,
  readNpmRegistryToken,
  storeCredentialCommand,
} = await import('../../../../../.vowen/scripts/ai/provider/credentials.mts')

describe('provider-credentials', () => {
  let savedVitest: string | undefined
  let savedVitestWorkerId: string | undefined

  beforeEach(() => {
    savedVitest = process.env['VITEST']
    savedVitestWorkerId = process.env['VITEST_WORKER_ID']
    delete process.env['VITEST']
    delete process.env['VITEST_WORKER_ID']
    mockState.omitEnvironmentFor = undefined
    mockState.readCatalogCredential = undefined
    mockState.readSecret = undefined
  })

  afterEach(() => {
    if (savedVitest === undefined) {
      delete process.env['VITEST']
    } else {
      process.env['VITEST'] = savedVitest
    }
    if (savedVitestWorkerId === undefined) {
      delete process.env['VITEST_WORKER_ID']
    } else {
      process.env['VITEST_WORKER_ID'] = savedVitestWorkerId
    }
  })

  it('re-exports Claude keychain constants and maps all CREDENTIAL_SLOTS', () => {
    assert.equal(CLAUDE_KEYCHAIN_SERVICE, 'Claude Code-credentials')
    assert.equal(CLAUDE_KEYCHAIN_ACCOUNT, 'claudeAiOauth')

    assert.deepEqual(CREDENTIAL_SLOTS, {
      anthropicApiKey: {
        definitionId: 'anthropic-api-key',
        envVar: 'ANTHROPIC_API_KEY',
      },
      claudeOauthToken: {
        definitionId: 'claude-oauth-token',
        envVar: 'CLAUDE_CODE_OAUTH_TOKEN',
      },
      fireworksAccountId: {
        definitionId: 'fireworks-account-id',
        envVar: 'FIREWORKS_ACCOUNT_ID',
      },
      fireworksApiKey: {
        definitionId: 'fireworks-api-key',
        envVar: 'FIREWORKS_API_KEY',
      },
      githubCopilotToken: {
        definitionId: 'github-copilot-token',
        envVar: 'GITHUB_COPILOT_TOKEN',
      },
      opencodeGoApiKey: {
        definitionId: 'opencode-go-api-key',
        envVar: 'OPENCODE_GO_API_KEY',
      },
      opencodeZenApiKey: {
        definitionId: 'opencode-zen-api-key',
        envVar: 'OPENCODE_API_KEY',
      },
      syntheticApiKey: {
        definitionId: 'synthetic-api-key',
        envVar: 'SYNTHETIC_API_KEY',
      },
      typesafeApiKey: {
        definitionId: 'typesafe-api-key',
        envVar: 'TYPESAFE_API_KEY',
      },
    })
  })

  it('detects test runner environment via isUnderTest', () => {
    assert.equal(isUnderTest({}), false)
    assert.equal(isUnderTest({ VITEST: '' }), false)
    assert.equal(isUnderTest({ VITEST: '1' }), true)
    assert.equal(isUnderTest({ VITEST_WORKER_ID: '2' }), true)

    assert.equal(isUnderTest(), false)
    process.env['VITEST'] = 'true'
    assert.equal(isUnderTest(), true)
  })

  it('skips keychain reads when under test and delegates when not under test', async () => {
    const calls: CredentialAddress[] = []
    mockState.readSecret = async address => {
      calls.push(address)
      return `secret:${address.service}/${address.account}`
    }

    process.env['VITEST'] = '1'
    assert.equal(await readNpmRegistryToken(), undefined)
    assert.equal(
      await readKeychainCredential({ account: 'acct', service: 'svc' }),
      undefined,
    )
    assert.equal(calls.length, 0)

    delete process.env['VITEST']
    assert.equal(
      await readNpmRegistryToken(),
      'secret:socket-vowen-npm-registry/registry-token',
    )
    assert.equal(
      await readKeychainCredential({ account: 'acct', service: 'svc' }),
      'secret:svc/acct',
    )
    assert.deepEqual(calls, [
      { account: 'registry-token', service: 'socket-vowen-npm-registry' },
      { account: 'acct', service: 'svc' },
    ])
  })

  it('reads catalog credentials and formats storeCredentialCommand', async () => {
    const seenIds: string[] = []
    mockState.readCatalogCredential = async id => {
      seenIds.push(id)
      return `token-for-${id}`
    }

    assert.equal(
      await readCredential('fireworksApiKey'),
      'token-for-fireworks-api-key',
    )
    assert.equal(
      await readCredential('syntheticApiKey'),
      'token-for-synthetic-api-key',
    )
    assert.deepEqual(seenIds, ['fireworks-api-key', 'synthetic-api-key'])

    assert.equal(
      storeCredentialCommand('anthropicApiKey'),
      'pnpm run setup:credentials -- anthropic-api-key',
    )
  })

  it('throws at load when a credential definition lacks an environment source', () => {
    const hookScript = `
      import { registerHooks } from 'node:module'
      import path from 'node:path'
      import { pathToFileURL } from 'node:url'
      const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
      const TARGET_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'ai/provider/credentials.mts')).href
      const CATALOG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'auth/catalog.mts')).href
      const MOCK_QUERY = '?bad-catalog=1'
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (context.parentURL === TARGET_URL) {
            const resolved = nextResolve(specifier, context)
            if (resolved.url === CATALOG_URL) {
              return { ...resolved, url: resolved.url + MOCK_QUERY }
            }
            return resolved
          }
          return nextResolve(specifier, context)
        },
        load(url, context, nextLoad) {
          if (url === CATALOG_URL + MOCK_QUERY) {
            return {
              format: 'module',
              shortCircuit: true,
              source: \`
                export const CLAUDE_KEYCHAIN_ACCOUNT = 'a'
                export const CLAUDE_KEYCHAIN_SERVICE = 's'
                export function credentialDefinition() { return undefined }
              \`,
            }
          }
          return nextLoad(url, context)
        },
      })
      await import(TARGET_URL)
    `
    const result = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', hookScript],
      { encoding: 'utf8' },
    )
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Provider credential definition is invalid\./)
  })
})
