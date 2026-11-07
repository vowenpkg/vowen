export function createBrowserMaintenanceReadiness(config: {
  hasPendingHelp(): boolean
  inspectReceipts(): { available: boolean }
  reconciliationUnsafe(): boolean
  sessionsUnavailable(): boolean
}) {
  return function readBrowserMaintenanceReadiness(): {
    safe: boolean
    reason?: string | undefined
  } {
    if (config.hasPendingHelp()) {
      return { safe: false, reason: 'active-session' }
    }
    const receipts = config.inspectReceipts()
    if (!receipts.available) {
      return { safe: false, reason: 'unknown-mutation' }
    }
    if (config.sessionsUnavailable() || config.reconciliationUnsafe()) {
      return { safe: false, reason: 'unknown-session' }
    }
    return { safe: true }
  }
}
