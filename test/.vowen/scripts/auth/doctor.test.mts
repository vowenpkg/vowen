import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { credentialBindingId } from '../../../../.vowen/scripts/auth/identity.mts'
import type { KeychainDiagnostic } from '../../../../.vowen/scripts/auth/keychain/diagnostics.mts'
import type {
  CredentialBinding,
  CredentialLocalPrincipal,
  CredentialProfile,
} from '../../../../.vowen/scripts/auth/types.mts'
import { CREDENTIAL_PROFILE_SCHEMA_VERSION } from '../../../../.vowen/scripts/auth/types.mts'

interface DoctorMockState {
  diagnostic: KeychainDiagnostic
  principal: CredentialLocalPrincipal
  profile: CredentialProfile | undefined
}

const DEFAULT_PRINCIPAL: CredentialLocalPrincipal = {
  id: 'uid:501',
  username: 'tester',
}

const MOCK_KEY = Symbol.for('vowen.auth.doctor.test.mocks')
const mockState: DoctorMockState = {
  diagnostic: {
    attribution: 'unknown',
    credentialValuesRead: false,
    evidenceScope: 'system-logs',
    lookbackMinutes: 5,
    status: 'no-recent-denial',
  },
  principal: DEFAULT_PRINCIPAL,
  profile: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const DOCTOR_PATH = path.join(SCRIPTS_DIR, 'auth/doctor.mts')
const DOCTOR_URL = pathToFileURL(DOCTOR_PATH).href

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_QUERY = '?auth-doctor-mock=1'

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('auth/profile.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.auth.doctor.test.mocks')]
export async function readCredentialProfile() {
  return state.profile
}
`,
  ],
  [
    `${scriptUrl('auth/identity.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('auth/identity.mts')}'
const state = globalThis[Symbol.for('vowen.auth.doctor.test.mocks')]
export const assertCredentialProfileOwner = real.assertCredentialProfileOwner
export function currentLocalPrincipal() {
  return state.principal
}
`,
  ],
  [
    `${scriptUrl('auth/keychain/diagnostics.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.auth.doctor.test.mocks')]
export function runKeychainDiagnostic() {
  return state.diagnostic
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === DOCTOR_URL) {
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

const doctor = await import('../../../../.vowen/scripts/auth/doctor.mts')

function makeProfile(
  overrides: Partial<CredentialProfile> = {},
): CredentialProfile {
  const binding: CredentialBinding = {
    definitionId: 'anthropic-api-key',
    localPrincipal: DEFAULT_PRINCIPAL,
    provider: 'anthropic',
    purpose: 'api-key',
    realm: 'global',
    scope: 'personal',
    storage: 'fnox',
    subject: { account: 'tester@example.com', kind: 'user' },
  }
  const bindingId = credentialBindingId(binding)
  return {
    bindings: [{ binding, bindingId, state: 'stored' }],
    identities: [],
    localPrincipal: DEFAULT_PRINCIPAL,
    revision: 3,
    schemaVersion: CREDENTIAL_PROFILE_SCHEMA_VERSION,
    selections: [{ bindingId, definitionId: 'anthropic-api-key' }],
    ...overrides,
  }
}

test.beforeEach(() => {
  mockState.principal = DEFAULT_PRINCIPAL
  mockState.profile = undefined
  mockState.diagnostic = {
    attribution: 'unknown',
    credentialValuesRead: false,
    evidenceScope: 'system-logs',
    lookbackMinutes: 5,
    status: 'no-recent-denial',
  }
})

test('inspectCredentialProfile reports unconfigured, configured bindings, and undeclared selections', () => {
  const missing = doctor.inspectCredentialProfile(undefined, DEFAULT_PRINCIPAL)
  assert.equal(missing.exitCode, 1)
  assert.deepEqual(missing.data, {
    credentialValuesRead: false,
    status: 'unconfigured',
  })
  assert.match(missing.error ?? '', /Credential setup is missing/u)

  const configured = doctor.inspectCredentialProfile(
    makeProfile(),
    DEFAULT_PRINCIPAL,
  )
  assert.deepEqual(configured, {
    data: {
      bindings: [
        {
          definitionId: 'anthropic-api-key',
          scope: 'personal',
          storage: 'fnox',
          verification: 'stored',
        },
      ],
      credentialValuesRead: false,
      providerAvailabilityChecked: false,
      revision: 3,
      status: 'configured',
    },
    exitCode: 0,
  })

  assert.throws(
    () =>
      doctor.inspectCredentialProfile(
        makeProfile({
          selections: [
            {
              bindingId: 'a'.repeat(64),
              definitionId: 'undeclared-definition',
            },
          ],
        }),
        DEFAULT_PRINCIPAL,
      ),
    /undeclared selection/u,
  )
})

test('runCredentialDoctor handles --keychain, profile inspection, and invalid args', async () => {
  const keychainResult = await doctor.runCredentialDoctor(['--keychain'])
  assert.deepEqual(keychainResult, {
    data: mockState.diagnostic,
    exitCode: 0,
  })

  mockState.profile = makeProfile()
  const profileResult = await doctor.runCredentialDoctor([])
  assert.equal(profileResult.exitCode, 0)
  assert.equal((profileResult.data as { status: string }).status, 'configured')

  await assert.rejects(
    () => doctor.runCredentialDoctor(['--unknown']),
    /Unknown option '--unknown'/u,
  )
})

test('CLI entrypoint executes fail-soft under isMainModule via node --import preload', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-auth-doctor-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const preloadPath = path.join(dir, 'preload.mjs')
  const diagUrl = scriptUrl('auth/keychain/diagnostics.mts')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
const mockUrl = ${JSON.stringify(`${diagUrl}?cli-mock=1`)}
const targetUrl = ${JSON.stringify(DOCTOR_URL)}
const diagUrl = ${JSON.stringify(diagUrl)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === diagUrl) {
        return { ...resolved, url: mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === mockUrl) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`export function runKeychainDiagnostic() {
          return {
            status: 'no-recent-denial',
            lookbackMinutes: 5,
            evidenceScope: 'system-logs',
            attribution: 'unknown',
            credentialValuesRead: false,
          }
        }\`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const run = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, DOCTOR_PATH, '--keychain', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(run.status, 0, run.stderr)
  const parsed = JSON.parse(run.stdout) as {
    data: KeychainDiagnostic
    exitCode: number
  }
  assert.equal(parsed.exitCode, 0)
  assert.equal(parsed.data.status, 'no-recent-denial')
})
