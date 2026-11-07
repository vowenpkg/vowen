export interface BrowserBridgeReadiness {
  keel: string
  onePassword: string
  uiMode: 'toolbar-toggle' | 'unsupported' | 'unknown'
  helpUi: 'unavailable'
  maintenance: {
    safe: boolean
    reason?:
      | 'active-session'
      | 'unknown-mutation'
      | 'unknown-session'
      | 'unknown'
      | undefined
  }
}

type BrowserMaintenanceReadiness = BrowserBridgeReadiness['maintenance']

function browserMaintenanceReason(value: unknown) {
  if (
    value === 'active-session' ||
    value === 'unknown-mutation' ||
    value === 'unknown-session'
  ) {
    return value
  }
  return typeof value === 'string' ? 'unknown' : undefined
}

export function normalizeBrowserBridgeReadiness(
  value: unknown,
): BrowserBridgeReadiness {
  if (typeof value !== 'object' || value === null) {
    return {
      keel: 'unavailable',
      onePassword: 'unavailable',
      uiMode: 'unknown',
      helpUi: 'unavailable',
      maintenance: { safe: false },
    }
  }
  const record = value as Record<string, unknown>
  const maintenance = record['maintenance']
  const maintenanceRecord =
    typeof maintenance === 'object' && maintenance !== null
      ? (maintenance as Record<string, unknown>)
      : undefined
  const maintenanceReason = browserMaintenanceReason(
    maintenanceRecord?.['reason'],
  )
  return {
    keel:
      typeof record['keel'] === 'string' ? record['keel'] : 'unavailable',
    onePassword:
      typeof record['onePassword'] === 'string'
        ? record['onePassword']
        : 'unavailable',
    uiMode:
      record['uiMode'] === 'toolbar-toggle' ||
      record['uiMode'] === 'unsupported'
        ? record['uiMode']
        : 'unknown',
    helpUi: 'unavailable',
    maintenance: {
      safe: maintenanceRecord?.['safe'] === true,
      ...(maintenanceReason ? { reason: maintenanceReason } : {}),
    },
  }
}

export function aggregateBrowserMaintenanceReadiness(
  profiles: BrowserBridgeReadiness[],
): BrowserMaintenanceReadiness {
  if (profiles.length === 0) {
    return { safe: false, reason: 'unknown' }
  }
  const unsafeProfiles = profiles.filter(profile => !profile.maintenance.safe)
  if (unsafeProfiles.length === 0) {
    return { safe: true }
  }
  const reasons = [
    ...new Set(
      unsafeProfiles.map(profile => profile.maintenance.reason ?? 'unknown'),
    ),
  ]
  return {
    safe: false,
    reason: reasons.length === 1 ? (reasons[0] ?? 'unknown') : 'unknown',
  }
}

export function unanimousBrowserProfileValue<Value extends string>(
  values: Value[],
  fallback: Value,
): Value {
  const firstValue = values[0]
  return firstValue && values.every(value => value === firstValue)
    ? firstValue
    : fallback
}
