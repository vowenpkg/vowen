import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createCiFixTaskState,
  transitionCiFixTaskState,
} from '../../../../../../.vowen/scripts/ci/fix/task/state.mts'
import type {
  CiFixTaskAdmission,
  CiFixTaskEvent,
  CiFixTaskIdentity,
  CiFixTaskLease,
  CiFixTaskState,
} from '../../../../../../.vowen/scripts/ci/fix/task/state.mts'

const SHA1_BASE = 'a'.repeat(40)
const SHA1_HEAD = 'b'.repeat(40)
const SHA256_BASE = 'c'.repeat(64)
const SHA256_HEAD = 'd'.repeat(64)
const ARTIFACT_DIGEST = `sha256:${'e'.repeat(64)}`
const OTHER_ARTIFACT_DIGEST = `sha256:${'f'.repeat(64)}`

function makeIdentity(
  overrides: Partial<CiFixTaskIdentity> = {},
): CiFixTaskIdentity {
  return {
    repository: 'owner/repo',
    taskId: 'task-1',
    generation: 1,
    baseSha: SHA1_BASE,
    headSha: SHA1_HEAD,
    policyRevision: 'policy-v1',
    controlEpoch: 1,
    ...overrides,
  }
}

function makeLease(overrides: Partial<CiFixTaskLease> = {}): CiFixTaskLease {
  return {
    owner: 'worker-1',
    token: 'token-1',
    expiresAtMs: 2000,
    ...overrides,
  }
}

function makeAdmission(
  overrides: Partial<CiFixTaskAdmission> = {},
): CiFixTaskAdmission {
  return {
    policyRevision: 'policy-v1',
    controlEpoch: 1,
    ...overrides,
  }
}

function makeQueuedState(
  overrides: {
    identity?: Partial<CiFixTaskIdentity>
    lease?: Partial<CiFixTaskLease>
  } = {},
): CiFixTaskState {
  const created = createCiFixTaskState(
    makeIdentity(overrides.identity),
    makeLease(overrides.lease),
    1000,
  )
  assert.equal(created.ok, true)
  return created.state
}

function makeEventBase(
  overrides: {
    identity?: Partial<CiFixTaskIdentity>
    leaseOwner?: string
    leaseToken?: string
  } = {},
) {
  return {
    identity: makeIdentity(overrides.identity),
    leaseOwner: overrides.leaseOwner ?? 'worker-1',
    leaseToken: overrides.leaseToken ?? 'token-1',
  }
}

test('createCiFixTaskState creates queued state for valid inputs (40-char and 64-char SHAs)', () => {
  const res1 = createCiFixTaskState(makeIdentity(), makeLease(), 1000)
  assert.deepEqual(res1, {
    ok: true,
    state: {
      status: 'queued',
      identity: makeIdentity(),
      lease: makeLease(),
    },
  })

  const res2 = createCiFixTaskState(
    makeIdentity({ baseSha: SHA256_BASE, headSha: SHA256_HEAD }),
    makeLease({ expiresAtMs: 1 }),
    0,
  )
  assert.equal(res2.ok, true)
})

test('createCiFixTaskState rejects invalid identities', () => {
  const badIdentities: unknown[] = [
    null,
    'not-an-object',
    makeIdentity({ repository: '   ' }),
    makeIdentity({ taskId: '' }),
    makeIdentity({ generation: 0 }),
    makeIdentity({ generation: 1.5 }),
    makeIdentity({ baseSha: 'short' }),
    makeIdentity({ headSha: 'G'.repeat(40) }),
    makeIdentity({ policyRevision: '' }),
    makeIdentity({ controlEpoch: -1 }),
  ]

  for (const identity of badIdentities) {
    const result = createCiFixTaskState(
      identity as CiFixTaskIdentity,
      makeLease(),
      1000,
    )
    assert.deepEqual(result, {
      ok: false,
      reason: 'task identity is invalid',
    })
  }
})

test('createCiFixTaskState rejects invalid leases or current times', () => {
  const badCases: Array<[unknown, number]> = [
    [null, 1000],
    ['bad-lease', 1000],
    [makeLease({ owner: '  ' }), 1000],
    [makeLease({ token: '' }), 1000],
    [makeLease({ expiresAtMs: -1 }), 0],
    [makeLease({ expiresAtMs: 1.5 }), 0],
    [makeLease({ expiresAtMs: 1000 }), -1],
    [makeLease({ expiresAtMs: 1000 }), 1.2],
    [makeLease({ expiresAtMs: 1000 }), 1000],
    [makeLease({ expiresAtMs: 999 }), 1000],
  ]

  for (const [lease, nowMs] of badCases) {
    const result = createCiFixTaskState(
      makeIdentity(),
      lease as CiFixTaskLease,
      nowMs,
    )
    assert.deepEqual(result, {
      ok: false,
      reason: 'task lease or current time is invalid',
    })
  }
})

test('transitionCiFixTaskState walks full lifecycle through running, waiting, and completion', () => {
  const admission = makeAdmission()
  const base = makeEventBase()
  const queued = makeQueuedState()

  const dispatchingRes = transitionCiFixTaskState(
    queued,
    { ...base, type: 'dispatch', operationId: 'op-1' },
    admission,
    1100,
  )
  assert.equal(dispatchingRes.ok, true)
  assert.equal(dispatchingRes.state.status, 'dispatching')
  assert.equal(dispatchingRes.state.outcomeUnknown, false)

  const unknownRes = transitionCiFixTaskState(
    dispatchingRes.state,
    { ...base, type: 'dispatch-unknown', operationId: 'op-1' },
    admission,
    1200,
  )
  assert.equal(unknownRes.ok, true)
  assert.equal(unknownRes.state.status, 'dispatching')
  assert.equal(unknownRes.state.outcomeUnknown, true)

  const runningRes = transitionCiFixTaskState(
    unknownRes.state,
    {
      ...base,
      type: 'workflow-start',
      operationId: 'op-1',
      workflowRunId: 42,
      workflowAttempt: 1,
    },
    admission,
    1300,
  )
  assert.equal(runningRes.ok, true)
  assert.equal(runningRes.state.status, 'running')

  const waitingRes = transitionCiFixTaskState(
    runningRes.state,
    { ...base, type: 'wait', workflowRunId: 42, workflowAttempt: 1 },
    admission,
    1400,
  )
  assert.equal(waitingRes.ok, true)
  assert.equal(waitingRes.state.status, 'waiting')

  const waitingAgainRes = transitionCiFixTaskState(
    waitingRes.state,
    { ...base, type: 'wait', workflowRunId: 42, workflowAttempt: 1 },
    admission,
    1450,
  )
  assert.equal(waitingAgainRes.ok, true)
  assert.equal(waitingAgainRes.state.status, 'waiting')

  const completedRes = transitionCiFixTaskState(
    waitingAgainRes.state,
    {
      ...base,
      type: 'complete',
      workflowRunId: 42,
      workflowAttempt: 1,
      result: 'succeeded',
      artifactDigest: ARTIFACT_DIGEST,
    },
    admission,
    1500,
  )
  assert.deepEqual(completedRes, {
    ok: true,
    state: {
      status: 'succeeded',
      identity: makeIdentity(),
      lease: makeLease(),
      operationId: 'op-1',
      workflowRunId: 42,
      workflowAttempt: 1,
      artifactDigest: ARTIFACT_DIGEST,
    },
  })

  // Idempotent duplicate completion returns the exact terminal state.
  const idempotentRes = transitionCiFixTaskState(
    completedRes.state,
    {
      ...base,
      type: 'complete',
      workflowRunId: 42,
      workflowAttempt: 1,
      result: 'succeeded',
      artifactDigest: ARTIFACT_DIGEST,
    },
    admission,
    1600,
  )
  assert.deepEqual(idempotentRes, completedRes)

  // Can also transition directly from running to failed.
  const failedRes = transitionCiFixTaskState(
    runningRes.state,
    {
      ...base,
      type: 'complete',
      workflowRunId: 42,
      workflowAttempt: 1,
      result: 'failed',
      artifactDigest: ARTIFACT_DIGEST,
    },
    admission,
    1500,
  )
  assert.equal(failedRes.ok, true)
  assert.equal(failedRes.state.status, 'failed')
})

test('transitionCiFixTaskState validates context, lease, admission, identity, and events', () => {
  const queued = makeQueuedState()
  const admission = makeAdmission()
  const base = makeEventBase()
  const validDispatch: CiFixTaskEvent = {
    ...base,
    type: 'dispatch',
    operationId: 'op-1',
  }

  // Invalid state or time
  assert.deepEqual(
    transitionCiFixTaskState(queued, validDispatch, admission, -1),
    { ok: false, reason: 'task state or current time is invalid' },
  )
  assert.deepEqual(
    transitionCiFixTaskState(
      { ...queued, identity: makeIdentity({ taskId: '' }) },
      validDispatch,
      admission,
      1100,
    ),
    { ok: false, reason: 'task state or current time is invalid' },
  )
  assert.deepEqual(
    transitionCiFixTaskState(
      { ...queued, lease: makeLease({ owner: '' }) },
      validDispatch,
      admission,
      1100,
    ),
    { ok: false, reason: 'task state or current time is invalid' },
  )

  // Expired lease
  assert.deepEqual(
    transitionCiFixTaskState(queued, validDispatch, admission, 2000),
    { ok: false, reason: 'lease expired' },
  )

  // Invalid or mismatched admission
  const badAdmissions: unknown[] = [
    null,
    'bad',
    makeAdmission({ policyRevision: '' }),
    makeAdmission({ controlEpoch: 0 }),
    makeAdmission({ policyRevision: 'policy-v2' }),
    makeAdmission({ controlEpoch: 2 }),
  ]
  for (const badAdmission of badAdmissions) {
    assert.deepEqual(
      transitionCiFixTaskState(
        queued,
        validDispatch,
        badAdmission as CiFixTaskAdmission,
        1100,
      ),
      {
        ok: false,
        reason: 'current admission policy or control epoch mismatch',
      },
    )
  }

  // Invalid events
  const badEvents: unknown[] = [
    null,
    'not-an-event',
    { ...validDispatch, identity: makeIdentity({ repository: '' }) },
    { ...validDispatch, leaseOwner: '' },
    { ...validDispatch, leaseToken: ' ' },
    { ...base, type: 'dispatch', operationId: '' },
    { ...base, type: 'dispatch-unknown', operationId: '  ' },
    {
      ...base,
      type: 'workflow-start',
      operationId: '',
      workflowRunId: 1,
      workflowAttempt: 1,
    },
    {
      ...base,
      type: 'workflow-start',
      operationId: 'op-1',
      workflowRunId: 0,
      workflowAttempt: 1,
    },
    { ...base, type: 'wait', workflowRunId: 1, workflowAttempt: 0 },
    {
      ...base,
      type: 'complete',
      workflowRunId: 0,
      workflowAttempt: 1,
      result: 'succeeded',
      artifactDigest: ARTIFACT_DIGEST,
    },
    {
      ...base,
      type: 'complete',
      workflowRunId: 1,
      workflowAttempt: 1,
      result: 'cancelled',
      artifactDigest: ARTIFACT_DIGEST,
    },
    {
      ...base,
      type: 'complete',
      workflowRunId: 1,
      workflowAttempt: 1,
      result: 'succeeded',
      artifactDigest: 'md5:1234',
    },
    { ...base, type: 'unknown-event-type' },
  ]
  for (const badEvent of badEvents) {
    assert.deepEqual(
      transitionCiFixTaskState(
        queued,
        badEvent as CiFixTaskEvent,
        admission,
        1100,
      ),
      { ok: false, reason: 'task event is invalid' },
    )
  }

  // Identity mismatch across every field
  const mismatchedIdentities: Array<Partial<CiFixTaskIdentity>> = [
    { repository: 'other/repo' },
    { taskId: 'task-2' },
    { generation: 2 },
    { baseSha: SHA256_BASE },
    { headSha: SHA256_HEAD },
    { policyRevision: 'policy-v2' },
    { controlEpoch: 2 },
  ]
  for (const override of mismatchedIdentities) {
    assert.deepEqual(
      transitionCiFixTaskState(
        queued,
        {
          ...validDispatch,
          identity: makeIdentity(override),
        },
        admission,
        1100,
      ),
      { ok: false, reason: 'task identity mismatch' },
    )
  }

  // Lease owner / token mismatch
  assert.deepEqual(
    transitionCiFixTaskState(
      queued,
      { ...validDispatch, leaseOwner: 'worker-2' },
      admission,
      1100,
    ),
    { ok: false, reason: 'lease mismatch' },
  )
  assert.deepEqual(
    transitionCiFixTaskState(
      queued,
      { ...validDispatch, leaseToken: 'token-2' },
      admission,
      1100,
    ),
    { ok: false, reason: 'lease mismatch' },
  )
})

test('transitionCiFixTaskState rejects invalid state-specific and terminal transitions', () => {
  const admission = makeAdmission()
  const base = makeEventBase()
  const queued = makeQueuedState()

  const dispatchingRes = transitionCiFixTaskState(
    queued,
    { ...base, type: 'dispatch', operationId: 'op-1' },
    admission,
    1100,
  )
  assert.equal(dispatchingRes.ok, true)
  const dispatching = dispatchingRes.state

  // Dispatch when not queued
  assert.deepEqual(
    transitionCiFixTaskState(
      dispatching,
      { ...base, type: 'dispatch', operationId: 'op-2' },
      admission,
      1150,
    ),
    { ok: false, reason: 'task is not queued' },
  )

  // dispatch-unknown when not dispatching or wrong operationId
  assert.deepEqual(
    transitionCiFixTaskState(
      queued,
      { ...base, type: 'dispatch-unknown', operationId: 'op-1' },
      admission,
      1150,
    ),
    { ok: false, reason: 'dispatch operation mismatch' },
  )
  assert.deepEqual(
    transitionCiFixTaskState(
      dispatching,
      { ...base, type: 'dispatch-unknown', operationId: 'op-wrong' },
      admission,
      1150,
    ),
    { ok: false, reason: 'dispatch operation mismatch' },
  )

  // workflow-start when not dispatching or wrong operationId
  assert.deepEqual(
    transitionCiFixTaskState(
      queued,
      {
        ...base,
        type: 'workflow-start',
        operationId: 'op-1',
        workflowRunId: 42,
        workflowAttempt: 1,
      },
      admission,
      1150,
    ),
    { ok: false, reason: 'dispatch operation mismatch' },
  )
  assert.deepEqual(
    transitionCiFixTaskState(
      dispatching,
      {
        ...base,
        type: 'workflow-start',
        operationId: 'op-wrong',
        workflowRunId: 42,
        workflowAttempt: 1,
      },
      admission,
      1150,
    ),
    { ok: false, reason: 'dispatch operation mismatch' },
  )

  const runningRes = transitionCiFixTaskState(
    dispatching,
    {
      ...base,
      type: 'workflow-start',
      operationId: 'op-1',
      workflowRunId: 42,
      workflowAttempt: 1,
    },
    admission,
    1200,
  )
  assert.equal(runningRes.ok, true)
  const running = runningRes.state

  // wait / complete mismatches (wrong state, wrong runId, wrong attempt)
  for (const event of [
    { ...base, type: 'wait', workflowRunId: 42, workflowAttempt: 1 },
    {
      ...base,
      type: 'complete',
      workflowRunId: 42,
      workflowAttempt: 1,
      result: 'succeeded',
      artifactDigest: ARTIFACT_DIGEST,
    },
  ] satisfies CiFixTaskEvent[]) {
    assert.deepEqual(transitionCiFixTaskState(queued, event, admission, 1250), {
      ok: false,
      reason: 'workflow run or attempt mismatch',
    })
    assert.deepEqual(
      transitionCiFixTaskState(
        running,
        { ...event, workflowRunId: 99 },
        admission,
        1250,
      ),
      { ok: false, reason: 'workflow run or attempt mismatch' },
    )
    assert.deepEqual(
      transitionCiFixTaskState(
        running,
        { ...event, workflowAttempt: 2 },
        admission,
        1250,
      ),
      { ok: false, reason: 'workflow run or attempt mismatch' },
    )
  }

  // Terminal state rejections (non-complete event, or mismatched completion fields)
  const completedRes = transitionCiFixTaskState(
    running,
    {
      ...base,
      type: 'complete',
      workflowRunId: 42,
      workflowAttempt: 1,
      result: 'succeeded',
      artifactDigest: ARTIFACT_DIGEST,
    },
    admission,
    1300,
  )
  assert.equal(completedRes.ok, true)
  const terminal = completedRes.state

  const terminalRejectEvents: CiFixTaskEvent[] = [
    { ...base, type: 'wait', workflowRunId: 42, workflowAttempt: 1 },
    {
      ...base,
      type: 'complete',
      workflowRunId: 42,
      workflowAttempt: 1,
      result: 'failed',
      artifactDigest: ARTIFACT_DIGEST,
    },
    {
      ...base,
      type: 'complete',
      workflowRunId: 43,
      workflowAttempt: 1,
      result: 'succeeded',
      artifactDigest: ARTIFACT_DIGEST,
    },
    {
      ...base,
      type: 'complete',
      workflowRunId: 42,
      workflowAttempt: 2,
      result: 'succeeded',
      artifactDigest: ARTIFACT_DIGEST,
    },
    {
      ...base,
      type: 'complete',
      workflowRunId: 42,
      workflowAttempt: 1,
      result: 'succeeded',
      artifactDigest: OTHER_ARTIFACT_DIGEST,
    },
  ]

  for (const event of terminalRejectEvents) {
    assert.deepEqual(
      transitionCiFixTaskState(terminal, event, admission, 1400),
      { ok: false, reason: 'task is terminal' },
    )
  }
})
