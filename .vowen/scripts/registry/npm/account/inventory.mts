/*
 * @file The npm account-settings inventory: which settings pages an audit
 *   reads, and the redaction that makes their payloads safe to keep.
 *
 *   The Browse reader returns settings state after removing credential
 *   fields. This module treats that boundary as untrusted and filters the
 *   payload again before an audit stores or reports it.
 *
 *   `redactContext` is the defense-in-depth filter. Value-shape detection
 *   derives from the vowen's one secret catalog (`token-patterns.mts`), so a
 *   vendor shape added there is caught here too.
 *
 *   Pure by design: no browser automation, no network, no filesystem. The I/O lives in
 *   `inventory/read.mts` so this module is unit-tested on its own.
 */

export { OMITTED, REDACTED, redactContext } from './inventory/redaction.mts'

/**
 * One settings page in the sweep.
 */
export interface SettingsPage {
  /**
   * Key this page's payload is filed under in the inventory.
   */
  id: string
  /**
   * Path template; `<account>` is the signed-in user or an org.
   */
  path: string
  /**
   * What this page answers that no other page in the sweep does.
   */
  reads: string
  /**
   * Whether `<account>` names the signed-in user or an organization.
   */
  scope: 'org' | 'user'
}

/**
 * The pages worth sweeping, each earning its place by answering something the
 * others do not. The account's public profile inventory is deliberately absent:
 * `access-context-schema.mts` already models it, and it paginates.
 */
export const SETTINGS_PAGES: readonly SettingsPage[] = [
  {
    id: 'profile',
    path: '/settings/<account>/profile',
    reads:
      'Two-factor mode and device inventory, org memberships and roles, whether the audit log is on.',
    scope: 'user',
  },
  {
    id: 'staged-packages',
    path: '/settings/<account>/staged-packages',
    reads:
      'The approval queue: how many versions are held, and which stage was promoted last.',
    scope: 'user',
  },
  {
    id: 'billing',
    path: '/settings/<account>/billing',
    reads: 'Plan and payment state for the publishing identity.',
    scope: 'user',
  },
  {
    id: 'org-teams',
    path: '/settings/<account>/teams',
    reads: 'An org’s team roster and the package grants each team holds.',
    scope: 'org',
  },
]

/**
 * The absolute URL for `page` against `account`. The account is
 * percent-encoded because an org or user name reaches this from a config file
 * and a stray slash would otherwise re-point the fetch at another page.
 */
export function settingsPageUrl(
  origin: string,
  page: SettingsPage,
  account: string,
): string {
  return `${origin}${page.path.replace('<account>', () => encodeURIComponent(account))}`
}

/**
 * One org membership as the profile page reports it.
 */
export interface OrgRole {
  org: string
  role: string
}

/**
 * The audit-relevant posture of a publishing account.
 */
export interface AccountPosture {
  /**
   * Undefined when the payload does not say, which is distinct from false.
   */
  auditLogEnabled: boolean | undefined
  orgRoles: OrgRole[]
  stagedPublishingEnabled: boolean | undefined
  totpEnrollmentClosed: boolean | undefined
  twoFactorMode: string | undefined
  webauthnDeviceCount: number | undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

// Every membership row npm reports as `{ role, org: { name } }`. A row missing
// either half is skipped rather than defaulted, so a shape change shows up as a
// short list instead of a roster of empty strings.
function readOrgRoles(context: Record<string, unknown>): OrgRole[] {
  const objects = asRecord(context['memberships'])?.['objects']
  if (!Array.isArray(objects)) {
    return []
  }
  const roles: OrgRole[] = []
  for (const entry of objects) {
    const row = asRecord(entry)
    const org = asRecord(row?.['org'])?.['name']
    const role = row?.['role']
    if (typeof org === 'string' && typeof role === 'string') {
      roles.push({ org, role })
    }
  }
  return roles
}

/**
 * The posture fields an audit reports, read off a profile payload. Reads a
 * REDACTED context happily: none of these fields is credential-bearing, which
 * is the point — the audit never needs the secrets it strips.
 */
export function readAccountPosture(
  context: Record<string, unknown>,
): AccountPosture {
  const devices = asRecord(context['tfaDevices'])
  const webauthn = devices?.['webauthn']
  const mode = devices?.['mode']
  return {
    auditLogEnabled: asBoolean(context['auditLogEnabled']),
    orgRoles: readOrgRoles(context),
    stagedPublishingEnabled: asBoolean(context['stagedPublishingEnabled']),
    totpEnrollmentClosed: asBoolean(context['isAddingNewTotpDeprecated']),
    twoFactorMode: typeof mode === 'string' ? mode : undefined,
    webauthnDeviceCount: Array.isArray(webauthn) ? webauthn.length : undefined,
  }
}

/**
 * Whether the account's only second factor is TOTP while npm has closed new
 * TOTP enrollment. True means losing that one device leaves no sanctioned way
 * to re-enroll the same factor — the recovery path a publishing identity most
 * needs, and a gap a WebAuthn key closes while the option is still open.
 *
 * Undefined posture fields answer false: an unknown state is not a finding.
 */
export function hasTotpOnlyRecoveryRisk(posture: AccountPosture): boolean {
  return (
    posture.totpEnrollmentClosed === true && posture.webauthnDeviceCount === 0
  )
}
