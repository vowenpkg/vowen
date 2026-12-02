import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import {
  admitCiFixControl,
  isCiFixControlContext,
  isCiFixControlNonemptyString,
  isCiFixControlRecord,
  isCiFixControlSafeTimestamp,
  isCiFixControlSnapshot,
  resumeCiFixControl,
  stopCiFixControl,
  type CiFixControlContext,
  type CiFixControlSnapshot,
} from '../../../../../.vowen/scripts/ci/fix/control.mts'

const BASE_SNAPSHOT: CiFixControlSnapshot = {
  mode: 'running',
  epoch: 3,
  policyRevision: 'rev-1',
  actor: 'operator',
  updatedAtMs: 1000,
}

const BASE_CONTEXT: CiFixControlContext = {
  expectedEpoch: 3,
  expectedPolicyRevision: 'rev-1',
  nowMs: 2000,
  maxAgeMs: 1500,
  observedAtMs: 1500,
}

describe('ci/fix/control', () => {
  test('primitive and structure type guards validate inputs accurately', () => {
    assert.equal(isCiFixControlRecord({ a: 1 }), true)
    assert.equal(isCiFixControlRecord(null), false)
    assert.equal(isCiFixControlRecord([]), false)
    assert.equal(isCiFixControlRecord('str'), false)

    assert.equal(isCiFixControlNonemptyString('abc'), true)
    assert.equal(isCiFixControlNonemptyString('   '), false)
    assert.equal(isCiFixControlNonemptyString(42), false)

    assert.equal(isCiFixControlSafeTimestamp(0), true)
    assert.equal(isCiFixControlSafeTimestamp(1000), true)
    assert.equal(isCiFixControlSafeTimestamp(-1), false)
    assert.equal(isCiFixControlSafeTimestamp(1.2), false)
    assert.equal(
      isCiFixControlSafeTimestamp(Number.MAX_SAFE_INTEGER + 1),
      false,
    )
    assert.equal(isCiFixControlSafeTimestamp('1000'), false)

    assert.equal(isCiFixControlSnapshot(BASE_SNAPSHOT), true)
    assert.equal(
      isCiFixControlSnapshot({ ...BASE_SNAPSHOT, mode: 'stopped' }),
      true,
    )
    assert.equal(
      isCiFixControlSnapshot({ ...BASE_SNAPSHOT, mode: 'paused' }),
      false,
    )
    assert.equal(isCiFixControlSnapshot({ ...BASE_SNAPSHOT, epoch: 0 }), false)
    assert.equal(
      isCiFixControlSnapshot({ ...BASE_SNAPSHOT, policyRevision: '' }),
      false,
    )
    assert.equal(
      isCiFixControlSnapshot({ ...BASE_SNAPSHOT, actor: ' ' }),
      false,
    )
    assert.equal(
      isCiFixControlSnapshot({ ...BASE_SNAPSHOT, updatedAtMs: -5 }),
      false,
    )

    assert.equal(isCiFixControlContext(BASE_CONTEXT), true)
    assert.equal(isCiFixControlContext(null), false)
    assert.equal(
      isCiFixControlContext({ ...BASE_CONTEXT, expectedEpoch: 0 }),
      false,
    )
    assert.equal(
      isCiFixControlContext({ ...BASE_CONTEXT, expectedPolicyRevision: '' }),
      false,
    )
    assert.equal(isCiFixControlContext({ ...BASE_CONTEXT, nowMs: -1 }), false)
    assert.equal(
      isCiFixControlContext({ ...BASE_CONTEXT, observedAtMs: 1.5 }),
      false,
    )
    assert.equal(
      isCiFixControlContext({ ...BASE_CONTEXT, maxAgeMs: -1 }),
      false,
    )
  })

  test('admitCiFixControl rejects invalid snapshots, stopped mode, context errors, and admits valid running control', () => {
    assert.deepEqual(admitCiFixControl(null, BASE_CONTEXT), {
      admitted: false,
      reason: 'malformed control snapshot',
    })
    assert.deepEqual(
      admitCiFixControl({ ...BASE_SNAPSHOT, mode: 'stopped' }, BASE_CONTEXT),
      {
        admitted: false,
        reason: 'control is stopped',
      },
    )
    assert.deepEqual(
      admitCiFixControl(BASE_SNAPSHOT, {
        ...BASE_CONTEXT,
        expectedEpoch: 0,
      }),
      {
        admitted: false,
        reason: 'invalid admission context',
      },
    )
    assert.deepEqual(
      admitCiFixControl(BASE_SNAPSHOT, {
        ...BASE_CONTEXT,
        observedAtMs: 2500,
      }),
      {
        admitted: false,
        reason: 'control observation is stale or in the future',
      },
    )
    assert.deepEqual(
      admitCiFixControl(BASE_SNAPSHOT, {
        ...BASE_CONTEXT,
        nowMs: 5000,
        observedAtMs: 1500,
        maxAgeMs: 1000,
      }),
      {
        admitted: false,
        reason: 'control observation is stale or in the future',
      },
    )
    assert.deepEqual(
      admitCiFixControl({ ...BASE_SNAPSHOT, updatedAtMs: 2500 }, BASE_CONTEXT),
      {
        admitted: false,
        reason: 'control update is in the future',
      },
    )
    assert.deepEqual(
      admitCiFixControl({ ...BASE_SNAPSHOT, updatedAtMs: 1800 }, BASE_CONTEXT),
      {
        admitted: false,
        reason: 'control update is newer than the observed snapshot',
      },
    )
    assert.deepEqual(
      admitCiFixControl({ ...BASE_SNAPSHOT, epoch: 4 }, BASE_CONTEXT),
      {
        admitted: false,
        reason: 'control epoch mismatch',
      },
    )
    assert.deepEqual(
      admitCiFixControl(
        { ...BASE_SNAPSHOT, policyRevision: 'rev-2' },
        BASE_CONTEXT,
      ),
      {
        admitted: false,
        reason: 'policy revision mismatch',
      },
    )
    assert.deepEqual(admitCiFixControl(BASE_SNAPSHOT, BASE_CONTEXT), {
      admitted: true,
      snapshot: BASE_SNAPSHOT,
    })
  })

  test('stopCiFixControl transitions to stopped and rejects invalid inputs', () => {
    const stopped = stopCiFixControl(BASE_SNAPSHOT, 'admin', 1500)
    assert.deepEqual(stopped, {
      ...BASE_SNAPSHOT,
      mode: 'stopped',
      epoch: 4,
      actor: 'admin',
      updatedAtMs: 1500,
    })

    assert.throws(
      () => stopCiFixControl({} as CiFixControlSnapshot, 'admin', 1500),
      /Where: stop\./u,
    )
    assert.throws(
      () => stopCiFixControl(BASE_SNAPSHOT, ' ', 1500),
      /Where: stop\./u,
    )
    assert.throws(
      () => stopCiFixControl(BASE_SNAPSHOT, 'admin', -1),
      /Where: stop\./u,
    )
    assert.throws(
      () =>
        stopCiFixControl(
          { ...BASE_SNAPSHOT, epoch: Number.MAX_SAFE_INTEGER },
          'admin',
          1500,
        ),
      /Where: stop\./u,
    )
    assert.throws(
      () => stopCiFixControl(BASE_SNAPSHOT, 'admin', 999),
      /Where: stop\./u,
    )
  })

  test('resumeCiFixControl requires exact true authorization, transitions to running, and validates inputs', () => {
    const stopped: CiFixControlSnapshot = {
      ...BASE_SNAPSHOT,
      mode: 'stopped',
      epoch: 4,
      updatedAtMs: 1500,
    }
    const resumed = resumeCiFixControl(stopped, 'admin', true, 2000)
    assert.deepEqual(resumed, {
      ...stopped,
      mode: 'running',
      epoch: 5,
      actor: 'admin',
      updatedAtMs: 2000,
    })

    for (const auth of [false, 'true', 1, undefined, null]) {
      assert.throws(
        () => resumeCiFixControl(stopped, 'admin', auth, 2000),
        /Where: resume authorization\./u,
      )
    }

    assert.throws(
      () => resumeCiFixControl({} as CiFixControlSnapshot, 'admin', true, 2000),
      /Where: resume\./u,
    )
    assert.throws(
      () => resumeCiFixControl(stopped, '', true, 2000),
      /Where: resume\./u,
    )
    assert.throws(
      () => resumeCiFixControl(stopped, 'admin', true, -1),
      /Where: resume\./u,
    )
    assert.throws(
      () =>
        resumeCiFixControl(
          { ...stopped, epoch: Number.MAX_SAFE_INTEGER },
          'admin',
          true,
          2000,
        ),
      /Where: resume\./u,
    )
    assert.throws(
      () => resumeCiFixControl(stopped, 'admin', true, 1499),
      /Where: resume\./u,
    )
  })
})
