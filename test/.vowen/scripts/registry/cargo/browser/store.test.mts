import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  CREDENTIAL_PROFILE_SCHEMA_VERSION,
  type CredentialBinding,
  type CredentialLocalPrincipal,
  type CredentialProfile,
} from '../../../../../../.vowen/scripts/auth/types.mts'
import {
  credentialBindingId,
  currentLocalPrincipal,
} from '../../../../../../.vowen/scripts/auth/identity.mts'
import {
  clearPath,
  setPath,
} from '../../../../../../.vowen/scripts/paths/runtime.mts'
import {
  CRATES_CREDENTIAL_DEFINITION,
  CRATES_CREDENTIAL_LIFETIME_MS,
  invalidateCratesBrowserCredential,
  normalizeCratesCredentialNames,
  persistCratesBrowserCredential,
  readCratesBrowserToken,
  validateCratesCredentialEnvelope,
  type CratesCredentialEnvelope,
} from '../../../../../../.vowen/scripts/registry/cargo/browser/store.mts'

const NOW = 1_750_000_000_000

function makeEnvelope(
  overrides: Partial<CratesCredentialEnvelope> = {},
): CratesCredentialEnvelope {
  return {
    schemaVersion: 1,
    token: 'cio_valid_token_123',
    tokenId: 42,
    account: 'octocat',
    crates: ['alpha', 'beta'],
    permissions: ['trusted-publishing'],
    createdAt: new Date(NOW - 1000).toISOString(),
    expiresAt: new Date(NOW + 60_000).toISOString(),
    ...overrides,
  }
}

function makeBinding(
  principal: CredentialLocalPrincipal,
  overrides: Partial<CredentialBinding> = {},
): CredentialBinding {
  return {
    definitionId: CRATES_CREDENTIAL_DEFINITION,
    localPrincipal: principal,
    provider: 'crates',
    purpose: 'api-token',
    realm: 'crates.io',
    scope: 'personal',
    storage: 'managed-keychain',
    subject: { account: 'octocat', kind: 'user' },
    ...overrides,
  }
}

function makeProfile(
  principal: CredentialLocalPrincipal,
  binding: CredentialBinding,
  options: {
    selected?: boolean
    revision?: number
    extraBindings?: CredentialProfile['bindings']
    extraSelections?: CredentialProfile['selections']
  } = {},
): CredentialProfile {
  const bindingId = credentialBindingId(binding)
  const selected = options.selected ?? true
  return {
    schemaVersion: CREDENTIAL_PROFILE_SCHEMA_VERSION,
    revision: options.revision ?? 1,
    localPrincipal: principal,
    identities: [],
    bindings: [
      ...(options.extraBindings ?? []),
      {
        binding,
        bindingId,
        state: selected ? 'selected' : 'stored',
      },
    ],
    selections: [
      ...(options.extraSelections ?? []),
      ...(selected
        ? [{ bindingId, definitionId: CRATES_CREDENTIAL_DEFINITION }]
        : []),
    ],
  }
}

function useTempStateDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-crates-store-'))
  chmodSync(dir, 0o700)
  setPath('socket-state-dir', dir)
  t.after(() => {
    clearPath('socket-state-dir')
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('normalizeCratesCredentialNames sorts valid crate names and rejects invalid inputs', () => {
  assert.deepEqual(normalizeCratesCredentialNames(['zeta', 'Alpha_1', 'b-2']), [
    'Alpha_1',
    'b-2',
    'zeta',
  ])

  const invalidCases: unknown[] = [
    null,
    'alpha',
    [],
    [123],
    [''],
    ['1starts-with-digit'],
    ['has/slash'],
    ['a'.repeat(65)],
    ['dup', 'dup'],
  ]
  for (const input of invalidCases) {
    assert.throws(
      () => normalizeCratesCredentialNames(input as readonly string[]),
      (error: Error & { code?: string }) =>
        error.code === 'CRATES_INTENT_INVALID',
    )
  }
})

test('validateCratesCredentialEnvelope validates envelope shape, lifetime, and crates', () => {
  const valid = makeEnvelope()
  assert.deepEqual(validateCratesCredentialEnvelope(valid, NOW), valid)

  const revoked = makeEnvelope({ revoked: true })
  assert.deepEqual(validateCratesCredentialEnvelope(revoked, NOW), revoked)

  const invalidEnvelopeCases: unknown[] = [
    null,
    undefined,
    { ...valid, schemaVersion: 2 },
    { ...valid, token: 123 },
    { ...valid, token: 'bad_prefix' },
    { ...valid, token: 'cio' },
    { ...valid, tokenId: 0 },
    { ...valid, tokenId: -1 },
    { ...valid, tokenId: 1.5 },
    { ...valid, tokenId: '42' },
    { ...valid, account: 123 },
    { ...valid, account: '-leading-dash' },
    { ...valid, account: 'a'.repeat(65) },
    { ...valid, permissions: 'trusted-publishing' },
    { ...valid, permissions: [] },
    { ...valid, permissions: ['trusted-publishing', 'extra'] },
    { ...valid, permissions: ['other'] },
    { ...valid, createdAt: 123 },
    { ...valid, expiresAt: 123 },
    { ...valid, revoked: false },
  ]
  for (const candidate of invalidEnvelopeCases) {
    assert.throws(
      () => validateCratesCredentialEnvelope(candidate, NOW),
      (error: Error & { code?: string }) =>
        error.code === 'CRATES_CREDENTIAL_INVALID',
    )
  }

  const invalidLifetimeCases: CratesCredentialEnvelope[] = [
    makeEnvelope({ createdAt: 'not-a-date' }),
    makeEnvelope({ expiresAt: 'not-a-date' }),
    makeEnvelope({ createdAt: new Date(NOW + 1).toISOString() }),
    makeEnvelope({
      createdAt: new Date(NOW).toISOString(),
      expiresAt: new Date(NOW).toISOString(),
    }),
    makeEnvelope({
      createdAt: new Date(NOW).toISOString(),
      expiresAt: new Date(
        NOW + CRATES_CREDENTIAL_LIFETIME_MS + 1,
      ).toISOString(),
    }),
  ]
  for (const candidate of invalidLifetimeCases) {
    assert.throws(
      () => validateCratesCredentialEnvelope(candidate, NOW),
      (error: Error & { code?: string }) =>
        error.code === 'CRATES_CREDENTIAL_INVALID',
    )
  }

  assert.throws(
    () =>
      validateCratesCredentialEnvelope({ ...valid, crates: undefined }, NOW),
    (error: Error & { code?: string }) =>
      error.code === 'CRATES_INTENT_INVALID',
  )
})

test('readCratesBrowserToken handles unavailable, invalid, mismatched, revoked, expired, and active tokens', async t => {
  useTempStateDir(t)
  assert.equal(await readCratesBrowserToken(), undefined)

  const principal = currentLocalPrincipal()
  const binding = makeBinding(principal)

  assert.equal(
    await readCratesBrowserToken({
      resolve: async () => ({
        definition: {
          allowedScopes: ['personal'],
          allowedStorage: ['managed-keychain'],
          definitionId: CRATES_CREDENTIAL_DEFINITION,
          provider: 'crates',
          purpose: 'api-token',
          realm: { kind: 'fixed', value: 'crates.io' },
          subjectKinds: ['user'],
        },
        status: 'unavailable',
        reason: 'credential-absent',
      }),
    }),
    undefined,
  )

  const baseResolution = {
    binding,
    definition: {
      allowedScopes: ['personal' as const],
      allowedStorage: ['managed-keychain'],
      definitionId: CRATES_CREDENTIAL_DEFINITION,
      provider: 'crates',
      purpose: 'api-token',
      realm: { kind: 'fixed' as const, value: 'crates.io' },
      subjectKinds: ['user' as const],
    },
    source: 'managed-keychain' as const,
    status: 'resolved' as const,
  }

  assert.equal(
    await readCratesBrowserToken({
      resolve: async () => ({ ...baseResolution, value: '' }),
    }),
    undefined,
  )

  await assert.rejects(
    () =>
      readCratesBrowserToken({
        resolve: async () => ({ ...baseResolution, value: '{not-json' }),
        now: () => NOW,
      }),
    (error: Error & { code?: string }) =>
      error.code === 'CRATES_CREDENTIAL_INVALID',
  )

  await assert.rejects(
    () =>
      readCratesBrowserToken({
        resolve: async () => ({
          ...baseResolution,
          binding: undefined,
          value: JSON.stringify(makeEnvelope()),
        }),
        now: () => NOW,
      }),
    (error: Error & { code?: string }) =>
      error.code === 'CRATES_ACCOUNT_MISMATCH',
  )

  await assert.rejects(
    () =>
      readCratesBrowserToken({
        resolve: async () => ({
          ...baseResolution,
          binding: makeBinding(principal, {
            subject: { account: 'someone-else', kind: 'user' },
          }),
          value: JSON.stringify(makeEnvelope()),
        }),
        now: () => NOW,
      }),
    (error: Error & { code?: string }) =>
      error.code === 'CRATES_ACCOUNT_MISMATCH',
  )

  assert.equal(
    await readCratesBrowserToken({
      resolve: async () => ({
        ...baseResolution,
        value: JSON.stringify(makeEnvelope({ revoked: true })),
      }),
      now: () => NOW,
    }),
    undefined,
  )

  assert.equal(
    await readCratesBrowserToken({
      resolve: async () => ({
        ...baseResolution,
        value: JSON.stringify(
          makeEnvelope({
            createdAt: new Date(NOW - 5000).toISOString(),
            expiresAt: new Date(NOW).toISOString(),
          }),
        ),
      }),
      now: () => NOW,
    }),
    undefined,
  )

  const liveNow = Date.now()
  const activeEnvelope = makeEnvelope({
    createdAt: new Date(liveNow - 5000).toISOString(),
    expiresAt: new Date(liveNow + 60_000).toISOString(),
  })
  assert.equal(
    await readCratesBrowserToken({
      resolve: async () => ({
        ...baseResolution,
        value: JSON.stringify(activeEnvelope),
      }),
    }),
    activeEnvelope.token,
  )
})

test('persistCratesBrowserCredential activates binding when absent and writes envelope', async () => {
  const principal: CredentialLocalPrincipal = {
    id: 'uid:501',
    username: 'alice',
  }
  const envelope = makeEnvelope()
  const binding = makeBinding(principal)
  const expectedId = credentialBindingId(binding)
  let currentProfile: CredentialProfile | undefined
  let activatedArgs: unknown
  let writtenPayload:
    | {
        definitionId: string
        value: string
        resolvedProfile: CredentialProfile | undefined
      }
    | undefined

  await persistCratesBrowserCredential(envelope, {
    principal: () => principal,
    profile: async () => currentProfile,
    activate: async activation => {
      activatedArgs = activation
      currentProfile = {
        schemaVersion: CREDENTIAL_PROFILE_SCHEMA_VERSION,
        revision: 1,
        localPrincipal: principal,
        identities: [],
        bindings: [...(activation.bindings ?? [])],
        selections: [...activation.selections],
      }
      return currentProfile
    },
    write: async (definitionId, value, options) => {
      const resolvedProfile = await options?.profile?.()
      writtenPayload = { definitionId, value, resolvedProfile }
      return {
        binding,
        definition: {
          allowedScopes: ['personal'],
          allowedStorage: ['managed-keychain'],
          definitionId: CRATES_CREDENTIAL_DEFINITION,
          provider: 'crates',
          purpose: 'api-token',
          realm: { kind: 'fixed', value: 'crates.io' },
          subjectKinds: ['user'],
        },
        source: 'managed-keychain',
        status: 'resolved',
        value,
      }
    },
  })

  assert.deepEqual(activatedArgs, {
    expectedRevision: 0,
    localPrincipal: principal,
    bindings: [{ binding, bindingId: expectedId, state: 'selected' }],
    selections: [
      { bindingId: expectedId, definitionId: CRATES_CREDENTIAL_DEFINITION },
    ],
  })
  assert.equal(writtenPayload?.definitionId, CRATES_CREDENTIAL_DEFINITION)
  assert.equal(writtenPayload?.value, JSON.stringify(envelope))
  assert.equal(writtenPayload?.resolvedProfile, currentProfile)
})

test('persistCratesBrowserCredential reuses selected binding and filters stale duplicates when unselected', async () => {
  const principal: CredentialLocalPrincipal = {
    id: 'uid:501',
    username: 'alice',
  }
  const envelope = makeEnvelope()
  const binding = makeBinding(principal)
  const bindingId = credentialBindingId(binding)

  // Selected binding already exists -> activate is not called
  const selectedProfile = makeProfile(principal, binding, { revision: 3 })
  let activateCalls = 0
  let writeCalls = 0
  await persistCratesBrowserCredential(envelope, {
    principal: () => principal,
    profile: async () => selectedProfile,
    activate: async () => {
      activateCalls += 1
      return selectedProfile
    },
    write: async (_definitionId, _value, options) => {
      writeCalls += 1
      assert.equal(await options?.profile?.(), selectedProfile)
      return {
        binding,
        definition: {
          allowedScopes: ['personal'],
          allowedStorage: ['managed-keychain'],
          definitionId: CRATES_CREDENTIAL_DEFINITION,
          provider: 'crates',
          purpose: 'api-token',
          realm: { kind: 'fixed', value: 'crates.io' },
          subjectKinds: ['user'],
        },
        source: 'managed-keychain',
        status: 'resolved',
      }
    },
  })
  assert.equal(activateCalls, 0)
  assert.equal(writeCalls, 1)

  // Profile exists without selection and has an existing unselected binding with same bindingId + other binding
  const otherBinding = makeBinding(principal, {
    definitionId: 'anthropic-api-key',
    provider: 'anthropic',
    purpose: 'api-key',
    realm: 'global',
    storage: 'fnox',
  })
  const otherBindingId = credentialBindingId(otherBinding)
  let profileState: CredentialProfile = {
    schemaVersion: CREDENTIAL_PROFILE_SCHEMA_VERSION,
    revision: 4,
    localPrincipal: principal,
    identities: [],
    bindings: [
      { binding: otherBinding, bindingId: otherBindingId, state: 'selected' },
      { binding, bindingId, state: 'stored' },
    ],
    selections: [
      { bindingId: otherBindingId, definitionId: 'anthropic-api-key' },
    ],
  }

  let savedActivationBindings = 0
  let savedSelectionsCount = 0
  await persistCratesBrowserCredential(envelope, {
    principal: () => principal,
    profile: async () => profileState,
    activate: async activation => {
      savedActivationBindings = activation.bindings?.length ?? 0
      savedSelectionsCount = activation.selections.length
      assert.equal(activation.expectedRevision, 4)
      profileState = {
        ...profileState,
        revision: 5,
        bindings: [...(activation.bindings ?? [])],
        selections: [...activation.selections],
      }
      return profileState
    },
    write: async (_definitionId, _value, options) => {
      await options?.profile?.()
      return {
        binding,
        definition: {
          allowedScopes: ['personal'],
          allowedStorage: ['managed-keychain'],
          definitionId: CRATES_CREDENTIAL_DEFINITION,
          provider: 'crates',
          purpose: 'api-token',
          realm: { kind: 'fixed', value: 'crates.io' },
          subjectKinds: ['user'],
        },
        source: 'managed-keychain',
        status: 'resolved',
      }
    },
  })
  assert.equal(savedActivationBindings, 2)
  assert.equal(savedSelectionsCount, 2)
})

test('persistCratesBrowserCredential rejects owner, account, storage, and concurrent selection mismatches', async t => {
  const dir = useTempStateDir(t)
  const principal: CredentialLocalPrincipal = {
    id: 'uid:501',
    username: 'alice',
  }
  const envelope = makeEnvelope()

  await assert.rejects(
    () =>
      persistCratesBrowserCredential(envelope, {
        principal: () => principal,
        profile: async () =>
          makeProfile(
            { id: 'uid:999', username: 'bob' },
            makeBinding({ id: 'uid:999', username: 'bob' }),
          ),
        activate: async () => {
          throw new Error('should not activate')
        },
        write: async () => {
          throw new Error('should not write')
        },
      }),
    /Credential owner mismatch\./,
  )

  await assert.rejects(
    () =>
      persistCratesBrowserCredential(envelope, {
        principal: () => principal,
        profile: async () =>
          makeProfile(
            principal,
            makeBinding(principal, {
              subject: { account: 'different-user', kind: 'user' },
            }),
          ),
        activate: async () => {
          throw new Error('should not activate')
        },
        write: async () => {
          throw new Error('should not write')
        },
      }),
    (error: Error & { code?: string }) =>
      error.code === 'CRATES_ACCOUNT_MISMATCH',
  )

  // Concurrent selection change detected inside write's options.profile()
  const initialProfile = makeProfile(principal, makeBinding(principal))
  let readCount = 0
  await assert.rejects(
    () =>
      persistCratesBrowserCredential(envelope, {
        principal: () => principal,
        profile: async () => {
          readCount += 1
          return readCount === 1 ? initialProfile : undefined
        },
        activate: async () => initialProfile,
        write: async (_definitionId, _value, options) => {
          await options?.profile?.()
          throw new Error('unreachable')
        },
      }),
    (error: Error & { code?: string }) =>
      error.code === 'CRATES_ACCOUNT_MISMATCH',
  )

  // Default dependencies path with isolated temp state dir and mismatched selected account
  const realPrincipal = currentLocalPrincipal()
  const credsDir = path.join(dir, 'credentials')
  mkdirSync(credsDir, { recursive: true, mode: 0o700 })
  chmodSync(credsDir, 0o700)
  const profilePath = path.join(credsDir, 'profile.json')
  writeFileSync(
    profilePath,
    JSON.stringify(
      makeProfile(
        realPrincipal,
        makeBinding(realPrincipal, {
          subject: { account: 'other-account', kind: 'user' },
        }),
      ),
    ),
    { mode: 0o600 },
  )
  chmodSync(profilePath, 0o600)
  await assert.rejects(
    () => persistCratesBrowserCredential(envelope),
    (error: Error & { code?: string }) =>
      error.code === 'CRATES_ACCOUNT_MISMATCH',
  )
})

test('invalidateCratesBrowserCredential revokes matching credentials and ignores non-matching state', async t => {
  useTempStateDir(t)
  // Default dependencies with no profile returns early cleanly
  await invalidateCratesBrowserCredential({
    tokenId: 42,
    account: 'octocat',
    crates: ['alpha'],
  })

  const principal: CredentialLocalPrincipal = {
    id: 'uid:501',
    username: 'alice',
  }
  const binding = makeBinding(principal)
  const profile = makeProfile(principal, binding)
  const envelope = makeEnvelope()

  const baseDeps = {
    principal: () => principal,
    profile: async () => profile,
    read: async () => JSON.stringify(envelope),
    write: async () => {},
    lock: async <T,>(_filename: string, op: () => Promise<T>) => op(),
    clear: () => {},
  }

  // Missing profile
  await invalidateCratesBrowserCredential(
    { tokenId: 42, account: 'octocat', crates: ['alpha', 'beta'] },
    { ...baseDeps, profile: async () => undefined },
  )

  // Owner mismatch
  await assert.rejects(
    () =>
      invalidateCratesBrowserCredential(
        { tokenId: 42, account: 'octocat', crates: ['alpha', 'beta'] },
        {
          ...baseDeps,
          profile: async () =>
            makeProfile(
              { id: 'uid:999', username: 'bob' },
              makeBinding({ id: 'uid:999', username: 'bob' }),
            ),
        },
      ),
    /Credential owner mismatch\./,
  )

  // No selection / different account
  await invalidateCratesBrowserCredential(
    { tokenId: 42, account: 'octocat', crates: ['alpha', 'beta'] },
    {
      ...baseDeps,
      profile: async () => makeProfile(principal, binding, { selected: false }),
    },
  )
  await invalidateCratesBrowserCredential(
    { tokenId: 42, account: 'other', crates: ['alpha', 'beta'] },
    baseDeps,
  )

  // Invalid crates input
  await assert.rejects(
    () =>
      invalidateCratesBrowserCredential(
        { tokenId: 42, account: 'octocat', crates: [] },
        baseDeps,
      ),
    (error: Error & { code?: string }) =>
      error.code === 'CRATES_INTENT_INVALID',
  )

  // Selection changed inside lock
  let lockReads = 0
  await invalidateCratesBrowserCredential(
    { tokenId: 42, account: 'octocat', crates: ['alpha', 'beta'] },
    {
      ...baseDeps,
      profile: async () => {
        lockReads += 1
        return lockReads === 1 ? profile : undefined
      },
    },
  )

  // Secret absent
  await invalidateCratesBrowserCredential(
    { tokenId: 42, account: 'octocat', crates: ['alpha', 'beta'] },
    { ...baseDeps, read: async () => undefined },
  )

  // TokenId mismatch & crates mismatch
  let writeCount = 0
  await invalidateCratesBrowserCredential(
    { tokenId: 999, account: 'octocat', crates: ['alpha', 'beta'] },
    {
      ...baseDeps,
      write: async () => {
        writeCount += 1
      },
    },
  )
  await invalidateCratesBrowserCredential(
    { tokenId: 42, account: 'octocat', crates: ['alpha'] },
    {
      ...baseDeps,
      write: async () => {
        writeCount += 1
      },
    },
  )
  assert.equal(writeCount, 0)

  // Matching credential (unsorted input crates) -> writes revoked: true and clears cache
  let writtenEntry:
    | { account: string; service: string; value: string }
    | undefined
  let cleared = 0
  let lockedFile = ''
  await invalidateCratesBrowserCredential(
    { tokenId: 42, account: 'octocat', crates: ['beta', 'alpha'] },
    {
      ...baseDeps,
      lock: async (filename, op) => {
        lockedFile = filename
        return op()
      },
      write: async entry => {
        writtenEntry = entry
      },
      clear: () => {
        cleared += 1
      },
    },
  )
  assert.ok(lockedFile.endsWith(`${credentialBindingId(binding)}.json`))
  assert.equal(cleared, 1)
  assert.equal(writtenEntry?.account, 'octocat')
  assert.deepEqual(JSON.parse(writtenEntry!.value), {
    ...envelope,
    revoked: true,
  })
})
