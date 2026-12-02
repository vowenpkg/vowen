import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { after, describe, it } from 'node:test'

import { CREDENTIAL_DEFINITIONS as REAL_CREDENTIAL_DEFINITIONS } from '../../../../.vowen/scripts/auth/catalog.mts'
import type { CredentialDefinition } from '../../../../.vowen/scripts/auth/catalog.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface EntryResult {
  exitCode: number
  data: { findings: readonly string[] }
  error?: string | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.credentialBindingsMocks')
const mockState = {
  definitions: REAL_CREDENTIAL_DEFINITIONS as readonly CredentialDefinition[],
  runMainCalls: [] as Array<{
    fn: () => EntryResult
    meta: ScriptMeta
  }>,
  scriptArgs: [] as string[],
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cred-bindings-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:cred-bindings-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.credentialBindingsMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:cred-bindings-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.credentialBindingsMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
        `,
      }
    }
    if (url === 'mock:cred-bindings-catalog') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.credentialBindingsMocks')]
          export const CREDENTIAL_DEFINITIONS = new Proxy([], {
            get(_target, prop, receiver) {
              return Reflect.get(state.definitions, prop, state.definitions)
            },
            has(_target, prop) {
              return Reflect.has(state.definitions, prop)
            },
            ownKeys() {
              return Reflect.ownKeys(state.definitions)
            },
            getOwnPropertyDescriptor(_target, prop) {
              return Reflect.getOwnPropertyDescriptor(state.definitions, prop)
            },
          })
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/credential-bindings-are-scoped.mts',
      )
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:cred-bindings-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:cred-bindings-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:cred-bindings-script-output' }
      }
      if (specifier === '../auth/catalog.mts') {
        return { shortCircuit: true, url: 'mock:cred-bindings-catalog' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { SCRIPT_META, inspectCredentialDefinitions } =
  await import('../../../../.vowen/scripts/check/credential-bindings-are-scoped.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeDefinition(
  overrides: Partial<CredentialDefinition> = {},
): CredentialDefinition {
  return {
    allowedScopes: ['personal'],
    allowedStorage: ['managed-keychain'],
    definitionId: 'sample-token',
    provider: 'github',
    purpose: 'api-token',
    realm: { kind: 'fixed', value: 'github.com' },
    subjectKinds: ['user'],
    ...overrides,
  }
}

describe('inspectCredentialDefinitions', () => {
  it('passes for the committed CREDENTIAL_DEFINITIONS catalog', () => {
    assert.deepEqual(
      inspectCredentialDefinitions(REAL_CREDENTIAL_DEFINITIONS),
      [],
    )
  })

  it('throws on invalid catalog keys for definitionId, provider, or purpose', () => {
    assert.throws(
      () =>
        inspectCredentialDefinitions([
          makeDefinition({ definitionId: 'Bad_Id' }),
        ]),
      /Invalid credential definition ID/u,
    )
    assert.throws(
      () =>
        inspectCredentialDefinitions([makeDefinition({ provider: 'BadProv' })]),
      /Invalid credential provider/u,
    )
    assert.throws(
      () =>
        inspectCredentialDefinitions([
          makeDefinition({ purpose: 'BadPurpose' }),
        ]),
      /Invalid credential purpose/u,
    )
  })

  it('reports duplicate definitions, incomplete policies, invalid env names, and missing fixed realms', () => {
    const findings = inspectCredentialDefinitions([
      makeDefinition({ definitionId: 'dup-id' }),
      makeDefinition({
        definitionId: 'dup-id',
        provider: 'other',
      }),
      makeDefinition({
        allowedScopes: [],
        definitionId: 'no-scopes',
        provider: 'p1',
      }),
      makeDefinition({
        allowedStorage: [],
        definitionId: 'no-storage',
        provider: 'p2',
      }),
      makeDefinition({
        definitionId: 'no-subjects',
        provider: 'p3',
        subjectKinds: [],
      }),
      makeDefinition({
        allowedStorage: ['fnox'],
        definitionId: 'bad-env',
        environment: { name: 'invalid-env' },
        provider: 'p4',
      }),
      makeDefinition({
        allowedStorage: ['fnox'],
        definitionId: 'good-env',
        environment: { name: 'VALID_ENV_1' },
        provider: 'p5',
      }),
      makeDefinition({
        allowedStorage: ['fnox'],
        definitionId: 'missing-realm',
        provider: 'p6',
        realm: { kind: 'fixed', value: '' },
      }),
    ])

    assert.deepEqual(findings, [
      'Duplicate credential definition: dup-id',
      'Incomplete binding policy: no-scopes',
      'Incomplete binding policy: no-storage',
      'Incomplete binding policy: no-subjects',
      'Invalid environment mapping: bad-env',
      'Missing fixed realm: missing-realm',
    ])
  })

  it('detects managed-keychain address collisions and ignores non-colliding pairs', () => {
    const findings = inspectCredentialDefinitions([
      makeDefinition({
        allowedScopes: ['personal', 'vowen-security'],
        definitionId: 'def-a',
        realm: { kind: 'fixed', value: 'example.com' },
      }),
      makeDefinition({
        allowedScopes: ['personal'],
        definitionId: 'def-b-same-fixed',
        realm: { kind: 'fixed', value: 'example.com' },
      }),
      makeDefinition({
        allowedScopes: ['vowen-security'],
        definitionId: 'def-c-right-required',
        realm: { kind: 'required' },
      }),
      makeDefinition({
        allowedScopes: ['vowen-security'],
        definitionId: 'def-d-other-realm',
        realm: { kind: 'fixed', value: 'other.example.com' },
      }),
      makeDefinition({
        allowedScopes: ['personal'],
        allowedStorage: ['fnox'],
        definitionId: 'def-e-not-keychain',
        realm: { kind: 'fixed', value: 'example.com' },
      }),
      makeDefinition({
        allowedScopes: ['personal'],
        definitionId: 'def-f-other-purpose',
        purpose: 'oauth-token',
        realm: { kind: 'fixed', value: 'example.com' },
      }),
      makeDefinition({
        allowedScopes: ['personal'],
        definitionId: 'def-g-other-provider',
        provider: 'gitlab',
        realm: { kind: 'fixed', value: 'example.com' },
      }),
      makeDefinition({
        allowedScopes: ['personal'],
        definitionId: 'def-h-left-required',
        realm: { kind: 'required' },
      }),
      makeDefinition({
        allowedScopes: ['personal'],
        definitionId: 'def-i-matches-left-required',
        realm: { kind: 'fixed', value: 'distinct.example.com' },
      }),
    ])

    assert.deepEqual(findings, [
      'Managed address collision: def-a, def-b-same-fixed',
      'Managed address collision: def-a, def-c-right-required',
      'Managed address collision: def-a, def-h-left-required',
      'Managed address collision: def-b-same-fixed, def-h-left-required',
      'Managed address collision: def-c-right-required, def-d-other-realm',
      'Managed address collision: def-h-left-required, def-i-matches-left-required',
    ])
  })
})

describe('entrypoint integration', () => {
  it('registers SCRIPT_META and returns exitCode 0 when catalog is valid', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    const call = mockState.runMainCalls[0]!
    assert.equal(call.meta, SCRIPT_META)
    assert.equal(SCRIPT_META.json, 'result')

    mockState.definitions = REAL_CREDENTIAL_DEFINITIONS
    mockState.scriptArgs = ['--quiet']
    const result = call.fn()
    assert.equal(result.exitCode, 0)
    assert.deepEqual(result.data.findings, [])
    assert.equal(result.error, undefined)
  })

  it('returns exitCode 1 with diagnostic error when catalog has invalid policies', () => {
    const call = mockState.runMainCalls[0]!
    mockState.definitions = [
      makeDefinition({ definitionId: 'dup-entry' }),
      makeDefinition({ definitionId: 'dup-entry', provider: 'other' }),
    ]
    mockState.scriptArgs = []

    const result = call.fn()
    assert.equal(result.exitCode, 1)
    assert.deepEqual(result.data.findings, [
      'Duplicate credential definition: dup-entry',
    ])
    assert.match(
      result.error ?? '',
      /Credential catalog failed\. Where: declared bindings\. Saw 1 invalid policies/u,
    )
  })
})
