#!/usr/bin/env node
import { lstat } from 'node:fs/promises'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'

import { errorMessage } from '../../../setup/lib/error-message.mjs'
import { repairBrowserBridgeRuntimeEndpoints } from './native/orphan.mts'
import {
  aggregateBrowserMaintenanceReadiness,
  normalizeBrowserBridgeReadiness,
  unanimousBrowserProfileValue,
} from './doctor-profile.mts'
import type { BrowserBridgeReadiness } from './doctor-profile.mts'

import { inspectBrowserBridgeLocalPolicy } from '../../../setup/browser/policy.mts'
import {
  reloadBrowserBridgeWhenIdle,
  reloadDisconnectedBrowserBridgeFromProfile,
} from '../../../setup/browser/reload.mts'
import { readBrowserBridgePendingUpdate } from '../../../setup/browser/pending.mts'
import { retryBrowserBridgePendingUpdate } from '../../../setup/browser/retry.mts'
import { repairBrowserBridgePathMigration } from '../../../setup/browser/migrate-installation.mts'
import {
  browserBridgeFailureRecovery,
  readBrowserBridgeLastFailure,
} from './diagnostics.mts'
import {
  BROWSER_BRIDGE_EXTENSION_ID,
  ONE_PASSWORD_EXTENSION_ID,
} from './policy.mts'
import { BROWSER_BRIDGE_PROTOCOL_VERSION } from './protocol.mts'
import { browserBridgeCompatibilityIsSupported } from './compatibility.mts'
import {
  browserBridgeConnectionFailure,
  browserBridgeDiagnosticStatus,
  browserBridgeMaintenancePendingUpdateAction,
  browserBridgeRepairIsAdmissible,
} from './doctor-contract.mts'
import { verifyBrowserBridgeInstallation } from './installation.mts'
import { BROWSER_BRIDGE_RUNTIME_DIR } from '../../../paths/ai/browser/bridge/runtime.mts'
import { sendBrowserBridgeRequest } from './transport.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'
import { getScriptArgs } from '../../../process/script-output.mts'
import type { ScriptMeta } from '../../../process/main/run.mts'

const BROWSER_RECONNECT_ATTEMPTS = 10
const BROWSER_RECONNECT_DELAY_MS = 250
const BROWSER_STATUS_TIMEOUT_MS = 1000
const CHROME_RESTART_FAILURE_CODE =
  'KEEL_BROWSER_LAUNCHER_CHROME_RESTART_REQUIRED'
const CHROME_RESTART_REASON =
  'Chrome updated while it was open. Restart Chrome, then run ai:drive:doctor.'
function browserBridgeFingerprintFailure(
  installation: Awaited<ReturnType<typeof verifyBrowserBridgeInstallation>>,
  connection: { fingerprint: string | undefined; safe: boolean },
): string | undefined {
  if (!connection.safe) {
    return undefined
  }
  if (!installation.fingerprint) {
    return 'Browser bridge fingerprint is missing. Where: installed bridge receipt. Saw: no fingerprint; wanted the verified extension fingerprint. Fix: rerun ai:drive:setup.'
  }
  if (!connection.fingerprint) {
    return `Browser bridge fingerprint is missing. Where: live extension status. Saw: no fingerprint; wanted ${installation.fingerprint}. Fix: reload the installed extension.`
  }
  return connection.fingerprint !== installation.fingerprint
    ? `Browser bridge fingerprint is stale. Where: live extension status. Saw: ${connection.fingerprint}; wanted ${installation.fingerprint}. Fix: run ai:drive:doctor.`
    : undefined
}

async function inspectBrowserBridgeRuntime(): Promise<string | undefined> {
  const root = BROWSER_BRIDGE_RUNTIME_DIR
  try {
    const info = await lstat(root)
    const mode = info.mode & 0o777
    if (
      info.isSymbolicLink() ||
      !info.isDirectory() ||
      info.uid !== process.getuid?.() ||
      (mode & 0o077) !== 0
    ) {
      return `unsafe runtime root ${root}`
    }
    return undefined
  } catch (error) {
    return errorMessage(error)
  }
}

async function inspectBrowserBridgePolicy() {
  try {
    return await inspectBrowserBridgeLocalPolicy()
  } catch (error) {
    return {
      __proto__: null,
      errors: [errorMessage(error)],
      inspected: [],
      valid: false,
    }
  }
}

async function inspectBrowserBridgeLastFailure() {
  try {
    return {
      __proto__: null,
      error: undefined,
      value: await readBrowserBridgeLastFailure(),
    }
  } catch (error) {
    return {
      __proto__: null,
      error: errorMessage(error),
      value: undefined,
    }
  }
}

function unavailableBrowserBridgeConnection(error: string) {
  return {
    __proto__: null,
    connectedBrowserIds: [],
    perProfileReadiness: [],
    error,
    errorCode: undefined,
    fingerprint: undefined,
    compatibilitySafe: false,
    requiredExtensions: {
      keel: 'unavailable' as const,
      onePassword: 'unavailable' as const,
      uiMode: 'unknown' as const,
      helpUi: 'unavailable' as const,
      maintenance: { safe: false },
    },
    safe: false,
  }
}

function browserBridgeErrorCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || !('code' in error)) {
    return undefined
  }
  return typeof error.code === 'string' ? error.code : undefined
}

async function inspectBrowserBridgeConnection(sourceFingerprint: string) {
  try {
    const response = await sendBrowserBridgeRequest({
      operation: 'browser.status',
      sourceFingerprint,
      timeoutMs: BROWSER_STATUS_TIMEOUT_MS,
    })
    const ids = response.result?.['browserIds']
    const fingerprintValue = response.result?.['fingerprint']
    const liveFingerprint =
      typeof fingerprintValue === 'string' &&
      /^[a-f\d]{64}$/u.test(fingerprintValue)
        ? fingerprintValue
        : undefined
    const safe =
      response.ok &&
      response.result?.['protocolVersion'] === BROWSER_BRIDGE_PROTOCOL_VERSION
    const compatibilitySafe = browserBridgeCompatibilityIsSupported(
      response.result?.['compatibility'],
    )
    const connectedBrowserIds =
      safe && Array.isArray(ids)
        ? ids.filter((id): id is string => typeof id === 'string')
        : []
    let requiredExtensions: BrowserBridgeReadiness = {
      keel: 'unavailable',
      onePassword: 'unavailable',
      uiMode: 'unknown',
      helpUi: 'unavailable',
      maintenance: { safe: false },
    }
    const perProfileReadiness = await Promise.all(
      connectedBrowserIds.map(async browserId => {
        const readiness = await sendBrowserBridgeRequest({
          operation: 'browser.readiness',
          payload: { browserId },
          sourceFingerprint,
          timeoutMs: BROWSER_STATUS_TIMEOUT_MS,
        })
        return {
          __proto__: null,
          browserId,
          readiness: normalizeBrowserBridgeReadiness(
            readiness.ok ? readiness.result?.['readiness'] : undefined,
          ),
        }
      }),
    )
    if (perProfileReadiness.length > 0) {
      requiredExtensions = {
        keel: unanimousBrowserProfileValue<string>(
          perProfileReadiness.map(item => item.readiness.vowen),
          'unavailable',
        ),
        onePassword: unanimousBrowserProfileValue<string>(
          perProfileReadiness.map(item => item.readiness.onePassword),
          'unavailable',
        ),
        uiMode: unanimousBrowserProfileValue<BrowserBridgeReadiness['uiMode']>(
          perProfileReadiness.map(item => item.readiness.uiMode),
          'unknown',
        ),
        helpUi: 'unavailable',
        maintenance: aggregateBrowserMaintenanceReadiness(
          perProfileReadiness.map(item => item.readiness),
        ),
      }
    }
    return {
      __proto__: null,
      connectedBrowserIds,
      compatibilitySafe,
      error: undefined,
      errorCode: undefined,
      fingerprint: liveFingerprint,
      requiredExtensions,
      perProfileReadiness,
      safe,
    }
  } catch (error) {
    const result = unavailableBrowserBridgeConnection(errorMessage(error))
    return {
      ...result,
      __proto__: null,
      errorCode: browserBridgeErrorCode(error),
    }
  }
}

async function inspectInstalledBrowserBridgeConnection(
  installation: Awaited<ReturnType<typeof verifyBrowserBridgeInstallation>>,
) {
  if (
    !installation.valid ||
    typeof installation.sourceFingerprint !== 'string'
  ) {
    return unavailableBrowserBridgeConnection(
      'installed browser bridge fingerprint is unavailable',
    )
  }
  return await inspectBrowserBridgeConnection(installation.sourceFingerprint)
}

export async function diagnoseBrowserBridge() {
  const pendingUpdate = await readBrowserBridgePendingUpdate().then(
    pending =>
      pending
        ? {
            phase: pending.phase,
            targetFingerprint: pending.targetFingerprint,
            nextAttemptAt: pending.nextAttemptAt,
            lastFailureCode: pending.lastFailureCode,
          }
        : undefined,
    () => ({
      __proto__: null,
      phase: 'blocked',
      lastFailureCode: 'PENDING_STATE_UNREADABLE',
    }),
  )
  const installation = await verifyBrowserBridgeInstallation()
  const results = await Promise.all([
    inspectBrowserBridgePolicy(),
    inspectBrowserBridgeRuntime(),
    inspectInstalledBrowserBridgeConnection(installation),
    inspectBrowserBridgeLastFailure(),
  ])
  const {
    0: policy,
    1: runtimeFailure,
    2: connection,
    3: lastFailure,
  } = results
  const fingerprintFailure = browserBridgeFingerprintFailure(
    installation,
    connection,
  )
  const uiMode = unanimousBrowserProfileValue<BrowserBridgeReadiness['uiMode']>(
    connection.perProfileReadiness.map(item => item.readiness.uiMode),
    'unknown',
  )
  const capabilitySafe = uiMode === 'toolbar-toggle'
  const compatibilitySafe =
    browserBridgeCompatibilityIsSupported(installation.compatibility) &&
    connection.compatibilitySafe
  const status = browserBridgeDiagnosticStatus({
    installed: installation.valid,
    connected: connection.safe,
    browserCount: connection.connectedBrowserIds.length,
    compatible: compatibilitySafe,
    fingerprintFailure,
    uiMode,
  })
  const currentInstallationVerified = Boolean(
    installation.valid &&
    installation.fingerprint &&
    installation.sourceFingerprint,
  )
  const browserRestartRequired = Boolean(
    currentInstallationVerified &&
    !connection.safe &&
    lastFailure.value?.code === CHROME_RESTART_FAILURE_CODE,
  )
  const failureRecovery =
    currentInstallationVerified && !connection.safe && lastFailure.value
      ? browserBridgeFailureRecovery(lastFailure.value.code)
      : undefined
  return {
    __proto__: null,
    browserRestartReason: browserRestartRequired
      ? CHROME_RESTART_REASON
      : undefined,
    browserRestartRequired,
    capabilitySafe,
    compatibilitySafe,
    maintenance: connection.requiredExtensions.maintenance,
    pendingUpdate,
    status,
    connectedBrowserIds: connection.connectedBrowserIds,
    perProfileReadiness: connection.perProfileReadiness,
    connectionErrorCode: connection.errorCode,
    connectionFailure: browserBridgeConnectionFailure({
      error: connection.error,
      errorCode: connection.errorCode,
      fingerprintFailure,
      compatibilitySafe,
      uiMode,
    }),
    extensionId: BROWSER_BRIDGE_EXTENSION_ID,
    helpUi: 'unavailable',
    onePasswordExtensionId: ONE_PASSWORD_EXTENSION_ID,
    uiMode,
    fingerprint: installation.fingerprint,
    ...(failureRecovery ? { failureRecovery } : {}),
    installErrors: installation.errors,
    installed: installation.valid,
    lastFailure: lastFailure.value,
    lastFailureReadError: lastFailure.error,
    liveFingerprint: connection.fingerprint,
    policyErrors: policy.errors,
    policySafe: policy.valid,
    protocolSafe:
      connection.safe &&
      fingerprintFailure === undefined &&
      compatibilitySafe &&
      capabilitySafe,
    requiredExtensions: connection.requiredExtensions,
    runtimeFailure,
    runtimeSafe: runtimeFailure === undefined,
    sourceFingerprint: installation.sourceFingerprint,
  }
}

async function reloadDisconnectedBrowserBridge(
  result: Awaited<ReturnType<typeof diagnoseBrowserBridge>>,
): Promise<
  Awaited<ReturnType<typeof reloadBrowserBridgeWhenIdle>> | undefined
> {
  if (
    result.status !== 'native-host-unavailable' ||
    !result.installed ||
    !result.policySafe ||
    !result.runtimeSafe ||
    result.connectedBrowserIds.length !== 0
  ) {
    return undefined
  }
  return await reloadDisconnectedBrowserBridgeFromProfile()
}

export async function repairBrowserBridge(): Promise<
  Awaited<ReturnType<typeof diagnoseBrowserBridge>> & {
    repair: Awaited<ReturnType<typeof reloadBrowserBridgeWhenIdle>> | undefined
  }
> {
  await retryBrowserBridgePendingUpdate({ force: true })
  let result = await diagnoseBrowserBridge()
  if (!result.sourceFingerprint) {
    return Object.assign({ __proto__: null }, result, { repair: undefined })
  }
  const repair = browserBridgeRepairIsAdmissible(result)
    ? await reloadBrowserBridgeWhenIdle()
    : await reloadDisconnectedBrowserBridge(result)
  if (repair?.reloaded || (repair?.loaded && repair.errors.length === 0)) {
    for (let attempt = 0; attempt < BROWSER_RECONNECT_ATTEMPTS; attempt += 1) {
      await delay(BROWSER_RECONNECT_DELAY_MS)
      const connection = await inspectBrowserBridgeConnection(
        result.sourceFingerprint,
      )
      if (
        connection.connectedBrowserIds.length === 1 &&
        connection.fingerprint === result.fingerprint
      ) {
        break
      }
    }
    await retryBrowserBridgePendingUpdate({ force: true })
    result = await diagnoseBrowserBridge()
  }
  return Object.assign({ __proto__: null }, result, { repair })
}

type BrowserDoctorResult =
  | Awaited<ReturnType<typeof diagnoseBrowserBridge>>
  | Awaited<ReturnType<typeof repairBrowserBridge>>

function getManualActions({
  healthy,
  checkOnly,
  repairError,
  result,
}: {
  checkOnly: boolean
  healthy: boolean
  repairError: string | undefined
  result: BrowserDoctorResult
}) {
  const manualActions: string[] = []
  const pendingMaintenanceAction =
    browserBridgeMaintenancePendingUpdateAction(result)
  if (healthy) {
    if (pendingMaintenanceAction) {
      manualActions.push(pendingMaintenanceAction)
    }
    return manualActions
  }
  if (result.connectionErrorCode === 'ENOENT') {
    manualActions.push(
      'Run pnpm run ai:drive:doctor to inspect the bridge connection.',
    )
  } else if (
    repairError === 'CHROME_AUTOMATION_UNAVAILABLE' ||
    repairError === 'CHROME_EXTENSIONS_PAGE_AMBIGUOUS' ||
    repairError === 'CHROME_NOT_RUNNING' ||
    repairError === 'EXTENSION_NOT_ENABLED' ||
    repairError === 'EXTENSIONS_PAGE_NOT_OPEN'
  ) {
    manualActions.push(
      `Keep the keel Chrome profile open at chrome://extensions/?id=${BROWSER_BRIDGE_EXTENSION_ID}; ensure the Keel extension is enabled, then rerun pnpm run ai:drive:doctor.`,
    )
  } else if (checkOnly) {
    manualActions.push(
      'Run pnpm run ai:drive:doctor to attempt safe automatic repairs.',
    )
  } else if (result.failureRecovery) {
    manualActions.push(result.failureRecovery.fix)
  } else {
    manualActions.push(
      'Follow the Fix instruction in the browser bridge diagnostic, then rerun pnpm run ai:drive:doctor.',
    )
  }
  if (pendingMaintenanceAction) {
    manualActions.push(pendingMaintenanceAction)
  }
  return manualActions
}

function getDoctorError({
  healthy,
  repairError,
  manualActions,
  result,
}: {
  healthy: boolean
  manualActions: string[]
  repairError: string | undefined
  result: BrowserDoctorResult
}) {
  if (healthy) {
    return undefined
  }
  if (repairError === 'CHROME_AUTOMATION_UNAVAILABLE') {
    return `Browser bridge repair needs a manual step. Saw: Chrome automation was unavailable; the cause is unknown. Fix: ${manualActions[0]}`
  }
  return (
    result.connectionFailure ??
    'Browser bridge doctor found an unhealthy Chrome setup. Fix: run pnpm run chrome:open-setup.'
  )
}

async function readBrowserDoctorState(args: string[]) {
  const checkOnly = args.includes('--check')
  const fix = args.includes('--fix')
  const migrationRecovery =
    !checkOnly && fix ? await repairBrowserBridgePathMigration() : undefined
  const runtimeRepair =
    !checkOnly && fix ? await repairBrowserBridgeRuntimeEndpoints() : undefined
  const repairResult = checkOnly ? undefined : await repairBrowserBridge()
  const result = repairResult ?? (await diagnoseBrowserBridge())
  return {
    __proto__: null,
    checkOnly,
    migrationRecovery,
    repairResult,
    result,
    runtimeRepair,
  }
}

function browserDoctorHealthy(
  result:
    | BrowserDoctorResult
    | Awaited<ReturnType<typeof diagnoseBrowserBridge>>,
): boolean {
  return (
    result.installed &&
    result.policySafe &&
    result.protocolSafe &&
    result.runtimeSafe &&
    result.connectedBrowserIds.length > 0 &&
    result.requiredExtensions.vowen === 'enabled' &&
    result.requiredExtensions.onePassword === 'enabled'
  )
}

function browserDoctorOutput({
  checkOnly,
  migrationRecovery,
  repairResult,
  result,
  runtimeRepair,
}: Awaited<ReturnType<typeof readBrowserDoctorState>>) {
  const healthy = browserDoctorHealthy(result)
  const repairError = repairResult?.repair?.errors[0]
  const manualActions = getManualActions({
    healthy,
    checkOnly,
    repairError,
    result,
  })
  const error = getDoctorError({
    healthy,
    repairError,
    manualActions,
    result,
  })
  return {
    __proto__: null,
    data: { ...result, ...runtimeRepair, migrationRecovery, manualActions },
    ...(error ? { error } : {}),
    manualActions,
    exitCode: healthy ? 0 : 1,
  }
}

export async function main() {
  return browserDoctorOutput(await readBrowserDoctorState(getScriptArgs()))
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks browser policy and automatically repairs safe bridge failures',
  help: 'Usage: pnpm run ai:drive:doctor [--check | --fix]\nRepairs safe failures by default. Use --check for read-only diagnosis. Use --fix to remove verified abandoned native endpoints.',
  json: 'result',
}
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
