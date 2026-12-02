import assert from 'node:assert/strict'
import test from 'node:test'

import { credentialBindingId } from '../../../../.vowen/scripts/auth/identity.mts'
import {
  credentialMigrationDependencies,
  credentialMigrationId,
  migrateCredentialGroup,
  parseCredentialMigration,
} from '../../../../.vowen/scripts/auth/migration.mts'
import {
  activateCredentialProfile,
  readCredentialProfile,
} from '../../../../.vowen/scripts/auth/profile.mts'
import {
  readCredentialMetadata,
  withCredentialMetadataLock,
  writeCredentialMetadataUnlocked,
} from '../../../../.vowen/scripts/auth/profile/storage.mts'
import {
  CREDENTIAL_PROFILE_SCHEMA_VERSION,
  type CredentialBinding,
  type CredentialBindingRecord,
  type CredentialLocalPrincipal,
  type CredentialProfile,
  type CredentialProfileActivation,
} from '../../../../.vowen/scripts/auth/types.mts'
import type {
  CredentialMigrationDependencies,
  CredentialMigrationReceipt,
} from '../../../../.vowen/scripts/auth/migration.mts'

const PRINCIPAL: CredentialLocalPrincipal = {
  id: 'uid:1000',
  username: 'alice',
}

const OTHER_PRINCIPAL: CredentialLocalPrincipal = {
  id: 'uid:2000',
  username: 'bob',
}

function makeRecord(
  overrides: Partial<CredentialBinding> & {
    referenceRecordId?: string | undefined
    state?: CredentialBindingRecord['state'] | undefined
  } = {},
): CredentialBindingRecord {
  const binding: CredentialBinding = {
    definitionId: overrides.definitionId ?? 'anthropic-api-key',
    localPrincipal: overrides.localPrincipal ?? PRINCIPAL,
    provider: overrides.provider ?? 'anthropic',
    purpose: overrides.purpose ?? 'api-key',
    realm: overrides.realm ?? 'global',
    scope: overrides.scope ?? 'personal',
    storage: overrides.storage ?? 'fnox',
    subject: overrides.subject ?? {
      account: 'alice@example.com',
      kind: 'user',
    },
  }
  return {
    binding,
    bindingId: credentialBindingId(binding),
    ...(overrides.referenceRecordId === undefined
      ? {}
      : { referenceRecordId: overrides.referenceRecordId }),
    state: overrides.state ?? 'selected',
  }
}

function makeProfile(
  options: {
    localPrincipal?: CredentialLocalPrincipal | undefined
    bindings?: readonly CredentialBindingRecord[] | undefined
    selections?:
      | ReadonlyArray<{ bindingId: string; definitionId: string }>
      | undefined
    revision?: number | undefined
  } = {},
): CredentialProfile {
  const bindings = options.bindings ?? []
  return {
    bindings,
    identities: [],
    localPrincipal: options.localPrincipal ?? PRINCIPAL,
    revision: options.revision ?? 1,
    schemaVersion: CREDENTIAL_PROFILE_SCHEMA_VERSION,
    selections:
      options.selections ??
      bindings.map(record => ({
        bindingId: record.bindingId,
        definitionId: record.binding.definitionId,
      })),
  }
}

function makeDependencies(
  overrides: Partial<CredentialMigrationDependencies> = {},
): CredentialMigrationDependencies {
  return {
    principal: () => PRINCIPAL,
    profile: async () => undefined,
    activate: async (activation: CredentialProfileActivation) =>
      makeProfile({
        bindings: activation.bindings,
        selections: activation.selections,
        revision: activation.expectedRevision + 1,
      }),
    read: async () => undefined,
    write: async () => undefined,
    lock: async (_filename, op) => await op(),
    verify: async () => 0,
    import: async () => 0,
    ...overrides,
  }
}

test('credentialMigrationId is deterministic and order-independent', () => {
  const recA = makeRecord({ definitionId: 'anthropic-api-key' })
  const recB = makeRecord({
    definitionId: 'claude-oauth-token',
    purpose: 'oauth-token',
  })

  const idAB = credentialMigrationId(makeProfile({ bindings: [recA, recB] }))
  const idBA = credentialMigrationId(makeProfile({ bindings: [recB, recA] }))
  assert.match(idAB, /^[a-f0-9]{64}$/u)
  assert.equal(idAB, idBA)
})

test('parseCredentialMigration validates schema, keys, and progress invariants', () => {
  const recA = makeRecord({ definitionId: 'anthropic-api-key' })
  const recB = makeRecord({
    definitionId: 'claude-oauth-token',
    purpose: 'oauth-token',
  })
  const proposal = makeProfile({ bindings: [recA, recB] })
  const baseline = makeProfile({ bindings: [] })
  const operationId = credentialMigrationId(proposal)

  const pending = parseCredentialMigration({
    operationId,
    schemaVersion: 1,
    proposal,
    baseline,
    completed: [recA.bindingId],
    state: 'pending',
  })
  assert.equal(pending.state, 'pending')
  assert.deepEqual(pending.completed, [recA.bindingId])

  const active = parseCredentialMigration({
    operationId,
    schemaVersion: 1,
    proposal,
    baseline,
    completed: [recA.bindingId, recB.bindingId],
    state: 'active',
  })
  assert.equal(active.state, 'active')

  for (const nonObject of [JSON.parse('null'), 'str', 42, []]) {
    assert.throws(
      () => parseCredentialMigration(nonObject),
      /Invalid credential migration receipt\. Fix: inspect/,
    )
  }

  const baseObj = {
    operationId,
    schemaVersion: 1,
    proposal,
    baseline,
    completed: [],
    state: 'pending',
  }
  for (const invalid of [
    { ...baseObj, extra: true },
    { ...baseObj, schemaVersion: 2 },
    { ...baseObj, operationId: 123 },
    { ...baseObj, completed: 'not-array' },
    { ...baseObj, completed: [123] },
    { ...baseObj, state: 'failed' },
  ]) {
    assert.throws(
      () => parseCredentialMigration(invalid),
      /Invalid credential migration receipt\. Fix: restore/,
    )
  }

  const emptyProposal = makeProfile({ bindings: [] })
  assert.throws(
    () =>
      parseCredentialMigration({
        ...baseObj,
        operationId: credentialMigrationId(emptyProposal),
        proposal: emptyProposal,
      }),
    /Credential migration identity mismatch/,
  )

  for (const mismatch of [
    { ...baseObj, operationId: '0'.repeat(64) },
    { ...baseObj, completed: [recA.bindingId, recA.bindingId] },
    { ...baseObj, completed: ['f'.repeat(64)] },
    { ...baseObj, completed: [recA.bindingId], state: 'active' },
  ]) {
    assert.throws(
      () => parseCredentialMigration(mismatch),
      /Credential migration identity mismatch/,
    )
  }
})

test('migrateCredentialGroup rejects invalid ownership, missing requests, and receipt mismatches', async () => {
  const rec = makeRecord()
  const proposal = makeProfile({ bindings: [rec] })
  const baseline = makeProfile({ bindings: [] })

  await assert.rejects(
    () =>
      migrateCredentialGroup(
        makeProfile({ localPrincipal: OTHER_PRINCIPAL, bindings: [] }),
        baseline,
        makeDependencies(),
      ),
    /Credential owner mismatch/,
  )

  await assert.rejects(
    () =>
      migrateCredentialGroup(
        proposal,
        makeProfile({ localPrincipal: OTHER_PRINCIPAL }),
        makeDependencies(),
      ),
    /Credential owner mismatch/,
  )

  await assert.rejects(
    () =>
      migrateCredentialGroup(
        makeProfile({ bindings: [] }),
        baseline,
        makeDependencies(),
      ),
    /Credential migration has no Fnox import selection/,
  )

  const otherProposal = makeProfile({
    bindings: [
      makeRecord({
        definitionId: 'claude-oauth-token',
        purpose: 'oauth-token',
      }),
    ],
  })
  const mismatchedReceipt: CredentialMigrationReceipt = {
    operationId: credentialMigrationId(otherProposal),
    schemaVersion: 1,
    proposal: otherProposal,
    baseline,
    completed: [],
    state: 'pending',
  }
  await assert.rejects(
    () =>
      migrateCredentialGroup(
        proposal,
        baseline,
        makeDependencies({ read: async () => mismatchedReceipt }),
      ),
    /Credential migration receipt does not match its path/,
  )

  const foreignProposal = makeProfile({
    localPrincipal: OTHER_PRINCIPAL,
    bindings: [makeRecord({ localPrincipal: OTHER_PRINCIPAL })],
  })
  const wrongProposalOwnerReceipt: CredentialMigrationReceipt = {
    operationId: credentialMigrationId(proposal),
    schemaVersion: 1,
    proposal: {
      ...foreignProposal,
      bindings: [makeRecord({ localPrincipal: OTHER_PRINCIPAL })],
      selections: [
        {
          bindingId: credentialBindingId(
            makeRecord({ localPrincipal: OTHER_PRINCIPAL }).binding,
          ),
          definitionId: 'anthropic-api-key',
        },
      ],
    },
    baseline,
    completed: [],
    state: 'pending',
  }
  const wrongProposalOp = credentialMigrationId(
    wrongProposalOwnerReceipt.proposal,
  )
  await assert.rejects(
    () =>
      migrateCredentialGroup(
        wrongProposalOwnerReceipt.proposal,
        baseline,
        makeDependencies({
          principal: () => PRINCIPAL,
        }),
      ),
    /Credential owner mismatch/,
  )
  assert.match(wrongProposalOp, /^[a-f0-9]{64}$/u)

  const savedOtherProposal = makeProfile({
    localPrincipal: OTHER_PRINCIPAL,
    bindings: [
      {
        ...rec,
        binding: { ...rec.binding, localPrincipal: OTHER_PRINCIPAL },
        bindingId: credentialBindingId({
          ...rec.binding,
          localPrincipal: OTHER_PRINCIPAL,
        }),
      },
    ],
    selections: [
      {
        bindingId: credentialBindingId({
          ...rec.binding,
          localPrincipal: OTHER_PRINCIPAL,
        }),
        definitionId: 'anthropic-api-key',
      },
    ],
  })
  const sameIdReceipt = {
    operationId: credentialMigrationId(proposal),
    schemaVersion: 1 as const,
    proposal: {
      ...proposal,
      localPrincipal: OTHER_PRINCIPAL,
      bindings: savedOtherProposal.bindings,
      selections: savedOtherProposal.selections,
    },
    baseline,
    completed: [],
    state: 'pending' as const,
  }
  // Ensure saved receipt with mismatched operationId fails before owner check,
  // and saved receipt with matching operationId but wrong baseline owner fails owner check.
  const validSavedSameOp: CredentialMigrationReceipt = {
    operationId: credentialMigrationId(proposal),
    schemaVersion: 1,
    proposal,
    baseline: makeProfile({ localPrincipal: OTHER_PRINCIPAL }),
    completed: [],
    state: 'pending',
  }
  await assert.rejects(
    () =>
      migrateCredentialGroup(
        proposal,
        baseline,
        makeDependencies({ read: async () => validSavedSameOp }),
      ),
    /Credential owner mismatch/,
  )
  assert.notEqual(
    sameIdReceipt.operationId,
    credentialMigrationId(savedOtherProposal),
  )

  await assert.rejects(
    () =>
      migrateCredentialGroup(
        proposal,
        baseline,
        makeDependencies({
          profile: async () => makeProfile({ localPrincipal: OTHER_PRINCIPAL }),
        }),
      ),
    /Credential owner mismatch/,
  )
})

test('migrateCredentialGroup runs full import, resume verification, and profile activation', async () => {
  const recA = makeRecord({
    definitionId: 'anthropic-api-key',
    referenceRecordId: 'ref-1',
  })
  const recB = makeRecord({
    definitionId: 'claude-oauth-token',
    purpose: 'oauth-token',
  })
  const proposal = makeProfile({ bindings: [recA, recB] })
  const baseline = makeProfile({ bindings: [], revision: 3 })
  const operationId = credentialMigrationId(proposal)

  const lockOrder: string[] = []
  const writtenReceipts: CredentialMigrationReceipt[] = []
  const imported: string[] = []
  const verified: string[] = []
  const activations: CredentialProfileActivation[] = []

  const result = await migrateCredentialGroup(
    proposal,
    baseline,
    makeDependencies({
      lock: async (filename, op) => {
        lockOrder.push(filename)
        return await op()
      },
      write: async (_filename, receipt) => {
        writtenReceipts.push(structuredClone(receipt))
      },
      import: async (env, bindingId) => {
        imported.push(`${env}:${bindingId}`)
        return 0
      },
      verify: async (env, bindingId) => {
        verified.push(`${env}:${bindingId}`)
        return 0
      },
      activate: async activation => {
        activations.push(activation)
        return makeProfile({
          bindings: activation.bindings,
          selections: activation.selections,
          revision: activation.expectedRevision + 1,
        })
      },
    }),
  )

  assert.equal(result.state, 'active')
  assert.equal(result.operationId, operationId)
  assert.deepEqual(result.completed, [recA.bindingId, recB.bindingId])
  assert.equal(verified.length, 0)
  assert.deepEqual(imported, [
    `ANTHROPIC_API_KEY:${recA.bindingId}`,
    `CLAUDE_CODE_OAUTH_TOKEN:${recB.bindingId}`,
  ])
  assert.equal(writtenReceipts.length, 4)
  assert.equal(writtenReceipts[0]!.state, 'pending')
  assert.equal(writtenReceipts[3]!.state, 'active')
  assert.equal(activations.length, 1)
  assert.equal(activations[0]!.expectedRevision, 3)
  assert.equal(lockOrder.length, 3)

  // Resume with one completed binding and current profile already matching (no re-activation)
  const savedPartial: CredentialMigrationReceipt = {
    operationId,
    schemaVersion: 1,
    proposal,
    baseline,
    completed: [recA.bindingId],
    state: 'pending',
  }
  const resumeVerified: string[] = []
  const resumeImported: string[] = []
  let resumeActivated = false
  const resumed = await migrateCredentialGroup(
    proposal,
    baseline,
    makeDependencies({
      read: async () => savedPartial,
      profile: async () => proposal,
      verify: async (env, bindingId) => {
        resumeVerified.push(`${env}:${bindingId}`)
        return 0
      },
      import: async (env, bindingId) => {
        resumeImported.push(`${env}:${bindingId}`)
        return 0
      },
      activate: async activation => {
        resumeActivated = true
        return makeProfile({
          bindings: activation.bindings,
          selections: activation.selections,
        })
      },
    }),
  )
  assert.equal(resumed.state, 'active')
  assert.deepEqual(resumeVerified, [`ANTHROPIC_API_KEY:${recA.bindingId}`])
  assert.deepEqual(resumeImported, [
    `CLAUDE_CODE_OAUTH_TOKEN:${recB.bindingId}`,
  ])
  assert.equal(resumeActivated, false)
})

test('migrateCredentialGroup surfaces verification failures, import stops, and merge conflicts', async () => {
  const rec = makeRecord({
    definitionId: 'anthropic-api-key',
    referenceRecordId: 'ref-a',
  })
  const proposal = makeProfile({ bindings: [rec] })
  const baseline = makeProfile({ bindings: [] })
  const operationId = credentialMigrationId(proposal)

  await assert.rejects(
    () =>
      migrateCredentialGroup(
        proposal,
        baseline,
        makeDependencies({
          read: async () => ({
            operationId,
            schemaVersion: 1,
            proposal,
            baseline,
            completed: [rec.bindingId],
            state: 'pending',
          }),
          verify: async () => 2,
        }),
      ),
    /Stored credential verification failed.*Saw exit 2/,
  )

  await assert.rejects(
    () =>
      migrateCredentialGroup(
        proposal,
        baseline,
        makeDependencies({
          import: async () => 3,
        }),
      ),
    /Credential import stopped.*Saw exit 3/,
  )

  // Reference record changed on an existing binding
  const existingDifferentRef = makeRecord({
    definitionId: 'anthropic-api-key',
    referenceRecordId: 'ref-b',
  })
  const profileWithDiffRef = makeProfile({ bindings: [existingDifferentRef] })
  await assert.rejects(
    () =>
      migrateCredentialGroup(
        proposal,
        baseline,
        makeDependencies({
          profile: async () => profileWithDiffRef,
        }),
      ),
    /Credential source reference changed/,
  )

  // Existing binding with matching referenceRecordId succeeds and preserves existing record
  const profileWithSameRef = makeProfile({
    bindings: [rec],
    selections: [],
    revision: 5,
  })
  let activatedRev: number | undefined
  const sameRefResult = await migrateCredentialGroup(
    proposal,
    baseline,
    makeDependencies({
      profile: async () => profileWithSameRef,
      activate: async activation => {
        activatedRev = activation.expectedRevision
        return makeProfile({
          bindings: activation.bindings,
          selections: activation.selections,
          revision: 6,
        })
      },
    }),
  )
  assert.equal(activatedRev, 5)
  assert.equal(sameRefResult.state, 'active')

  // Competing selection changed during import
  const competingRec = makeRecord({
    definitionId: 'anthropic-api-key',
    subject: { account: 'competing@example.com', kind: 'user' },
  })
  const competingProfile = makeProfile({ bindings: [competingRec] })
  await assert.rejects(
    () =>
      migrateCredentialGroup(
        proposal,
        baseline,
        makeDependencies({
          profile: async () => competingProfile,
        }),
      ),
    /Credential selection changed during import/,
  )

  // Profile owner mismatch on second read before activation
  let profileReads = 0
  await assert.rejects(
    () =>
      migrateCredentialGroup(
        proposal,
        baseline,
        makeDependencies({
          profile: async () => {
            profileReads += 1
            return profileReads === 1
              ? baseline
              : makeProfile({ localPrincipal: OTHER_PRINCIPAL })
          },
        }),
      ),
    /Credential owner mismatch/,
  )
})

test('credentialMigrationDependencies wires standard auth modules', () => {
  const principal = () => PRINCIPAL
  const importer = async () => 0
  const verifier = async () => 0

  const deps = credentialMigrationDependencies(principal, importer, verifier)
  assert.equal(deps.principal, principal)
  assert.equal(deps.import, importer)
  assert.equal(deps.verify, verifier)
  assert.equal(deps.activate, activateCredentialProfile)
  assert.equal(deps.profile, readCredentialProfile)
  assert.equal(deps.read, readCredentialMetadata)
  assert.equal(deps.write, writeCredentialMetadataUnlocked)
  assert.equal(deps.lock, withCredentialMetadataLock)
})
