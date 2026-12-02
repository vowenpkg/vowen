import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after, describe } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { CredentialRequest } from '../../../../../.vowen/scripts/auth/request.mts'
import type {
  CredentialLocalPrincipal,
  CredentialProfile,
} from '../../../../../.vowen/scripts/auth/types.mts'

interface CredentialsMockState {
  fnoxValues: Map<string, string | undefined>
  principal: CredentialLocalPrincipal
  profile: CredentialProfile | undefined
  requests:
    | ((
        definitions: readonly string[],
        profile: CredentialProfile,
        principal: CredentialLocalPrincipal,
      ) => readonly CredentialRequest[])
    | undefined
  seenDefinitions: string[][]
}

const MOCK_KEY = Symbol.for('vowen.ci.local.credentials.test.mocks')
const DEFAULT_PRINCIPAL: CredentialLocalPrincipal = {
  id: 'uid:1000',
  username: 'alice',
}
const DEFAULT_PROFILE: CredentialProfile = {
  bindings: [],
  identities: [],
  localPrincipal: DEFAULT_PRINCIPAL,
  revision: 1,
  schemaVersion: 1,
  selections: [],
}

const mockState: CredentialsMockState = {
  fnoxValues: new Map(),
  principal: DEFAULT_PRINCIPAL,
  profile: DEFAULT_PROFILE,
  requests: undefined,
  seenDefinitions: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ci/local/credentials.mts'),
).href

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_QUERY = '?local-ci-credentials-mock=1'

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('auth/fnox-store.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.ci.local.credentials.test.mocks')]
export function readFnoxCredential(bindingId) {
  return state.fnoxValues.get(bindingId)
}
`,
  ],
  [
    `${scriptUrl('auth/identity.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.ci.local.credentials.test.mocks')]
export function currentLocalPrincipal() {
  return state.principal
}
`,
  ],
  [
    `${scriptUrl('auth/profile.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.ci.local.credentials.test.mocks')]
export async function readCredentialProfile() {
  return state.profile
}
`,
  ],
  [
    `${scriptUrl('auth/request.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.ci.local.credentials.test.mocks')]
export function credentialRequests(definitions, profile, principal) {
  state.seenDefinitions.push([...definitions])
  return state.requests(definitions, profile, principal)
}
`,
  ],
])

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const wrapperSource = WRAPPER_SOURCES.get(url)
    if (wrapperSource !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source: wrapperSource,
      }
    }
    return nextLoad(url, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const { loadLocalCiFnoxCredentials } =
  await import('../../../../../.vowen/scripts/ci/local/credentials.mts')

function writeWorkflowFixture(
  t: test.TestContext,
  yaml: string,
): {
  root: string
  workflow: string
} {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-creds-test-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const workflow = 'ci.yml'
  writeFileSync(path.join(root, workflow), yaml, 'utf8')
  return { root, workflow }
}

function makeRequest(
  environment: string,
  bindingId: string,
  storage: 'fnox' | 'managed-keychain' = 'fnox',
): CredentialRequest {
  return {
    environment,
    record: {
      binding: {
        definitionId: 'github-ci-bot-gpg-private-key',
        localPrincipal: DEFAULT_PRINCIPAL,
        provider: 'github',
        purpose: 'bot-gpg-private-key',
        realm: 'github.com',
        scope: 'vowen-security',
        storage,
        subject: { account: 'vowen-bot', kind: 'service-account' },
      },
      bindingId,
      state: 'stored',
    },
  }
}

describe('loadLocalCiFnoxCredentials', () => {
  test.beforeEach(() => {
    mockState.fnoxValues.clear()
    mockState.principal = DEFAULT_PRINCIPAL
    mockState.profile = DEFAULT_PROFILE
    mockState.requests = () => []
    mockState.seenDefinitions.length = 0
  })

  test('returns empty null-prototype object when workflow only uses GITHUB_TOKEN or variable fallbacks', async t => {
    const { root, workflow } = writeWorkflowFixture(
      t,
      `
name: CI
on: push
jobs:
  test:
    runs-on: ubuntu-latest
    env:
      GH: \${{ secrets.GITHUB_TOKEN }}
      APPLE_ID: \${{ secrets.APPLE_ID }}
    steps:
      - run: echo ok
`,
    )
    mockState.profile = undefined

    const credentials = await loadLocalCiFnoxCredentials({
      environment: {},
      root,
      workflow,
    })

    assert.equal(Object.getPrototypeOf(credentials), null)
    assert.deepEqual(Object.entries(credentials), [])
    assert.equal(mockState.seenDefinitions.length, 0)
  })

  test('rejects undeclared workflow secrets not in the CI credential catalog', async t => {
    const { root, workflow } = writeWorkflowFixture(
      t,
      `
name: CI
on: push
jobs:
  test:
    runs-on: ubuntu-latest
    env:
      UNDECLARED: \${{ secrets.UNDECLARED_CI_SECRET }}
    steps:
      - run: echo ok
`,
    )

    await assert.rejects(
      () => loadLocalCiFnoxCredentials({ environment: {}, root, workflow }),
      /Credential definition is unavailable\. Where: UNDECLARED_CI_SECRET/,
    )
  })

  test('rejects when declared secrets exist but credential profile is missing', async t => {
    const { root, workflow } = writeWorkflowFixture(
      t,
      `
name: CI
on: push
jobs:
  test:
    runs-on: ubuntu-latest
    env:
      KEY: \${{ secrets.BOT_GPG_PRIVATE_KEY }}
    steps:
      - run: echo ok
`,
    )
    mockState.profile = undefined

    await assert.rejects(
      () => loadLocalCiFnoxCredentials({ environment: {}, root, workflow }),
      /Credential profile is missing/,
    )
  })

  test('resolves credentials from environment override and fnox storage', async t => {
    const { root, workflow } = writeWorkflowFixture(
      t,
      `
name: CI
on: push
jobs:
  test:
    runs-on: ubuntu-latest
    env:
      GPG: \${{ secrets.BOT_GPG_PRIVATE_KEY }}
      SOCKET: \${{ secrets.SOCKET_API_TOKEN }}
    steps:
      - run: echo ok
`,
    )
    const gpgBindingId = 'a'.repeat(64)
    const socketBindingId = 'b'.repeat(64)
    mockState.fnoxValues.set(socketBindingId, 'fnox-socket-secret')
    mockState.requests = () => [
      makeRequest('BOT_GPG_PRIVATE_KEY', gpgBindingId, 'fnox'),
      makeRequest('SOCKET_API_TOKEN', socketBindingId, 'fnox'),
    ]

    const credentials = await loadLocalCiFnoxCredentials({
      environment: { BOT_GPG_PRIVATE_KEY: 'env-gpg-secret' },
      root,
      workflow,
    })

    assert.equal(Object.getPrototypeOf(credentials), null)
    assert.deepEqual(mockState.seenDefinitions, [
      ['github-ci-bot-gpg-private-key', 'github-ci-socket-api-token'],
    ])
    assert.equal(credentials['BOT_GPG_PRIVATE_KEY'], 'env-gpg-secret')
    assert.equal(credentials['SOCKET_API_TOKEN'], 'fnox-socket-secret')
  })

  test('throws when value is unavailable in environment and fnox or storage is not fnox', async t => {
    const { root, workflow } = writeWorkflowFixture(
      t,
      `
name: CI
on: push
jobs:
  test:
    runs-on: ubuntu-latest
    env:
      GPG: \${{ secrets.BOT_GPG_PRIVATE_KEY }}
    steps:
      - run: echo ok
`,
    )
    const bindingId = 'c'.repeat(64)
    mockState.requests = () => [
      makeRequest('BOT_GPG_PRIVATE_KEY', bindingId, 'fnox'),
    ]

    await assert.rejects(
      () => loadLocalCiFnoxCredentials({ environment: {}, root, workflow }),
      /Credential is unavailable\. Where: BOT_GPG_PRIVATE_KEY/,
    )

    mockState.fnoxValues.set(bindingId, 'should-not-be-read')
    mockState.requests = () => [
      makeRequest('BOT_GPG_PRIVATE_KEY', bindingId, 'managed-keychain'),
    ]

    await assert.rejects(
      () => loadLocalCiFnoxCredentials({ environment: {}, root, workflow }),
      /Credential is unavailable\. Where: BOT_GPG_PRIVATE_KEY/,
    )
  })
})
