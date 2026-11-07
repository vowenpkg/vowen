export function browserBridgeDiagnosticStatus(observation: {
  installed: boolean
  connected: boolean
  browserCount: number
  compatible: boolean
  fingerprintFailure: string | undefined
  uiMode: 'toolbar-toggle' | 'unsupported' | 'unknown'
}) {
  if (!observation.installed) {
    return 'bundle-invalid'
  }
  if (!observation.connected || observation.browserCount === 0) {
    return 'native-host-unavailable'
  }
  if (!observation.compatible) {
    return 'protocol-incompatible'
  }
  if (observation.fingerprintFailure) {
    return 'reload-required'
  }
  if (observation.uiMode === 'unknown') {
    return 'readiness-inconclusive'
  }
  if (observation.uiMode === 'unsupported') {
    return 'toolbar-unsupported'
  }
  return 'ready'
}

export function browserBridgeRepairIsAdmissible(observation: {
  installed: boolean
  policySafe: boolean
  runtimeSafe: boolean
  maintenance: { safe: boolean }
  connectedBrowserIds: string[]
  fingerprint: string | undefined
  liveFingerprint: string | undefined
}) {
  return Boolean(
    observation.installed &&
    observation.policySafe &&
    observation.runtimeSafe &&
    observation.maintenance.safe &&
    observation.connectedBrowserIds.length === 1 &&
    observation.fingerprint &&
    observation.liveFingerprint &&
    observation.liveFingerprint !== observation.fingerprint,
  )
}

export function browserBridgeMaintenancePendingUpdateAction(observation: {
  maintenance: { safe: boolean; reason?: string | undefined }
  pendingUpdate: { phase: string } | undefined
}): string | undefined {
  if (
    observation.maintenance.safe ||
    observation.pendingUpdate?.phase !== 'queued'
  ) {
    return undefined
  }
  const reason = observation.maintenance.reason ?? 'unknown'
  const action =
    reason === 'active-session'
      ? 'Rerun pnpm run ai:drive:doctor when active browser work finishes.'
      : reason === 'unknown-mutation'
        ? 'Inspect pnpm run chrome:bridge routes and verify each unresolved mutation receipt against the operation outcome before retrying maintenance. Do not clear or rewrite receipts.'
        : 'Open the Keel extension details page in the keel Chrome profile, keep the profile running, then rerun pnpm run ai:drive:doctor.'
  return `Browser update is queued because browser maintenance is blocked (${reason}). ${action}`
}

export function browserBridgeConnectionFailure(observation: {
  error: string | undefined
  errorCode?: string | undefined
  fingerprintFailure: string | undefined
  compatibilitySafe: boolean
  uiMode: 'toolbar-toggle' | 'unsupported' | 'unknown'
}): string | undefined {
  if (observation.errorCode === 'ENOENT') {
    return 'Browser bridge is not listening. Where: native messaging socket. Saw: ENOENT; wanted a running host. Fix: run `pnpm run ai:drive:doctor` to inspect the bridge connection.'
  }
  if (observation.error) {
    return observation.error
  }
  if (observation.fingerprintFailure) {
    return observation.fingerprintFailure
  }
  if (!observation.compatibilitySafe) {
    return 'Browser bridge compatibility is unsupported. Where: installed and live contracts. Saw: unknown protocol, security version, or capabilities; wanted the current compatibility floor. Fix: run ai:drive:setup after completing active browser tasks.'
  }
  if (observation.uiMode === 'unknown') {
    return 'Browser bridge toolbar mode is inconclusive. Where: live extension readiness. Saw: routes did not report a supported uiMode value; wanted toolbar-toggle. Fix: inspect pnpm run chrome:bridge routes and check the Keel extension after browser maintenance is safe.'
  }
  if (observation.uiMode === 'unsupported') {
    return 'Browser bridge toolbar mode is unsupported. Where: live extension readiness. Saw: the toolbar toggle is missing or extra UI is configured; wanted one toggle with no popup, panel, or in-page controls. Fix: run ai:drive:setup, reload the extension, then retry.'
  }
  return undefined
}
