import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  readDeliveryRecord,
  writeDeliveryRecord,
} from '../../../../../.vowen/scripts/git/commit/state.mts'
import type { DeliveryRecord } from '../../../../../.vowen/scripts/git/commit/state.mts'
import {
  clearPath,
  setPath,
} from '../../../../../.vowen/scripts/paths/runtime.mts'
import {
  closeVowenState,
  openVowenState,
} from '../../../../../.vowen/scripts/state/db.mts'

function withTempStateDb(t: test.TestContext): void {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-delivery-state-'))
  closeVowenState()
  setPath('socket-state-dir', dir)
  t.after(() => {
    closeVowenState()
    clearPath('socket-state-dir')
    rmSync(dir, { recursive: true, force: true })
  })
}

function makeRecord(overrides: Partial<DeliveryRecord> = {}): DeliveryRecord {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    repoRoot: '/tmp/repo',
    commonDir: '/tmp/repo/.git',
    message: 'feat(git): test delivery',
    paths: ['file.txt'],
    initialHead: 'a'.repeat(40),
    verification: 'unknown',
    cleanup: 'pending',
    route: {
      repo: 'owner/repo',
      defaultBranch: 'main',
      headRepo: 'owner/repo',
      sourceBranch: 'feat/test',
      route: 'pr',
    },
    phase: 'captured',
    timings: {},
    delivered: false,
    ...overrides,
  }
}

test('writeDeliveryRecord and readDeliveryRecord round-trip and upsert records', t => {
  withTempStateDb(t)
  const record = makeRecord()
  writeDeliveryRecord(record)
  assert.deepEqual(readDeliveryRecord(record.id), record)

  const updated = makeRecord({
    phase: 'pr-delivered',
    delivered: true,
    timings: { commit: 12 },
    url: 'https://github.com/owner/repo/pull/1',
  })
  writeDeliveryRecord(updated)
  assert.deepEqual(readDeliveryRecord(record.id), updated)
})

test('readDeliveryRecord throws when record is missing', t => {
  withTempStateDb(t)
  assert.throws(
    () => readDeliveryRecord('22222222-2222-4222-8222-222222222222'),
    /Delivery record not found\. Fix: use the ID returned by git:commit\./u,
  )
})

test('readDeliveryRecord throws when stored record JSON fails validation', t => {
  withTempStateDb(t)
  const id = '33333333-3333-4333-8333-333333333333'
  const db = openVowenState()
  const invalidPayloads: unknown[] = [
    null,
    { ...makeRecord(), id: 'wrong-id' },
    { ...makeRecord({ id }), paths: 'not-an-array' },
    { ...makeRecord({ id }), repoRoot: '' },
    { ...makeRecord({ id }), route: undefined },
    { ...makeRecord({ id }), timings: undefined },
  ]
  for (const payload of invalidPayloads) {
    db.prepare(
      'INSERT OR REPLACE INTO local_delivery (id, record_json, updated_at) VALUES (?, ?, ?)',
    ).run(id, JSON.stringify(payload), Date.now())
    assert.throws(
      () => readDeliveryRecord(id),
      /Invalid delivery record\. Fix: inspect the recorded delivery before retrying\./u,
    )
  }
})
