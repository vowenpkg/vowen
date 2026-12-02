import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { REPO_ROOT } from '../../../../../../../.vowen/scripts/paths.mts'
import {
  parseInventoryOptions,
  runInventorySnapshotOptions,
  writeInventorySnapshot,
} from '../../../../../../../.vowen/scripts/registry/npm/account/inventory/options.mts'
import type { AccountInventory } from '../../../../../../../.vowen/scripts/registry/npm/account/inventory/read.mts'
import type { InventorySnapshot } from '../../../../../../../.vowen/scripts/registry/npm/account/inventory/snapshot.mts'

const PROFILE_ID = 'a'.repeat(64)

function sampleInventory(
  auditLogEnabled = true,
  withError = false,
): AccountInventory {
  return {
    account: 'alice',
    collectedAt: '2026-01-01T00:00:00.000Z',
    profileId: PROFILE_ID,
    findings: [],
    posture: undefined,
    entries: [
      {
        __proto__: null,
        id: 'profile',
        status: withError ? 500 : 200,
        url: 'https://www.npmjs.com/settings/alice/profile',
        ...(withError
          ? { error: 'read failed' }
          : {
              context: {
                auditLogEnabled,
                tfaDevices: { mode: 'auth-and-writes', webauthn: [] },
                memberships: { objects: [], total: 0 },
              },
            }),
      },
    ],
  }
}

function sampleSnapshot(auditLogEnabled = true): InventorySnapshot {
  return {
    account: 'alice',
    collectedAt: '2026-01-01T00:00:00.000Z',
    profileId: PROFILE_ID,
    version: 1,
    pages: [
      {
        id: 'profile',
        status: 200,
        context: {
          auditLogEnabled,
          tfaDevices: { mode: 'auth-and-writes', webauthn: [] },
          memberships: { objects: [], total: 0 },
        },
        validation: { ok: true, missing: [], unmodelled: false },
      },
    ],
  }
}

test('parseInventoryOptions parses supported flags and rejects invalid usage', () => {
  assert.deepEqual(parseInventoryOptions([]), { json: false })
  assert.deepEqual(parseInventoryOptions(['--json']), { json: true })
  assert.deepEqual(
    parseInventoryOptions([
      '--json',
      '--compare',
      '/tmp/before.json',
      '--snapshot',
      '/tmp/after.json',
    ]),
    {
      json: true,
      compare: '/tmp/before.json',
      snapshot: '/tmp/after.json',
    },
  )

  for (const args of [
    ['--compare'],
    ['--snapshot'],
    ['--compare', ''],
    ['--snapshot', '--json'],
  ]) {
    assert.throws(
      () => parseInventoryOptions(args),
      /Missing npm snapshot path/,
    )
  }

  for (const args of [['--unknown'], ['positional']]) {
    assert.throws(
      () => parseInventoryOptions(args),
      /Unknown npm inventory option/,
    )
  }
})

test('writeInventorySnapshot rejects destinations inside checkout and writes atomically outside', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-inv-opts-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

  const checkoutDir = path.join(tmpDir, 'checkout')
  const nestedDir = path.join(checkoutDir, 'sub')
  const outsideDir = path.join(tmpDir, 'outside')
  mkdirSync(nestedDir, { recursive: true })
  mkdirSync(outsideDir, { recursive: true })

  const snapshot = sampleSnapshot()

  // Rejects default REPO_ROOT and subdir inside REPO_ROOT without touching repo
  await assert.rejects(
    writeInventorySnapshot(path.join(REPO_ROOT, 'snap.json'), snapshot),
    /inside the checkout/,
  )
  await assert.rejects(
    writeInventorySnapshot(
      path.join(REPO_ROOT, '.vowen', 'snap.json'),
      snapshot,
    ),
    /inside the checkout/,
  )

  // Rejects custom checkout root and nested dir
  await assert.rejects(
    writeInventorySnapshot(path.join(checkoutDir, 'snap.json'), snapshot, {
      checkout: checkoutDir,
    }),
    /inside the checkout/,
  )
  await assert.rejects(
    writeInventorySnapshot(path.join(nestedDir, 'snap.json'), snapshot, {
      checkout: checkoutDir,
    }),
    /inside the checkout/,
  )

  // Writes successfully outside checkout
  const dest = path.join(outsideDir, 'snapshot.json')
  await writeInventorySnapshot(dest, snapshot, { checkout: checkoutDir })
  const written = JSON.parse(readFileSync(dest, 'utf8')) as InventorySnapshot
  assert.equal(written.account, 'alice')
  assert.equal(written.version, 1)
  assert.equal(written.pages[0]?.id, 'profile')

  // Cleans up temp file when rename fails (destination is an existing directory)
  const dirAsTarget = path.join(outsideDir, 'existing-dir')
  mkdirSync(dirAsTarget)
  await assert.rejects(
    writeInventorySnapshot(dirAsTarget, snapshot, { checkout: checkoutDir }),
  )
})

test('runInventorySnapshotOptions handles noop, snapshot, compare, and combined modes', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-inv-run-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

  const current = sampleInventory(true)

  assert.equal(
    await runInventorySnapshotOptions(current, { json: false }),
    undefined,
  )

  const snapshotOut = path.join(tmpDir, 'out.json')
  assert.equal(
    await runInventorySnapshotOptions(current, { snapshot: snapshotOut }),
    undefined,
  )
  const saved = JSON.parse(
    readFileSync(snapshotOut, 'utf8'),
  ) as InventorySnapshot
  assert.equal(saved.account, 'alice')

  const compareUnchanged = path.join(tmpDir, 'unchanged.json')
  writeFileSync(compareUnchanged, JSON.stringify(sampleSnapshot(true)), 'utf8')
  assert.deepEqual(
    (
      await runInventorySnapshotOptions(current, { compare: compareUnchanged })
    )?.map(({ id, state }) => ({ id, state })),
    [{ id: 'profile', state: 'unchanged' }],
  )

  const compareChanged = path.join(tmpDir, 'changed.json')
  writeFileSync(compareChanged, JSON.stringify(sampleSnapshot(false)), 'utf8')
  const secondOut = path.join(tmpDir, 'second.json')
  assert.deepEqual(
    (
      await runInventorySnapshotOptions(current, {
        compare: compareChanged,
        snapshot: secondOut,
      })
    )?.map(({ id, state }) => ({ id, state })),
    [{ id: 'profile', state: 'changed' }],
  )
  assert.equal(
    (JSON.parse(readFileSync(secondOut, 'utf8')) as InventorySnapshot).account,
    'alice',
  )

  assert.deepEqual(
    (
      await runInventorySnapshotOptions(sampleInventory(true, true), {
        compare: compareUnchanged,
      })
    )?.map(({ id, state }) => ({ id, state })),
    [{ id: 'profile', state: 'unavailable' }],
  )
})
