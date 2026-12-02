import type { AdminPushRecoveryRecord } from '../../../state/db.mts'

// GitHub custom properties use NULL for values that were unset before a run.
// oxlint-disable-next-line vowen/prefer-undefined-over-null -- GitHub API uses null to clear the property.
export const UNSET_GITHUB_CUSTOM_PROPERTY = null

export const TEMPORARY_CUSTOMER_PROPERTY = 'temporarily-doesnt-touch-customers'
export const AUDIT_EXEMPTION_PROPERTY = 'disable-github-actions-security'

export function adminProtectionChanges(
  properties: Readonly<Record<string, string | null>>,
  options: {
    readonly needsReview?: boolean | undefined
    readonly needsAudit?: boolean | undefined
  } = {},
): string[] {
  const needsReview = options.needsReview ?? false
  return [
    ...(needsReview ? [TEMPORARY_CUSTOMER_PROPERTY] : []),
    ...((options.needsAudit ?? true) &&
    properties[AUDIT_EXEMPTION_PROPERTY] === 'false'
      ? [AUDIT_EXEMPTION_PROPERTY]
      : []),
  ]
}

export function sameProtectionValues(
  current: Readonly<Record<string, string | null>>,
  expected: Readonly<Record<string, string | null>>,
  names: readonly string[],
): boolean {
  for (const name of names) {
    if ((current[name] ?? UNSET_GITHUB_CUSTOM_PROPERTY) !== expected[name]) {
      return false
    }
  }
  return true
}

export function snapshotProtectionValues(
  current: Readonly<Record<string, string | null>>,
  names: readonly string[],
): Record<string, string | null> {
  const values: Record<string, string | null> = {}
  for (const name of names) {
    // GitHub PATCH requires null to clear a property that was unset.
    // oxlint-disable-next-line vowen/prefer-undefined-over-null -- GitHub API requires null to clear an unset property.
    values[name] = current[name] ?? null
  }
  return values
}

export function buildProtectionRestorationPlan(
  current: Readonly<Record<string, string | null>>,
  record: AdminPushRecoveryRecord,
): { conflicts: string[]; patch: Record<string, string | null> } {
  const conflicts: string[] = []
  const patch: Record<string, string | null> = {}
  for (const name of record.changedProperties) {
    const value = current[name] ?? UNSET_GITHUB_CUSTOM_PROPERTY
    if (value === record.originalProperties[name]) {
      continue
    }
    if (value === 'true') {
      // GitHub PATCH requires null to clear a property that was unset.
      // oxlint-disable-next-line vowen/prefer-undefined-over-null -- GitHub API requires null to clear an unset property.
      patch[name] = record.originalProperties[name] ?? null
      continue
    }
    conflicts.push(name)
  }
  return { conflicts, patch }
}

export function shouldEnableReviewExemption(repository: {
  properties: Readonly<Record<string, string | null>>
  visibility: 'internal' | 'private' | 'public'
}): boolean {
  return (
    repository.visibility === 'public' &&
    repository.properties['doesnt-touch-customers'] === 'false'
  )
}

export function isExpectedProtectionBaseline(repository: {
  properties: Readonly<Record<string, string | null>>
  visibility: 'internal' | 'private' | 'public'
}): boolean {
  return (
    (repository.properties[AUDIT_EXEMPTION_PROPERTY] === 'false' ||
      repository.properties[AUDIT_EXEMPTION_PROPERTY] === 'true') &&
    repository.properties['ce-projects'] === 'false' &&
    (repository.properties['doesnt-touch-customers'] === 'false' ||
      repository.properties['doesnt-touch-customers'] === 'true') &&
    repository.properties[TEMPORARY_CUSTOMER_PROPERTY] ===
      (repository.visibility === 'public' ? 'false' : 'true')
  )
}

export function protectionRestorationConflictMessage(
  names: readonly string[],
): string {
  return `Protection restoration found changed values for ${names.join(', ')} and left them untouched. GitHub compare and patch is not atomic. The recovery record remains pending. Fix: inspect the current and saved values, restore the intended baseline manually, then rerun recovery.`
}
