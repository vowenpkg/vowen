import type {
  BrowserMaintenanceRequest,
  BrowserMaintenanceResponse,
} from '../maintenance/protocol.mts'
import { parseBrowserMaintenanceRequest } from '../maintenance/protocol.mts'
import {
  browserId,
  browserMaintenanceReadiness,
  ensureBrowserSessionsPreserved,
  ensureBrowserSessionsRestored,
  hasBrowserSessionPreservationMarker,
  prepareBrowserSessionsRestorationSelection,
  recordBrowserSessionPreservation,
} from './state.mts'
import {
  admittedBrowserWorkCount,
  browserBridgeAdmissionEpoch,
  browserBridgeAdmissionEpochIsCurrent,
  closeBrowserBridgeAdmission,
  openBrowserBridgeAdmission,
} from './lifecycle.mts'
import { extensionChrome } from './chrome.mts'
import { browserActivationStartupPreference } from './activation.mts'
import {
  mutationReceiptsContainUnknown,
  restoreMutationReceipts,
} from './mutation-receipts.mts'

const fenceKey = 'keelBrowserMaintenanceFence'
const leaseFloorMs = 5000
const leaseCeilingMs = 5 * 60_000
const workerGeneration = crypto.randomUUID()

interface MaintenanceFence {
  committed: boolean
  expiresAt: number
  leaseId: string
  ownerNonce: string
  targetFingerprint: string
  workerGeneration: string
}

interface MaintenanceRequestConfig {
  acquisitionValid: boolean
  admissionEpoch: number
}

interface MaintenanceContext {
  request: BrowserMaintenanceRequest
  fingerprint: string
  browserId: string
  admissionEpoch: number
}

function validToken(value: unknown): value is string {
  return typeof value === 'string' && /^[\w.-]{16,256}$/u.test(value)
}

function validLeaseTtl(value: unknown): value is number {
  return (
    Number.isSafeInteger(value) &&
    Number(value) >= leaseFloorMs &&
    Number(value) <= leaseCeilingMs
  )
}

export function browserMaintenanceWorkerGeneration(): string {
  return workerGeneration
}

export function browserMaintenanceFingerprint(): string {
  const fingerprint = extensionChrome.runtime.getManifest().version_name
  if (typeof fingerprint !== 'string' || !/^[a-f\d]{64}$/u.test(fingerprint)) {
    throw new Error('BROWSER_MAINTENANCE_FINGERPRINT_MISSING')
  }
  return fingerprint
}

async function readFence(): Promise<MaintenanceFence | undefined> {
  const stored = await extensionChrome.storage.local.get(fenceKey)
  const value = stored[fenceKey]
  if (value === undefined) {
    return undefined
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('BROWSER_MAINTENANCE_FENCE_CORRUPT')
  }
  const fence = value as MaintenanceFence
  if (
    !validToken(fence.ownerNonce) ||
    !validToken(fence.leaseId) ||
    !/^[a-f\d]{64}$/u.test(fence.targetFingerprint) ||
    !validToken(fence.workerGeneration) ||
    !Number.isSafeInteger(fence.expiresAt) ||
    typeof fence.committed !== 'boolean'
  ) {
    throw new Error('BROWSER_MAINTENANCE_FENCE_CORRUPT')
  }
  if (!fence.committed && fence.expiresAt <= Date.now()) {
    await extensionChrome.storage.local.remove(fenceKey)
    return undefined
  }
  return fence
}

function response(
  request: BrowserMaintenanceRequest,
  details: {
    ok: boolean
    safe: boolean
    reason?: string | undefined
    leaseId?: string | undefined
    committed?: boolean | undefined
    fingerprint: string
    browserId: string
  },
): BrowserMaintenanceResponse {
  return {
    version: 1,
    requestId: request.requestId,
    workerGeneration,
    ...details,
  }
}

function safeFingerprint(): string {
  try {
    return browserMaintenanceFingerprint()
  } catch {
    return '0'.repeat(64)
  }
}

function requestMatchesFence(
  request: BrowserMaintenanceRequest,
  fence: MaintenanceFence,
): boolean {
  return (
    request.ownerNonce === fence.ownerNonce &&
    request.leaseId === fence.leaseId &&
    request.targetFingerprint === fence.targetFingerprint &&
    request.workerGeneration === workerGeneration
  )
}

let maintenanceRequestQueue = Promise.resolve()

function enqueueMaintenanceWork<Result>(
  action: () => Promise<Result>,
): Promise<Result> {
  const result = maintenanceRequestQueue.then(action)
  maintenanceRequestQueue = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

export function handleBrowserMaintenanceRequest(
  request: BrowserMaintenanceRequest,
): Promise<BrowserMaintenanceResponse> {
  if (!parseBrowserMaintenanceRequest(request)) {
    throw new Error('BROWSER_MAINTENANCE_INVALID_REQUEST')
  }
  const config: MaintenanceRequestConfig = {
    acquisitionValid:
      request.operation !== 'acquire' ||
      (validToken(request.ownerNonce) &&
        /^[a-f\d]{64}$/u.test(String(request.targetFingerprint)) &&
        validLeaseTtl(request.ttlMs)),
    admissionEpoch: 0,
  }
  config.admissionEpoch =
    request.operation === 'acquire' && config.acquisitionValid
      ? closeBrowserBridgeAdmission()
      : browserBridgeAdmissionEpoch()
  return enqueueMaintenanceWork(() =>
    handleBrowserMaintenanceRequestCore(request, config),
  )
}

async function handleBrowserMaintenanceRequestCore(
  request: BrowserMaintenanceRequest,
  config: MaintenanceRequestConfig,
): Promise<BrowserMaintenanceResponse> {
  const fingerprint = safeFingerprint()
  if (fingerprint === '0'.repeat(64)) {
    if (request.operation === 'acquire') {
      await openIfNoFence(config.admissionEpoch)
    }
    return response(request, {
      ok: false,
      safe: false,
      reason: 'BROWSER_MAINTENANCE_FINGERPRINT_MISSING',
      fingerprint,
      browserId: 'unavailable',
    })
  }
  let id: string
  try {
    id = await browserId()
  } catch (error) {
    if (request.operation === 'acquire') {
      await openIfNoFence(config.admissionEpoch)
    }
    return response(request, {
      ok: false,
      safe: false,
      reason: String(error),
      fingerprint,
      browserId: 'unavailable',
    })
  }
  let fence: MaintenanceFence | undefined
  try {
    fence = await readFence()
  } catch (error) {
    return response(request, {
      ok: false,
      safe: false,
      reason: String(error),
      fingerprint,
      browserId: id,
    })
  }
  const context = {
    request,
    fingerprint,
    browserId: id,
    admissionEpoch: config.admissionEpoch,
  }
  if (!fence && (request.operation !== 'acquire' || !config.acquisitionValid)) {
    openBrowserBridgeAdmission({ epoch: config.admissionEpoch })
  }
  if (request.operation === 'inspect') {
    return handleInspect(context, fence)
  }
  if (request.operation === 'acquire') {
    return handleAcquire(context, {
      acquisitionValid: config.acquisitionValid,
      fence,
    })
  }
  if (!fence) {
    return failedResponse(context, 'lease-mismatch')
  }
  if (request.operation === 'recover') {
    return handleRecover(context, fence)
  }
  if (!requestMatchesFence(request, fence)) {
    return failedResponse(context, 'lease-mismatch')
  }
  return handleLeaseOperation(context, fence)
}

function failedResponse(
  context: MaintenanceContext,
  reason: string,
  fence?: MaintenanceFence | undefined,
): BrowserMaintenanceResponse {
  return response(context.request, {
    ok: false,
    safe: false,
    reason,
    fingerprint: context.fingerprint,
    browserId: context.browserId,
    ...(fence ? { leaseId: fence.leaseId } : {}),
  })
}

async function handleInspect(
  context: MaintenanceContext,
  fence: MaintenanceFence | undefined,
): Promise<BrowserMaintenanceResponse> {
  await ensureBrowserSessionsPreserved().catch(() => undefined)
  const readiness = browserMaintenanceReadiness()
  return response(context.request, {
    ok: true,
    safe: readiness.safe && !fence && admittedBrowserWorkCount() === 0,
    reason: fence
      ? 'maintenance-fenced'
      : (readiness.reason ??
        (admittedBrowserWorkCount() ? 'work-running' : undefined)),
    fingerprint: context.fingerprint,
    browserId: context.browserId,
    ...(fence ? { leaseId: fence.leaseId, committed: fence.committed } : {}),
  })
}

async function handleAcquire(
  context: MaintenanceContext,
  config: {
    acquisitionValid: boolean
    fence: MaintenanceFence | undefined
  },
): Promise<BrowserMaintenanceResponse> {
  if (
    !config.acquisitionValid ||
    !browserBridgeAdmissionEpochIsCurrent(context.admissionEpoch) ||
    config.fence
  ) {
    return failedResponse(context, 'lease-unavailable')
  }
  if (admittedBrowserWorkCount() !== 0) {
    openBrowserBridgeAdmission({ epoch: context.admissionEpoch })
    return failedResponse(context, 'work-running')
  }
  try {
    await ensureBrowserSessionsPreserved()
    const readiness = browserMaintenanceReadiness()
    if (!readiness.safe) {
      openBrowserBridgeAdmission({ epoch: context.admissionEpoch })
      return failedResponse(context, readiness.reason ?? 'unknown-session')
    }
    const created: MaintenanceFence = {
      committed: false,
      expiresAt: Date.now() + Number(context.request.ttlMs),
      leaseId: crypto.randomUUID(),
      ownerNonce: context.request.ownerNonce!,
      targetFingerprint: context.request.targetFingerprint!,
      workerGeneration,
    }
    await extensionChrome.storage.local.set({ [fenceKey]: created })
    return response(context.request, {
      ok: true,
      safe: true,
      leaseId: created.leaseId,
      fingerprint: context.fingerprint,
      browserId: context.browserId,
    })
  } catch (error) {
    await openIfNoFence(context.admissionEpoch)
    return failedResponse(context, String(error))
  }
}

async function handleRecover(
  context: MaintenanceContext,
  fence: MaintenanceFence,
): Promise<BrowserMaintenanceResponse> {
  const request = context.request
  const matches =
    fence.committed &&
    request.ownerNonce === fence.ownerNonce &&
    request.leaseId === fence.leaseId &&
    request.targetFingerprint === fence.targetFingerprint &&
    request.workerGeneration === workerGeneration &&
    request.verifiedFingerprint === context.fingerprint
  if (!matches) {
    return response(request, {
      ok: false,
      safe: false,
      reason: 'recovery-mismatch',
      fingerprint: context.fingerprint,
      browserId: context.browserId,
      leaseId: fence.leaseId,
      committed: fence.committed,
    })
  }
  await extensionChrome.storage.local.remove(fenceKey)
  openBrowserBridgeAdmission({ epoch: context.admissionEpoch })
  return response(request, {
    ok: true,
    safe: true,
    fingerprint: context.fingerprint,
    browserId: context.browserId,
  })
}

async function handleLeaseOperation(
  context: MaintenanceContext,
  fence: MaintenanceFence,
): Promise<BrowserMaintenanceResponse> {
  switch (context.request.operation) {
    case 'renew':
      return handleRenew(context, fence)
    case 'release':
      return handleRelease(context, fence)
    case 'commit':
      return handleCommit(context, fence)
    case 'reload':
      return handleReload(context, fence)
    default:
      return failedResponse(context, 'unsupported-operation')
  }
}

async function handleRenew(
  context: MaintenanceContext,
  fence: MaintenanceFence,
): Promise<BrowserMaintenanceResponse> {
  if (fence.committed || !validLeaseTtl(context.request.ttlMs)) {
    return failedResponse(context, 'lease-not-renewable', fence)
  }
  fence.expiresAt = Date.now() + context.request.ttlMs
  await extensionChrome.storage.local.set({ [fenceKey]: fence })
  return leaseResponse(context, fence)
}

async function handleRelease(
  context: MaintenanceContext,
  fence: MaintenanceFence,
): Promise<BrowserMaintenanceResponse> {
  if (fence.committed) {
    return response(context.request, {
      ok: false,
      safe: false,
      reason: 'committed-fence',
      fingerprint: context.fingerprint,
      browserId: context.browserId,
      leaseId: fence.leaseId,
      committed: true,
    })
  }
  await extensionChrome.storage.local.remove(fenceKey)
  openBrowserBridgeAdmission({ epoch: context.admissionEpoch })
  return response(context.request, {
    ok: true,
    safe: true,
    fingerprint: context.fingerprint,
    browserId: context.browserId,
  })
}

async function handleCommit(
  context: MaintenanceContext,
  fence: MaintenanceFence,
): Promise<BrowserMaintenanceResponse> {
  if (!fence.committed) {
    await recordBrowserSessionPreservation(
      fence.targetFingerprint,
      fence.workerGeneration,
    )
    fence.committed = true
    await extensionChrome.storage.local.set({ [fenceKey]: fence })
  }
  return leaseResponse(context, fence)
}

async function handleReload(
  context: MaintenanceContext,
  fence: MaintenanceFence,
): Promise<BrowserMaintenanceResponse> {
  if (!fence.committed) {
    return response(context.request, {
      ok: false,
      safe: false,
      reason: 'commit-required',
      fingerprint: context.fingerprint,
      browserId: context.browserId,
      leaseId: fence.leaseId,
    })
  }
  extensionChrome.runtime.reload()
  return leaseResponse(context, fence)
}

function leaseResponse(
  context: MaintenanceContext,
  fence: MaintenanceFence,
): BrowserMaintenanceResponse {
  return response(context.request, {
    ok: true,
    safe: true,
    leaseId: fence.leaseId,
    ...(fence.committed ? { committed: true } : {}),
    fingerprint: context.fingerprint,
    browserId: context.browserId,
  })
}

export async function expireBrowserMaintenanceLease(): Promise<void> {
  const admissionEpoch = browserBridgeAdmissionEpoch()
  await enqueueMaintenanceWork(async () => {
    const fence = await readFence()
    if (!fence) {
      openBrowserBridgeAdmission({ epoch: admissionEpoch })
    }
  })
}

export async function initializeBrowserMaintenanceFence(): Promise<void> {
  const selection = prepareBrowserSessionsRestorationSelection()
  const admissionEpoch = closeBrowserBridgeAdmission()
  await enqueueMaintenanceWork(async () => {
    try {
      await restoreMutationReceipts()
      const fence = await readFence()
      const marker = await hasBrowserSessionPreservationMarker()
      const startupEnabled = await browserActivationStartupPreference()
      const preserve = Boolean(
        fence?.committed ||
        marker ||
        !startupEnabled ||
        mutationReceiptsContainUnknown(),
      )
      selection.resolve(preserve)
      await ensureBrowserSessionsRestored()
      if (!fence) {
        openBrowserBridgeAdmission({ epoch: admissionEpoch })
      }
    } catch (error) {
      selection.reject(error)
      throw error
    }
  })
}

async function openIfNoFence(admissionEpoch: number): Promise<void> {
  try {
    if (!(await readFence())) {
      openBrowserBridgeAdmission({ epoch: admissionEpoch })
    }
  } catch {}
}
