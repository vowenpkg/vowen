import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'

import { CI_CREDENTIAL_DEFINITIONS } from '../../../../../.vowen/scripts/auth/catalog.mts'
import { credentialBindingId } from '../../../../../.vowen/scripts/auth/identity.mts'
import { CREDENTIAL_PROFILE_SCHEMA_VERSION } from '../../../../../.vowen/scripts/auth/types.mts'
import type {
  CredentialBinding,
  CredentialBindingRecord,
  CredentialLocalPrincipal,
  CredentialProfile,
} from '../../../../../.vowen/scripts/auth/types.mts'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface MintMockState {
  fnoxValues: Map<string, string | undefined>
  principal: CredentialLocalPrincipal
  profile: CredentialProfile | undefined
  repoRoot: string
  safeEnv: Readonly<Record<string, string | undefined>> | undefined
  spawnCalls: SpawnCall[]
  spawnExitCode: number
}

const STATE_SYMBOL = Symbol.for('vowen.test.githubCredentialsMint.state')
const globals = globalThis as Record<symbol, unknown>

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-mint-test-'))
const defaultPrincipal: CredentialLocalPrincipal = {
  id: 'uid:1000',
  username: 'tester',
}

const state: MintMockState = {
  fnoxValues: new Map(),
  principal: defaultPrincipal,
  profile: undefined,
  repoRoot: tempRoot,
  safeEnv: { HOME: '/tmp/home', EXTRA_SECRET: 'should-be-cleared' },
  spawnCalls: [],
  spawnExitCode: 0,
}
globals[STATE_SYMBOL] = state

const safeEnvMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.githubCredentialsMint.state')
export function safeProcessEnv() {
  return globalThis[sym].safeEnv
}
`)}`

const childProcessMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.githubCredentialsMint.state')
export async function spawn(command, args, options) {
  globalThis[sym].spawnCalls.push({ command, args, options })
  return { code: globalThis[sym].spawnExitCode }
}
`)}`

const fnoxMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.githubCredentialsMint.state')
export function readFnoxCredential(bindingId) {
  return globalThis[sym].fnoxValues.get(bindingId)
}
`)}`

const identityMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.githubCredentialsMint.state')
export function currentLocalPrincipal() {
  return globalThis[sym].principal
}
`)}`

const profileMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.githubCredentialsMint.state')
export async function readCredentialProfile() {
  return globalThis[sym].profile
}
`)}`

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.githubCredentialsMint.state')
export const REPO_ROOT = globalThis[sym].repoRoot
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/github/credentials/mint.mts')
    ) {
      if (specifier === '../../process/safe-env.mts') {
        return { shortCircuit: true, url: safeEnvMockUrl }
      }
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: childProcessMockUrl }
      }
      if (specifier === '../../auth/fnox-store.mts') {
        return { shortCircuit: true, url: fnoxMockUrl }
      }
      if (specifier === '../../auth/identity.mts') {
        return { shortCircuit: true, url: identityMockUrl }
      }
      if (specifier === '../../auth/profile.mts') {
        return { shortCircuit: true, url: profileMockUrl }
      }
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: pathsMockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
  delete globals[STATE_SYMBOL]
})

const {
  githubAppMinterLaunch,
  launchGithubAppMinter,
  mintLocalGithubAppToken,
} = await import('../../../../../.vowen/scripts/github/credentials/mint.mts')

function makeProfile(
  role: 'pr' | 'release',
  principal: CredentialLocalPrincipal,
): {
  profile: CredentialProfile
  clientBindingId: string
  keyBindingId: string
} {
  const prefix = role === 'pr' ? 'VOWEN_PR' : 'VOWEN_RELEASE'
  const clientEnv = `${prefix}_CLIENT_ID`
  const keyEnv = `${prefix}_APP_PRIVATE_KEY`
  const clientDef = CI_CREDENTIAL_DEFINITIONS.find(
    d => d.environment?.name === clientEnv,
  )!
  const keyDef = CI_CREDENTIAL_DEFINITIONS.find(
    d => d.environment?.name === keyEnv,
  )!

  const makeRecord = (
    def: (typeof CI_CREDENTIAL_DEFINITIONS)[number],
  ): CredentialBindingRecord => {
    const binding: CredentialBinding = {
      definitionId: def.definitionId,
      localPrincipal: principal,
      provider: def.provider,
      purpose: def.purpose,
      realm: 'github.com',
      scope: 'vowen-security',
      storage: 'fnox',
      subject: def.setupSubject!,
    }
    return {
      binding,
      bindingId: credentialBindingId(binding),
      state: 'stored',
    }
  }

  const clientRecord = makeRecord(clientDef)
  const keyRecord = makeRecord(keyDef)
  const profile: CredentialProfile = {
    bindings: [clientRecord, keyRecord],
    identities: [],
    localPrincipal: principal,
    revision: 1,
    schemaVersion: CREDENTIAL_PROFILE_SCHEMA_VERSION,
    selections: [
      {
        bindingId: clientRecord.bindingId,
        definitionId: clientDef.definitionId,
      },
      { bindingId: keyRecord.bindingId, definitionId: keyDef.definitionId },
    ],
  }
  return {
    profile,
    clientBindingId: clientRecord.bindingId,
    keyBindingId: keyRecord.bindingId,
  }
}

beforeEach(() => {
  state.fnoxValues.clear()
  state.principal = defaultPrincipal
  state.profile = undefined
  state.safeEnv = { HOME: '/tmp/home', EXTRA_SECRET: 'should-be-cleared' }
  state.spawnCalls = []
  state.spawnExitCode = 0
})

test('githubAppMinterLaunch validates repository and absolute output path', () => {
  const deps = {
    root: tempRoot,
    node: '/usr/local/bin/node',
    environment: {},
    realpath: (file: string) => file,
  }

  assert.throws(
    () =>
      githubAppMinterLaunch(
        { role: 'pr', repo: 'not-a-repo', output: '/tmp/out' },
        deps,
      ),
    /GitHub App token request is invalid/,
  )
  assert.throws(
    () =>
      githubAppMinterLaunch(
        { role: 'pr', repo: 'acme/repo', output: 'relative/out' },
        deps,
      ),
    /GitHub App token request is invalid/,
  )
})

test('githubAppMinterLaunch builds environment from env credentials and inspectPermissions', () => {
  const launch = githubAppMinterLaunch(
    {
      role: 'release',
      repo: 'acme/vowen-cli',
      output: '/tmp/out.json',
      inspectPermissions: true,
    },
    {
      root: '/workspace',
      node: '/bin/node',
      environment: {
        HOME: '/Users/tester',
        NODE_EXTRA_CA_CERTS: '/etc/ssl/extra.pem',
        VOWEN_RELEASE_CLIENT_ID: 'client-123',
        VOWEN_RELEASE_APP_PRIVATE_KEY: 'pem-body',
      },
      realpath: (file: string) => `/real${file}`,
    },
  )

  assert.equal(Object.getPrototypeOf(launch), null)
  assert.equal(launch.command, '/real/bin/node')
  assert.deepEqual(launch.args, [
    '/real/real/workspace/.github/actions/vowen/github-release-app-token/mint-app-installation-token.mts',
  ])
  assert.equal(launch.attended, false)
  assert.deepEqual(launch.environment, {
    CREDENTIAL_ROLE: 'release',
    GITHUB_OUTPUT: '/tmp/out.json',
    OWNER: 'acme',
    PERMISSIONS: '{}',
    REPOSITORIES: 'vowen-cli',
    INSPECT_PERMISSIONS: '1',
    HOME: '/Users/tester',
    NODE_EXTRA_CA_CERTS: '/etc/ssl/extra.pem',
    VOWEN_RELEASE_CLIENT_ID: 'client-123',
    VOWEN_RELEASE_APP_PRIVATE_KEY: 'pem-body',
  })
})

test('githubAppMinterLaunch resolves partial env + fnox fallback and rejects missing credentials', () => {
  const { profile, keyBindingId } = makeProfile('pr', defaultPrincipal)
  state.fnoxValues.set(keyBindingId, 'fnox-private-key')
  const keyRecord = profile.bindings.find(
    b => b.binding.definitionId === 'github-ci-vowen-pr-app-private-key',
  )!

  const launch = githubAppMinterLaunch(
    { role: 'pr', repo: 'acme/vowen-cli', output: '/tmp/pr.out' },
    {
      root: '/workspace',
      node: '/bin/node',
      environment: {
        VOWEN_PR_CLIENT_ID: 'env-client-id',
        SSL_CERT_FILE: '/etc/ssl/cert.pem',
      },
      realpath: (file: string) => file,
      credentialRequests: [
        { environment: 'VOWEN_PR_APP_PRIVATE_KEY', record: keyRecord },
      ],
    },
  )

  assert.equal(launch.environment['PERMISSIONS'], '{"contents":"write"}')
  assert.equal(launch.environment['SSL_CERT_FILE'], '/etc/ssl/cert.pem')
  assert.equal(launch.environment['VOWEN_PR_CLIENT_ID'], 'env-client-id')
  assert.equal(
    launch.environment['VOWEN_PR_APP_PRIVATE_KEY'],
    'fnox-private-key',
  )

  assert.throws(
    () =>
      githubAppMinterLaunch(
        { role: 'pr', repo: 'acme/vowen-cli', output: '/tmp/pr.out' },
        {
          root: '/workspace',
          node: '/bin/node',
          environment: {},
          realpath: (file: string) => file,
        },
      ),
    /Credential is unavailable\. Where: VOWEN_PR_APP_PRIVATE_KEY/,
  )
})

test('launchGithubAppMinter scrubs process env, handles attended/unattended stdio, and returns exit code', async () => {
  state.spawnExitCode = 7
  const unattendedCode = await launchGithubAppMinter({
    command: '/bin/node',
    args: ['minter.mjs'],
    environment: { CREDENTIAL_ROLE: 'pr' },
    attended: false,
  })
  assert.equal(unattendedCode, 7)
  assert.equal(state.spawnCalls.length, 1)
  assert.deepEqual(state.spawnCalls[0]!.options['stdio'], [
    'ignore',
    'pipe',
    'pipe',
  ])
  assert.equal(state.spawnCalls[0]!.options['timeout'], 60_000)
  const env0 = state.spawnCalls[0]!.options['env'] as Record<
    string,
    string | undefined
  >
  assert.equal(env0['EXTRA_SECRET'], undefined)
  assert.equal(env0['CREDENTIAL_ROLE'], 'pr')

  state.safeEnv = undefined
  state.spawnExitCode = 0
  const attendedCode = await launchGithubAppMinter({
    command: '/bin/node',
    args: ['minter.mjs'],
    environment: { CREDENTIAL_ROLE: 'release' },
    attended: true,
  })
  assert.equal(attendedCode, 0)
  assert.equal(state.spawnCalls.length, 2)
  assert.deepEqual(state.spawnCalls[1]!.options['stdio'], [
    'inherit',
    'pipe',
    'inherit',
  ])
  assert.equal(state.spawnCalls[1]!.options['timeout'], 180_000)
})

test('mintLocalGithubAppToken rejects missing profile and launches with custom or default dependencies', async () => {
  const { profile, clientBindingId, keyBindingId } = makeProfile(
    'pr',
    defaultPrincipal,
  )

  await assert.rejects(
    () =>
      mintLocalGithubAppToken({
        role: 'pr',
        repo: 'acme/vowen-cli',
        output: '/tmp/token.out',
      }),
    /Credential profile is missing/,
  )

  state.profile = profile
  state.fnoxValues.set(clientBindingId, 'fnox-client')
  state.fnoxValues.set(keyBindingId, 'fnox-key')

  let launched: { command: string; environment: NodeJS.ProcessEnv } | undefined
  const customCode = await mintLocalGithubAppToken(
    {
      role: 'pr',
      repo: 'acme/vowen-cli',
      output: '/tmp/token.out',
    },
    {
      dependencies: {
        root: '/repo',
        node: '/bin/node',
        environment: {},
        realpath: (file: string) => file,
        principal: () => defaultPrincipal,
        profile: async () => profile,
        launch: async req => {
          launched = { command: req.command, environment: req.environment }
          return 0
        },
      },
    },
  )
  assert.equal(customCode, 0)
  assert.equal(launched?.command, '/bin/node')
  assert.equal(launched?.environment['VOWEN_PR_CLIENT_ID'], 'fnox-client')
  assert.equal(launched?.environment['VOWEN_PR_APP_PRIVATE_KEY'], 'fnox-key')

  const minterFile = path.join(
    tempRoot,
    '.github',
    'actions',
    'vowen',
    'github-pr-branch-app-token',
    'mint-app-installation-token.mjs',
  )
  mkdirSync(path.dirname(minterFile), { recursive: true })
  writeFileSync(minterFile, '// minter stub\n')

  state.safeEnv = undefined
  state.spawnExitCode = 3
  const defaultCode = await mintLocalGithubAppToken({
    role: 'pr',
    repo: 'acme/vowen-cli',
    output: '/tmp/token.out',
  })
  assert.equal(defaultCode, 3)
  assert.equal(state.spawnCalls.length, 1)
  assert.equal(state.spawnCalls[0]!.args[0], realpathSync(minterFile))
})
