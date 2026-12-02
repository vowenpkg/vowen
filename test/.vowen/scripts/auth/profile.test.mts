import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { credentialBindingId } from '../../../../.vowen/scripts/auth/identity.mts'
import {
  CredentialProfileConflictError,
  activateCredentialProfile,
  createCredentialProfile,
  readCredentialMetadata,
  readCredentialProfile,
  selectCredentialBinding,
  validateCredentialProfile,
  withCredentialMetadataLock,
  withCredentialProfileLock,
  writeCredentialMetadata,
  writeCredentialProfile,
} from '../../../../.vowen/scripts/auth/profile.mts'
import type {
  CredentialBinding,
  CredentialBindingRecord,
  CredentialLocalPrincipal,
  CredentialProfile,
} from '../../../../.vowen/scripts/auth/types.mts'
import {
  clearPath,
  setPath,
} from '../../../../.vowen/scripts/paths/runtime.mts'

const PRINCIPAL: CredentialLocalPrincipal = {
  id: 'uid:501',
  username: 'alice',
}

function makeBindingRecord(
  definitionId = 'github-token',
): CredentialBindingRecord {
  const binding: CredentialBinding = {
    definitionId,
    localPrincipal: PRINCIPAL,
    provider: 'github',
    purpose: 'api',
    realm: 'https://api.github.com',
    scope: 'personal',
    storage: 'fnox',
    subject: { account: 'alice', kind: 'user' },
  }
  return {
    binding,
    bindingId: credentialBindingId(binding),
    state: 'stored',
  }
}

function setupTempProfilePath(t: test.TestContext): {
  dir: string
  profilePath: string
} {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-auth-profile-test-'))
  t.after(() => {
    clearPath('socket-state-dir')
    rmSync(dir, { force: true, recursive: true })
  })
  return {
    dir,
    profilePath: path.join(dir, 'credentials', 'profile.json'),
  }
}

test('createCredentialProfile builds initial empty profile and validates principal', () => {
  const profile = createCredentialProfile(PRINCIPAL)
  assert.deepEqual(profile, {
    bindings: [],
    identities: [],
    localPrincipal: PRINCIPAL,
    revision: 0,
    schemaVersion: 1,
    selections: [],
  })
  assert.doesNotThrow(() => validateCredentialProfile(profile))

  assert.throws(
    () => createCredentialProfile({ id: '', username: 'alice' }),
    /Invalid credential local principal ID/,
  )
  assert.throws(
    () => createCredentialProfile({ id: 'uid:501', username: 'bad\nuser' }),
    /Invalid credential local principal username/,
  )
})

test('readCredentialProfile and writeCredentialProfile persist and enforce optimistic concurrency', async t => {
  const { dir, profilePath } = setupTempProfilePath(t)

  // Default options path via setPath('socket-state-dir', dir)
  setPath('socket-state-dir', dir)
  assert.equal(await readCredentialProfile(), undefined)

  const initial = createCredentialProfile(PRINCIPAL)
  await writeCredentialProfile(initial, { expectedRevision: 0 })

  const readDefault = await readCredentialProfile()
  assert.equal(readDefault?.revision, 1)
  assert.deepEqual(
    JSON.parse(JSON.stringify(readDefault?.localPrincipal)),
    PRINCIPAL,
  )

  // Conflict when expectedRevision is stale
  await assert.rejects(
    () =>
      writeCredentialProfile(readDefault!, {
        expectedRevision: 0,
        profilePath,
      }),
    (err: unknown) =>
      err instanceof CredentialProfileConflictError &&
      err.code === 'CREDENTIAL_PROFILE_CONFLICT' &&
      err.name === 'CredentialProfileConflictError' &&
      err.message.includes('credential write'),
  )

  // Invalid next revision when profile already exists
  await assert.rejects(
    () =>
      writeCredentialProfile(
        { ...readDefault!, revision: 99 },
        { expectedRevision: 1, profilePath },
      ),
    /Credential profile revision is invalid/,
  )

  // Valid update with expectedRevision + 1
  const record = makeBindingRecord()
  const updated: CredentialProfile = {
    ...readDefault!,
    bindings: [record],
    revision: 2,
    selections: [{ bindingId: record.bindingId, definitionId: 'github-token' }],
  }
  await writeCredentialProfile(updated, { expectedRevision: 1, profilePath })

  const reread = await readCredentialProfile({ profilePath })
  assert.deepEqual(
    JSON.parse(JSON.stringify(reread)),
    JSON.parse(JSON.stringify(updated)),
  )
})

test('activateCredentialProfile handles initial setup, conflicts, and updates', async t => {
  const { profilePath } = setupTempProfilePath(t)

  // Missing profile without localPrincipal throws
  await assert.rejects(
    () =>
      activateCredentialProfile(
        { expectedRevision: 0, selections: [] },
        { profilePath },
      ),
    /Credential profile is missing/,
  )

  // Initial activation with localPrincipal and omitted bindings/identities
  const first = await activateCredentialProfile(
    {
      expectedRevision: 0,
      localPrincipal: PRINCIPAL,
      selections: [],
    },
    { profilePath },
  )
  assert.equal(first.revision, 1)
  assert.deepEqual(first.bindings, [])
  assert.deepEqual(first.identities, [])
  assert.deepEqual(first.localPrincipal, PRINCIPAL)

  // Conflict when expectedRevision does not match current revision
  await assert.rejects(
    () =>
      activateCredentialProfile(
        { expectedRevision: 0, selections: [] },
        { profilePath },
      ),
    (err: unknown) =>
      err instanceof CredentialProfileConflictError &&
      err.code === 'CREDENTIAL_PROFILE_CONFLICT' &&
      err.message.includes('credential activation'),
  )

  // Update with explicit bindings & identities
  const record = makeBindingRecord('npm-token')
  const second = await activateCredentialProfile(
    {
      bindings: [record],
      expectedRevision: 1,
      identities: [
        {
          provider: 'github',
          subject: { account: 'alice', kind: 'user' },
          verifiedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      selections: [{ bindingId: record.bindingId, definitionId: 'npm-token' }],
    },
    { profilePath },
  )
  assert.equal(second.revision, 2)
  assert.equal(second.bindings.length, 1)
  assert.equal(second.identities.length, 1)
  assert.equal(second.selections.length, 1)

  // Update omitting bindings & identities preserves existing ones
  const third = await activateCredentialProfile(
    {
      expectedRevision: 2,
      selections: [],
    },
    { profilePath },
  )
  assert.equal(third.revision, 3)
  assert.deepEqual(
    JSON.parse(JSON.stringify(third.bindings)),
    JSON.parse(JSON.stringify(second.bindings)),
  )
  assert.deepEqual(
    JSON.parse(JSON.stringify(third.identities)),
    JSON.parse(JSON.stringify(second.identities)),
  )
  assert.deepEqual(third.selections, [])
})

test('selectCredentialBinding returns selected binding or undefined', () => {
  const record = makeBindingRecord('github-token')
  const profile: CredentialProfile = {
    bindings: [record],
    identities: [],
    localPrincipal: PRINCIPAL,
    revision: 1,
    schemaVersion: 1,
    selections: [{ bindingId: record.bindingId, definitionId: 'github-token' }],
  }

  assert.deepEqual(selectCredentialBinding(profile, 'github-token'), record)
  assert.equal(selectCredentialBinding(profile, 'other-token'), undefined)

  assert.throws(
    () => selectCredentialBinding(profile, 'INVALID_KEY'),
    /Invalid credential definition ID/,
  )
})

test('withCredentialProfileLock and re-exported storage helpers operate within state root', async t => {
  const { dir, profilePath } = setupTempProfilePath(t)
  const stateRoot = path.join(dir, 'credentials')
  const extraPath = path.join(stateRoot, 'extra.json')

  const lockResult = await withCredentialProfileLock(
    { profilePath },
    async () => {
      await writeCredentialMetadata(
        extraPath,
        createCredentialProfile(PRINCIPAL),
        { stateRoot },
      )
      return await readCredentialMetadata(extraPath, { stateRoot })
    },
  )
  assert.equal((lockResult as CredentialProfile).revision, 0)

  const metadataLockResult = await withCredentialMetadataLock(
    profilePath,
    async () => 'locked',
    { stateRoot },
  )
  assert.equal(metadataLockResult, 'locked')
})
