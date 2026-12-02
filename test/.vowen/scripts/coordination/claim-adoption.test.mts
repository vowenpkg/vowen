import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  claimStoreRoot,
  mutateClaimStore,
} from '../../../../packages/ai/catalog/hooks/vowen/_shared/claims.mts'
import {
  parseLegacyClaimAdoptionArguments,
  runLegacyClaimAdoption,
  runLegacyClaimReconciliation,
  runLegacyClaimRecovery,
} from '../../../../.vowen/scripts/coordination/claim-adoption.mts'
import type { ClaimContext } from '../../../../.vowen/scripts/coordination/claim-tools.mts'
import {
  clearPath,
  setPath,
} from '../../../../.vowen/scripts/paths/runtime.mts'

const NATIVE_ACTOR = '0123456789abcdef'
const LEGACY_ACTOR = 'fedcba9876543210'
const SECOND_LEGACY_ACTOR = 'abcdef0123456789'

function createRepoSandbox(t: test.TestContext): {
  readonly context: ClaimContext
  readonly repoRoot: string
  readonly storeRoot: string
} {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-claim-adopt-'))
  const repoRoot = realpathSync(tempDir)
  setPath('socket-user-dir', repoRoot)
  clearPath('socket-tool-cache-dir')
  t.after(() => {
    clearPath('socket-user-dir')
    clearPath('socket-tool-cache-dir')
    rmSync(tempDir, { recursive: true, force: true })
  })
  const storeRoot = claimStoreRoot(repoRoot)
  mkdirSync(storeRoot, { recursive: true })
  return {
    context: {
      actorId: NATIVE_ACTOR,
      harness: 'codex',
      label: 'codex session',
      projectDir: repoRoot,
    },
    repoRoot,
    storeRoot,
  }
}

function writeLegacyRecord(
  storeRoot: string,
  actorId: string,
  claimedPaths: readonly string[],
  note = 'legacy work',
): string {
  const now = Date.now()
  const file = path.join(storeRoot, `${actorId}.json`)
  const body = JSON.stringify({
    actorId,
    updatedAt: now,
    claims: claimedPaths.map(target => ({
      at: now,
      note,
      path: target,
    })),
  })
  writeFileSync(file, body, 'utf8')
  return crypto.createHash('sha256').update(body, 'utf8').digest('hex')
}

test('parseLegacyClaimAdoptionArguments parses flags, paths, and rejects invalid arguments', () => {
  assert.throws(
    () => parseLegacyClaimAdoptionArguments([]),
    /adopt-legacy needs a legacy actor ID/,
  )
  assert.throws(
    () => parseLegacyClaimAdoptionArguments(['not-a-hex-id']),
    /adopt-legacy needs a legacy actor ID/,
  )
  assert.throws(
    () =>
      parseLegacyClaimAdoptionArguments([LEGACY_ACTOR, '--apply', '--apply']),
    /Duplicate adoption option: --apply/,
  )
  assert.throws(
    () => parseLegacyClaimAdoptionArguments([LEGACY_ACTOR, '--bogus']),
    /Unknown adoption option: --bogus/,
  )
  assert.throws(
    () => parseLegacyClaimAdoptionArguments([LEGACY_ACTOR, '--proof']),
    /Adoption option --proof needs a value\./,
  )
  assert.throws(
    () =>
      parseLegacyClaimAdoptionArguments([LEGACY_ACTOR, '--proof', '--apply']),
    /Adoption option --proof needs a value\./,
  )

  const minimal = parseLegacyClaimAdoptionArguments([LEGACY_ACTOR, 'src/a.ts'])
  assert.deepEqual(minimal, {
    apply: false,
    expectedFingerprint: undefined,
    legacyActorId: LEGACY_ACTOR,
    paths: ['src/a.ts'],
    proof: '',
    writersQuiesced: false,
  })

  const full = parseLegacyClaimAdoptionArguments([
    LEGACY_ACTOR,
    'src/a.ts',
    'src/b.ts',
    '--apply',
    '--json',
    '--writers-quiesced',
    '--proof',
    'handoff-ticket-42',
    '--expected-fingerprint',
    'snap:legacy',
    '--harness',
    'codex',
    '--session',
    'sess-1',
  ])
  assert.deepEqual(full, {
    apply: true,
    expectedFingerprint: 'snap:legacy',
    legacyActorId: LEGACY_ACTOR,
    paths: ['src/a.ts', 'src/b.ts'],
    proof: 'handoff-ticket-42',
    writersQuiesced: true,
  })
})

test('runLegacyClaimAdoption validates identity, repo bounds, preview, and apply', t => {
  const { context, repoRoot, storeRoot } = createRepoSandbox(t)
  const targetRel = 'src/file.ts'
  const targetAbs = path.join(repoRoot, targetRel)

  assert.throws(
    () =>
      runLegacyClaimAdoption(
        { actorId: undefined, harness: 'codex', projectDir: repoRoot },
        [LEGACY_ACTOR, targetRel],
      ),
    /Legacy adoption requires a native session identity and repository root\./,
  )
  assert.throws(
    () =>
      runLegacyClaimAdoption(
        { actorId: NATIVE_ACTOR, harness: undefined, projectDir: repoRoot },
        [LEGACY_ACTOR, targetRel],
      ),
    /Legacy adoption requires a native session identity and repository root\./,
  )
  assert.throws(
    () =>
      runLegacyClaimAdoption(
        { actorId: NATIVE_ACTOR, harness: 'codex', projectDir: undefined },
        [LEGACY_ACTOR, targetRel],
      ),
    /Legacy adoption requires a native session identity and repository root\./,
  )

  const fingerprint = writeLegacyRecord(storeRoot, LEGACY_ACTOR, [targetAbs])

  assert.throws(
    () =>
      runLegacyClaimAdoption(context, [
        LEGACY_ACTOR,
        '..',
        '--proof',
        'ticket-1',
      ]),
    /Legacy adoption paths must remain inside this repository\./,
  )
  assert.throws(
    () =>
      runLegacyClaimAdoption(context, [
        LEGACY_ACTOR,
        '../outside.ts',
        '--proof',
        'ticket-1',
      ]),
    /Legacy adoption paths must remain inside this repository\./,
  )

  const preview = runLegacyClaimRecovery(context, 'adopt-legacy', [
    LEGACY_ACTOR,
    targetRel,
    '--proof',
    'ticket-1',
  ])
  assert.ok(preview && 'receipt' in preview)
  assert.equal(preview.applied, false)
  assert.equal(preview.receipt.sourceFingerprint, fingerprint)
  assert.equal(preview.receipt.toActorId, NATIVE_ACTOR)

  const applied = runLegacyClaimAdoption(context, [
    LEGACY_ACTOR,
    targetRel,
    '--proof',
    'ticket-1',
    '--apply',
    '--writers-quiesced',
    '--expected-fingerprint',
    fingerprint,
  ])
  assert.equal(applied.applied, true)
  assert.equal(applied.receipt.claims.length, 1)
})

test('runLegacyClaimReconciliation validates identity, handles preview, partial fingerprint, and apply', t => {
  const { context, repoRoot, storeRoot } = createRepoSandbox(t)
  const fileA = path.join(repoRoot, 'a.ts')
  const fileB = path.join(repoRoot, 'b.ts')

  assert.throws(
    () =>
      runLegacyClaimReconciliation(
        { actorId: undefined, harness: 'codex', projectDir: repoRoot },
        [LEGACY_ACTOR],
      ),
    /Legacy reconciliation requires a native session identity and repository root\./,
  )
  assert.throws(
    () =>
      runLegacyClaimReconciliation(
        { actorId: NATIVE_ACTOR, harness: undefined, projectDir: repoRoot },
        [LEGACY_ACTOR],
      ),
    /Legacy reconciliation requires a native session identity and repository root\./,
  )
  assert.throws(
    () =>
      runLegacyClaimReconciliation(
        { actorId: NATIVE_ACTOR, harness: 'codex', projectDir: undefined },
        [LEGACY_ACTOR],
      ),
    /Legacy reconciliation requires a native session identity and repository root\./,
  )

  writeLegacyRecord(storeRoot, LEGACY_ACTOR, [fileA])
  // Initialize snapshot.json first, then add a second legacy file to create drift.
  mutateClaimStore(storeRoot, () => {})
  writeLegacyRecord(storeRoot, SECOND_LEGACY_ACTOR, [fileB])

  const preview = runLegacyClaimRecovery(context, 'reconcile-legacy', [
    LEGACY_ACTOR,
    SECOND_LEGACY_ACTOR,
    '--proof',
    'reconcile-ticket',
  ])
  assert.ok(preview && 'snapshotFingerprint' in preview)
  assert.equal(preview.applied, false)
  assert.equal(preview.retainedPaths, 2)

  // Single fingerprint token omits the second expectedLegacyFingerprint part and is refused.
  assert.throws(
    () =>
      runLegacyClaimReconciliation(context, [
        SECOND_LEGACY_ACTOR,
        '--proof',
        'reconcile-ticket',
        '--apply',
        '--writers-quiesced',
        '--expected-fingerprint',
        preview.snapshotFingerprint,
      ]),
    /apply requires writer quiescence and both unchanged preview fingerprints/,
  )

  const applied = runLegacyClaimReconciliation(context, [
    SECOND_LEGACY_ACTOR,
    '--proof',
    'reconcile-ticket',
    '--apply',
    '--writers-quiesced',
    '--expected-fingerprint',
    `${preview.snapshotFingerprint}:${preview.legacyFingerprint}`,
  ])
  assert.equal(applied.applied, true)
  assert.deepEqual(applied.actorIds, [SECOND_LEGACY_ACTOR])
  assert.equal(applied.retainedPaths, 1)

  assert.equal(runLegacyClaimRecovery(context, 'list', []), undefined)
  assert.equal(runLegacyClaimRecovery(context, undefined, []), undefined)
})
