export interface CiFixTaskIdentity {
  readonly repository: string
  readonly taskId: string
  readonly generation: number
  readonly baseSha: string
  readonly headSha: string
  readonly policyRevision: string
  readonly controlEpoch: number
}

export interface CiFixTaskLease {
  readonly owner: string
  readonly token: string
  readonly expiresAtMs: number
}

export interface CiFixTaskAdmission {
  readonly policyRevision: string
  readonly controlEpoch: number
}

interface CiFixTaskBase {
  readonly identity: CiFixTaskIdentity
  readonly lease: CiFixTaskLease
}

export type CiFixTaskState =
  | (CiFixTaskBase & { readonly status: 'queued' })
  | (CiFixTaskBase & {
      readonly status: 'dispatching'
      readonly operationId: string
      readonly outcomeUnknown: boolean
    })
  | (CiFixTaskBase & {
      readonly status: 'running' | 'waiting'
      readonly operationId: string
      readonly workflowRunId: number
      readonly workflowAttempt: number
    })
  | (CiFixTaskBase & {
      readonly status: 'succeeded' | 'failed'
      readonly operationId: string
      readonly workflowRunId: number
      readonly workflowAttempt: number
      readonly artifactDigest: string
    })

interface CiFixTaskEventBase {
  readonly identity: CiFixTaskIdentity
  readonly leaseOwner: string
  readonly leaseToken: string
}

export type CiFixTaskEvent =
  | (CiFixTaskEventBase & {
      readonly type: 'dispatch'
      readonly operationId: string
    })
  | (CiFixTaskEventBase & {
      readonly type: 'dispatch-unknown'
      readonly operationId: string
    })
  | (CiFixTaskEventBase & {
      readonly type: 'workflow-start'
      readonly operationId: string
      readonly workflowRunId: number
      readonly workflowAttempt: number
    })
  | (CiFixTaskEventBase & {
      readonly type: 'wait'
      readonly workflowRunId: number
      readonly workflowAttempt: number
    })
  | (CiFixTaskEventBase & {
      readonly type: 'complete'
      readonly workflowRunId: number
      readonly workflowAttempt: number
      readonly result: 'succeeded' | 'failed'
      readonly artifactDigest: string
    })

export type CiFixTaskTransition =
  | { readonly ok: true; readonly state: CiFixTaskState }
  | { readonly ok: false; readonly reason: string }

export function createCiFixTaskState(
  identity: CiFixTaskIdentity,
  lease: CiFixTaskLease,
  nowMs: number,
): CiFixTaskTransition {
  if (!validIdentity(identity)) {
    return reject('task identity is invalid')
  }
  if (!validLease(lease) || !validTime(nowMs) || lease.expiresAtMs <= nowMs) {
    return reject('task lease or current time is invalid')
  }
  return { ok: true, state: { status: 'queued', identity, lease } }
}

export function transitionCiFixTaskState(
  state: CiFixTaskState,
  event: CiFixTaskEvent,
  admission: CiFixTaskAdmission,
  nowMs: number,
): CiFixTaskTransition {
  const contextError = validateTransitionContext(state, event, admission, nowMs)
  if (contextError !== undefined) {
    return reject(contextError)
  }
  if (isTerminalCiFixTaskState(state)) {
    if (event.type === 'complete' && sameCompletion(state, event)) {
      return { ok: true, state }
    }
    return reject('task is terminal')
  }
  return transitionActiveTaskState(state, event)
}

function isTerminalCiFixTaskState(
  state: CiFixTaskState,
): state is Extract<
  CiFixTaskState,
  { readonly status: 'failed' | 'succeeded' }
> {
  return state.status === 'failed' || state.status === 'succeeded'
}

function validateTransitionContext(
  state: CiFixTaskState,
  event: CiFixTaskEvent,
  admission: CiFixTaskAdmission,
  nowMs: number,
): string | undefined {
  if (
    !validTime(nowMs) ||
    !validIdentity(state.identity) ||
    !validLease(state.lease)
  ) {
    return 'task state or current time is invalid'
  }
  if (state.lease.expiresAtMs <= nowMs) {
    return 'lease expired'
  }
  if (
    !validAdmission(admission) ||
    admission.policyRevision !== state.identity.policyRevision ||
    admission.controlEpoch !== state.identity.controlEpoch
  ) {
    return 'current admission policy or control epoch mismatch'
  }
  if (!validEvent(event)) {
    return 'task event is invalid'
  }
  if (!sameIdentity(state.identity, event.identity)) {
    return 'task identity mismatch'
  }
  if (
    event.leaseOwner !== state.lease.owner ||
    event.leaseToken !== state.lease.token
  ) {
    return 'lease mismatch'
  }
  return undefined
}

function transitionActiveTaskState(
  state: Exclude<CiFixTaskState, { readonly status: 'succeeded' | 'failed' }>,
  event: CiFixTaskEvent,
): CiFixTaskTransition {
  switch (event.type) {
    case 'dispatch':
      return transitionDispatch(state, event)
    case 'dispatch-unknown':
      return transitionDispatchUnknown(state, event)
    case 'workflow-start':
      return transitionWorkflowStart(state, event)
    case 'wait':
      return transitionWorkflowWait(state, event)
    case 'complete':
      return transitionWorkflowComplete(state, event)
  }
}

function transitionDispatch(
  state: Exclude<CiFixTaskState, { readonly status: 'succeeded' | 'failed' }>,
  event: Extract<CiFixTaskEvent, { readonly type: 'dispatch' }>,
): CiFixTaskTransition {
  if (state.status !== 'queued') {
    return reject('task is not queued')
  }
  return {
    ok: true,
    state: {
      ...state,
      status: 'dispatching',
      operationId: event.operationId,
      outcomeUnknown: false,
    },
  }
}

function transitionDispatchUnknown(
  state: Exclude<CiFixTaskState, { readonly status: 'succeeded' | 'failed' }>,
  event: Extract<CiFixTaskEvent, { readonly type: 'dispatch-unknown' }>,
): CiFixTaskTransition {
  if (
    state.status !== 'dispatching' ||
    event.operationId !== state.operationId
  ) {
    return reject('dispatch operation mismatch')
  }
  return { ok: true, state: { ...state, outcomeUnknown: true } }
}

function transitionWorkflowStart(
  state: Exclude<CiFixTaskState, { readonly status: 'succeeded' | 'failed' }>,
  event: Extract<CiFixTaskEvent, { readonly type: 'workflow-start' }>,
): CiFixTaskTransition {
  if (
    state.status !== 'dispatching' ||
    event.operationId !== state.operationId
  ) {
    return reject('dispatch operation mismatch')
  }
  return {
    ok: true,
    state: {
      status: 'running',
      identity: state.identity,
      lease: state.lease,
      operationId: state.operationId,
      workflowRunId: event.workflowRunId,
      workflowAttempt: event.workflowAttempt,
    },
  }
}

function transitionWorkflowWait(
  state: Exclude<CiFixTaskState, { readonly status: 'succeeded' | 'failed' }>,
  event: Extract<CiFixTaskEvent, { readonly type: 'wait' }>,
): CiFixTaskTransition {
  if (!matchesWorkflow(state, event)) {
    return reject('workflow run or attempt mismatch')
  }
  return { ok: true, state: { ...state, status: 'waiting' } }
}

function transitionWorkflowComplete(
  state: Exclude<CiFixTaskState, { readonly status: 'succeeded' | 'failed' }>,
  event: Extract<CiFixTaskEvent, { readonly type: 'complete' }>,
): CiFixTaskTransition {
  if (!matchesWorkflow(state, event)) {
    return reject('workflow run or attempt mismatch')
  }
  return {
    ok: true,
    state: {
      ...state,
      status: event.result,
      artifactDigest: event.artifactDigest,
    },
  }
}

function matchesWorkflow(
  state: Exclude<CiFixTaskState, { readonly status: 'succeeded' | 'failed' }>,
  event: Extract<CiFixTaskEvent, { readonly type: 'wait' | 'complete' }>,
): state is Extract<
  CiFixTaskState,
  { readonly status: 'running' | 'waiting' }
> {
  return (
    (state.status === 'running' || state.status === 'waiting') &&
    event.workflowRunId === state.workflowRunId &&
    event.workflowAttempt === state.workflowAttempt
  )
}

function validIdentity(identity: CiFixTaskIdentity): boolean {
  if (typeof identity !== 'object' || identity === null) {
    return false
  }
  return (
    nonempty(identity.repository) &&
    nonempty(identity.taskId) &&
    positive(identity.generation) &&
    validSha(identity.baseSha) &&
    validSha(identity.headSha) &&
    nonempty(identity.policyRevision) &&
    positive(identity.controlEpoch)
  )
}

function validLease(lease: CiFixTaskLease): boolean {
  if (typeof lease !== 'object' || lease === null) {
    return false
  }
  return (
    nonempty(lease.owner) &&
    nonempty(lease.token) &&
    validTime(lease.expiresAtMs)
  )
}

function validAdmission(admission: CiFixTaskAdmission): boolean {
  return (
    typeof admission === 'object' &&
    admission !== null &&
    nonempty(admission.policyRevision) &&
    positive(admission.controlEpoch)
  )
}

function validEvent(event: CiFixTaskEvent): boolean {
  if (typeof event !== 'object' || event === null) {
    return false
  }
  if (!validEventBase(event)) {
    return false
  }
  switch (event.type) {
    case 'dispatch':
    case 'dispatch-unknown':
      return nonempty(event.operationId)
    case 'workflow-start':
      return nonempty(event.operationId) && validWorkflowNumbers(event)
    case 'wait':
      return validWorkflowNumbers(event)
    case 'complete':
      return validCompletionEvent(event)
  }
  return false
}

function validEventBase(event: CiFixTaskEvent): boolean {
  return (
    validIdentity(event.identity) &&
    nonempty(event.leaseOwner) &&
    nonempty(event.leaseToken)
  )
}

function validWorkflowNumbers(
  event: Extract<
    CiFixTaskEvent,
    { readonly type: 'workflow-start' | 'wait' | 'complete' }
  >,
): boolean {
  return positive(event.workflowRunId) && positive(event.workflowAttempt)
}

function validCompletionEvent(
  event: Extract<CiFixTaskEvent, { readonly type: 'complete' }>,
): boolean {
  return (
    validWorkflowNumbers(event) &&
    (event.result === 'failed' || event.result === 'succeeded') &&
    validArtifactDigest(event.artifactDigest)
  )
}

function sameIdentity(
  left: CiFixTaskIdentity,
  right: CiFixTaskIdentity,
): boolean {
  return (
    left.repository === right.repository &&
    left.taskId === right.taskId &&
    left.generation === right.generation &&
    left.baseSha === right.baseSha &&
    left.headSha === right.headSha &&
    left.policyRevision === right.policyRevision &&
    left.controlEpoch === right.controlEpoch
  )
}

function sameCompletion(
  state: Extract<CiFixTaskState, { readonly status: 'failed' | 'succeeded' }>,
  event: Extract<CiFixTaskEvent, { readonly type: 'complete' }>,
): boolean {
  return (
    state.status === event.result &&
    state.workflowRunId === event.workflowRunId &&
    state.workflowAttempt === event.workflowAttempt &&
    state.artifactDigest === event.artifactDigest
  )
}

function nonempty(value: string): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

function validTime(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0
}

function positive(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}

function validSha(value: string): boolean {
  // Git SHA-1 and SHA-256 values contain exactly 40 or 64 hexadecimal characters.
  return (
    typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(value)
  )
}

function validArtifactDigest(value: string): boolean {
  // Artifact digests use an explicit SHA-256 algorithm label and 64 hex digits.
  return typeof value === 'string' && /^sha256:[0-9a-f]{64}$/u.test(value)
}

function reject(reason: string): CiFixTaskTransition {
  return { ok: false, reason }
}
