import { inspectRequiredExtensions } from './readiness.mts'
import { dispatchNpmContextRequest } from './npm/context-ui.mts'
import { inspectNavigatorRoutes } from './navigator/diagnostics.mts'
import {
  browserMaintenanceReadiness,
  browserSessionReconciliationDiagnostics,
  completeBrowserSessionPreservation,
  reconcileRestoredSessions,
  recoverAbandonedHelp,
  response,
  startSession,
} from './state.mts'
import type { BrowserBridgeRequest } from './types.mts'
import {
  browserActivationEnabled,
  browserActivationFailure,
} from './activation.mts'

export async function handleBrowserUtilityRequest(
  request: BrowserBridgeRequest,
) {
  if (request.operation === 'browser.readiness') {
    return response(request, {
      ok: true,
      result: {
        readiness: {
          activation: {
            enabled: browserActivationEnabled(),
            ...(browserActivationFailure()
              ? { error: browserActivationFailure() }
              : {}),
          },
          ...(await inspectRequiredExtensions({
            browserId: request.payload.browserId,
          })),
          maintenance: browserMaintenanceReadiness(),
        },
        navigator: await inspectNavigatorRoutes(),
      },
    })
  }
  if (request.operation.startsWith('npm.context.')) {
    return response(request, {
      ok: true,
      result: await dispatchNpmContextRequest(request),
    })
  }
  if (request.operation === 'browser.recover') {
    const help = await recoverAbandonedHelp()
    const sessions = await reconcileRestoredSessions()
    if (help.cleanup === 'confirmed' && sessions.cleanup === 'confirmed') {
      await completeBrowserSessionPreservation().catch(() => undefined)
    }
    return response(request, {
      effect: 'committed',
      ok: true,
      result: {
        ...help,
        cleanup:
          help.cleanup === 'pending' || sessions.cleanup === 'pending'
            ? 'pending'
            : 'confirmed',
        recovered: help.recovered || sessions.pruned > 0,
        prunedSessions: sessions.pruned,
        reconciliation: browserSessionReconciliationDiagnostics(),
      },
    })
  }
  if (request.operation === 'session.start') {
    return await startSession(request)
  }
  return undefined
}
