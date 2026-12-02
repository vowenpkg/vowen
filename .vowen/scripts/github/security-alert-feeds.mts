// The repo's GitHub security alert feeds, read attempt-first.
//
// Three feeds, each its own REST collection: Dependabot, secret scanning, and
// code scanning. A repo can have any of them switched off, and the API says so
// in the RESPONSE rather than anywhere cheaper:
//
//   secret scanning off -> 404 "Secret scanning is disabled on this repository."
//   code scanning off   -> 403 "Code Security must be enabled for this
//                               repository to use code scanning."
//
// ATTEMPT FIRST, then read the failure. The obvious shape is to ask whether a
// feature is enabled and then list its alerts, but that is two API calls per
// feed to learn what one already tells you, and the enablement probe costs the
// same quota as the list. So each feed is one call: an array is the answer, and
// a 403/404 carrying those messages is also the answer.
//
// Quota is the reason this matters. A weekly green run across a roster
// multiplies by the member count, and a doubled call budget buys nothing that
// the first response did not already carry.

/**
 * What one feed reported.
 *
 * `disabled` is a first-class outcome, not an error: a repo that has never
 * switched secret scanning on is correctly reporting zero findings, and a
 * caller that treats it as a failure would go red on every such member.
 * `error` is reserved for a response that is neither alerts nor a recognised
 * disablement - a network fault, a token without the scope, an outage - which
 * is the case a caller should surface rather than swallow.
 */
export type FeedState = 'disabled' | 'error' | 'ok'

export interface FeedResult {
  readonly detail?: string | undefined
  readonly feed: string
  readonly openCount: number
  readonly state: FeedState
}

/**
 * The REST collections, in report order. Dependabot leads because it is the
 * one enabled by default, so its count is the number most repos act on.
 */
export const ALERT_FEEDS: readonly string[] = [
  'dependabot/alerts',
  'secret-scanning/alerts',
  'code-scanning/alerts',
]

export const SECRET_SCANNING_GENERIC_TYPES: readonly string[] = [
  'ec_private_key',
  'generic_private_key',
  'http_basic_authentication_header',
  'http_bearer_authentication_header',
  'mongodb_connection_string',
  'mysql_connection_url',
  'openssh_private_key',
  'pgp_private_key',
  'postgres_connection_string',
  'rsa_private_key',
  'password',
]

export const SECRET_SCANNING_GENERIC_QUERY = `secret_type=${encodeURIComponent(SECRET_SCANNING_GENERIC_TYPES.join(','))}`

/**
 * The phrases GitHub uses to say a feed is switched off.
 *
 * Matched on the message rather than the status code alone: a bare 403 is also
 * what a token missing `security_events` returns, and that is an ERROR the
 * operator must fix, not a disabled feature to report as clean.
 */
const DISABLED_MESSAGE_PARTS: readonly string[] = [
  'is disabled on this repository',
  'must be enabled for this repository',
  'no analysis found',
  'not enabled for this repository',
]

/**
 * Whether an API error message says the feature is off.
 */
export function isDisabledMessage(message: string): boolean {
  const lower = message.toLowerCase()
  for (let i = 0, { length } = DISABLED_MESSAGE_PARTS; i < length; i += 1) {
    if (lower.includes(DISABLED_MESSAGE_PARTS[i]!)) {
      return true
    }
  }
  return false
}

/**
 * Turn one feed's raw response into a verdict.
 *
 * Pure, so the classification is testable without a network: the caller does
 * the single `gh api` call and hands the body here. An array is alerts, and
 * `state === 'open'` is counted because a dismissed or fixed alert is a
 * decision already taken, not outstanding work.
 */
export function classifyFeedResponse(feed: string, raw: string): FeedResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {
      detail: 'response was not JSON',
      feed,
      openCount: 0,
      state: 'error',
    }
  }
  if (Array.isArray(parsed)) {
    let open = 0
    for (let i = 0, { length } = parsed; i < length; i += 1) {
      const alert = parsed[i] as { state?: unknown | undefined } | undefined
      if (alert?.state === 'open') {
        open += 1
      }
    }
    return { feed, openCount: open, state: 'ok' }
  }
  const message =
    typeof parsed === 'object' && parsed !== null
      ? String((parsed as { message?: unknown | undefined }).message ?? '')
      : ''
  if (message && isDisabledMessage(message)) {
    return { detail: message, feed, openCount: 0, state: 'disabled' }
  }
  return {
    detail: message || 'unrecognised response',
    feed,
    openCount: 0,
    state: 'error',
  }
}

interface SecretScanningAlertMetadata {
  readonly number: number
  readonly state: 'open' | 'resolved'
}

interface ParsedSecretScanningResponse {
  readonly alerts?: readonly SecretScanningAlertMetadata[] | undefined
  readonly state: FeedState
}

/**
 * Parse only the fields needed to count alerts. The secret and all other API
 * metadata stay out of the returned value.
 */
function parseSecretScanningResponse(
  raw: string,
): ParsedSecretScanningResponse {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { state: 'error' }
  }
  if (Array.isArray(parsed)) {
    const alerts: SecretScanningAlertMetadata[] = []
    for (let i = 0, { length } = parsed; i < length; i += 1) {
      const alert = parsed[i]
      if (typeof alert !== 'object' || alert === null) {
        return { state: 'error' }
      }
      const metadata = alert as {
        number?: unknown | undefined
        state?: unknown | undefined
      }
      if (
        typeof metadata.number !== 'number' ||
        !Number.isSafeInteger(metadata.number) ||
        metadata.number < 1 ||
        (metadata.state !== 'open' && metadata.state !== 'resolved')
      ) {
        return { state: 'error' }
      }
      alerts.push({ number: metadata.number, state: metadata.state })
    }
    return { alerts, state: 'ok' }
  }
  const message =
    typeof parsed === 'object' && parsed !== null
      ? String((parsed as { message?: unknown | undefined }).message ?? '')
      : ''
  return {
    state: message && isDisabledMessage(message) ? 'disabled' : 'error',
  }
}

/**
 * Merge the default and generic secret-scanning queries by alert number.
 */
export function classifySecretScanningResponses(
  defaultRaw: string,
  genericRaw: string,
): FeedResult {
  const defaultResult = parseSecretScanningResponse(defaultRaw)
  const genericResult = parseSecretScanningResponse(genericRaw)
  if (defaultResult.state === 'error' || genericResult.state === 'error') {
    return {
      detail: 'secret scanning alert response was invalid',
      feed: 'secret-scanning/alerts',
      openCount: 0,
      state: 'error',
    }
  }
  if (
    defaultResult.state === 'disabled' &&
    genericResult.state === 'disabled'
  ) {
    return {
      detail: 'secret scanning is disabled',
      feed: 'secret-scanning/alerts',
      openCount: 0,
      state: 'disabled',
    }
  }
  if (
    defaultResult.state === 'disabled' ||
    genericResult.state === 'disabled'
  ) {
    return {
      detail: 'secret scanning queries returned inconsistent states',
      feed: 'secret-scanning/alerts',
      openCount: 0,
      state: 'error',
    }
  }

  const alertsByNumber = new Map<number, 'open' | 'resolved'>()
  for (const result of [defaultResult, genericResult]) {
    for (const alert of result.alerts ?? []) {
      const existing = alertsByNumber.get(alert.number)
      if (existing !== undefined && existing !== alert.state) {
        return {
          detail: 'secret scanning alert states conflicted across queries',
          feed: 'secret-scanning/alerts',
          openCount: 0,
          state: 'error',
        }
      }
      alertsByNumber.set(alert.number, alert.state)
    }
  }

  let openCount = 0
  for (const state of alertsByNumber.values()) {
    if (state === 'open') {
      openCount += 1
    }
  }
  return { feed: 'secret-scanning/alerts', openCount, state: 'ok' }
}

/**
 * The one-line-per-feed report.
 *
 * A disabled feed is named rather than hidden: the whole reason the operator
 * asked is that a feed reporting nothing looks identical to a feed that is
 * switched off, and only one of those is good news.
 */
export function formatFeedReport(results: readonly FeedResult[]): string[] {
  const lines: string[] = []
  for (let i = 0, { length } = results; i < length; i += 1) {
    const r = results[i]!
    if (r.state === 'ok') {
      lines.push(`${r.feed}: ${r.openCount} open`)
    } else if (r.state === 'disabled') {
      lines.push(`${r.feed}: DISABLED — reports nothing until switched on`)
    } else {
      lines.push(`${r.feed}: ERROR — ${r.detail ?? 'unknown'}`)
    }
  }
  return lines
}

/**
 * Whether the scan found something the operator must act on.
 *
 * An open alert counts, and so does an `error`: a feed that could not be read
 * is an unknown, and reporting an unknown as clean is how a real alert goes
 * unseen. A `disabled` feed does not count - it is a settings decision, and
 * failing every run over it would train the operator to ignore the report.
 */
export function hasActionableFindings(results: readonly FeedResult[]): boolean {
  return results.some(r => r.state === 'error' || r.openCount > 0)
}
