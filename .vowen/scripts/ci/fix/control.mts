export interface CiFixControlContext {
  readonly expectedEpoch: number
  readonly expectedPolicyRevision: string
  readonly nowMs: number
  readonly maxAgeMs: number
  readonly observedAtMs: number
}

export interface CiFixControlSnapshot {
  readonly mode: 'stopped' | 'running'
  readonly epoch: number
  readonly policyRevision: string
  readonly actor: string
  readonly updatedAtMs: number
}

export type CiFixControlDecision =
  | { readonly admitted: true; readonly snapshot: CiFixControlSnapshot }
  | { readonly admitted: false; readonly reason: string }

export function isCiFixControlRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isCiFixControlNonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

export function isCiFixControlSafeTimestamp(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    Number.isFinite(value) &&
    value >= 0
  )
}

export function isCiFixControlSnapshot(
  value: unknown,
): value is CiFixControlSnapshot {
  return (
    isCiFixControlRecord(value) &&
    (value['mode'] === 'running' || value['mode'] === 'stopped') &&
    typeof value['epoch'] === 'number' &&
    Number.isSafeInteger(value['epoch']) &&
    value['epoch'] > 0 &&
    isCiFixControlNonemptyString(value['policyRevision']) &&
    isCiFixControlNonemptyString(value['actor']) &&
    isCiFixControlSafeTimestamp(value['updatedAtMs'])
  )
}

export function isCiFixControlContext(
  value: unknown,
): value is CiFixControlContext {
  return (
    isCiFixControlRecord(value) &&
    typeof value['expectedEpoch'] === 'number' &&
    Number.isSafeInteger(value['expectedEpoch']) &&
    value['expectedEpoch'] > 0 &&
    isCiFixControlNonemptyString(value['expectedPolicyRevision']) &&
    isCiFixControlSafeTimestamp(value['nowMs']) &&
    isCiFixControlSafeTimestamp(value['observedAtMs']) &&
    isCiFixControlSafeTimestamp(value['maxAgeMs'])
  )
}

export function admitCiFixControl(
  input: unknown,
  context: CiFixControlContext,
): CiFixControlDecision {
  if (!isCiFixControlSnapshot(input)) {
    return { admitted: false, reason: 'malformed control snapshot' }
  }
  const { mode, epoch, policyRevision, actor, updatedAtMs } = input
  if (mode === 'stopped') {
    return { admitted: false, reason: 'control is stopped' }
  }
  if (!isCiFixControlContext(context)) {
    return { admitted: false, reason: 'invalid admission context' }
  }
  if (
    context.observedAtMs > context.nowMs ||
    context.nowMs - context.observedAtMs > context.maxAgeMs
  ) {
    return {
      admitted: false,
      reason: 'control observation is stale or in the future',
    }
  }
  if (updatedAtMs > context.nowMs) {
    return { admitted: false, reason: 'control update is in the future' }
  }
  if (updatedAtMs > context.observedAtMs) {
    return {
      admitted: false,
      reason: 'control update is newer than the observed snapshot',
    }
  }
  if (epoch !== context.expectedEpoch) {
    return { admitted: false, reason: 'control epoch mismatch' }
  }
  if (policyRevision !== context.expectedPolicyRevision) {
    return { admitted: false, reason: 'policy revision mismatch' }
  }
  return {
    admitted: true,
    snapshot: { mode, epoch, policyRevision, actor, updatedAtMs },
  }
}

export function stopCiFixControl(
  snapshot: CiFixControlSnapshot,
  actor: string,
  nowMs: number,
): CiFixControlSnapshot {
  if (
    !isCiFixControlSnapshot(snapshot) ||
    !isCiFixControlNonemptyString(actor) ||
    !isCiFixControlSafeTimestamp(nowMs) ||
    snapshot.epoch >= Number.MAX_SAFE_INTEGER ||
    nowMs < snapshot.updatedAtMs
  ) {
    throw new Error(
      'CI fix control transition failed. Where: stop. Saw: invalid prior control, actor, or time; wanted: a valid stop transition with monotonic time. Fix: provide a current snapshot and a valid actor and timestamp.',
    )
  }
  return {
    ...snapshot,
    mode: 'stopped',
    epoch: snapshot.epoch + 1,
    actor,
    updatedAtMs: nowMs,
  }
}

export function resumeCiFixControl(
  snapshot: CiFixControlSnapshot,
  actor: string,
  authorized: unknown,
  nowMs: number,
): CiFixControlSnapshot {
  if (authorized !== true) {
    throw new Error(
      'CI fix control transition failed. Where: resume authorization. Saw: authorization was not exactly true; wanted: explicit authorization. Fix: provide a true authorization assertion.',
    )
  }
  if (
    !isCiFixControlSnapshot(snapshot) ||
    !isCiFixControlNonemptyString(actor) ||
    !isCiFixControlSafeTimestamp(nowMs) ||
    snapshot.epoch >= Number.MAX_SAFE_INTEGER ||
    nowMs < snapshot.updatedAtMs
  ) {
    throw new Error(
      'CI fix control transition failed. Where: resume. Saw: invalid prior control, actor, or time; wanted: a valid authorized resume transition with monotonic time. Fix: provide a current snapshot and a valid actor and timestamp.',
    )
  }
  return {
    ...snapshot,
    mode: 'running',
    epoch: snapshot.epoch + 1,
    actor,
    updatedAtMs: nowMs,
  }
}
