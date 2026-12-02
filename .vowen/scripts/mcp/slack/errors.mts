/**
 * @file Safe Slack failures with stable codes and bounded recovery guidance.
 */

export class SlackApiError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'SlackApiError'
    this.code = code
  }
}

const CONNECTION_FIX =
  'Run pnpm run setup:credentials and replace the selected workspace-bound Slack token. A failed local-token request does not switch to hosted authentication.'

const ERROR_FIXES: Readonly<Record<string, string>> = {
  account_inactive: CONNECTION_FIX,
  channel_not_found:
    'Check the channel ID and the account access to that channel.',
  invalid_auth: CONNECTION_FIX,
  missing_scope:
    'Ask the app administrator to grant the reported User Token Scope. Hosted authentication does not change the local token scope.',
  not_authed: CONNECTION_FIX,
  not_in_channel:
    'Use a user token for an account that belongs to the channel.',
  ratelimited:
    'Wait for the rate limit to reset, then retry the read. Check whether a write succeeded before retrying it.',
  token_expired: CONNECTION_FIX,
  token_revoked: CONNECTION_FIX,
}

export function slackErrorCode(value: unknown): string {
  return typeof value === 'string' && /^[a-z_]{1,64}$/u.test(value)
    ? value
    : 'unknown_error'
}

export interface SlackApiErrorMessageOptions {
  readonly needed?: string | undefined
}

export function slackApiErrorMessage(
  code: string,
  method: string,
  options: SlackApiErrorMessageOptions = {},
): string {
  const { needed } = options
  const scopes =
    needed && /^[a-z_:, ]{1,256}$/u.test(needed) ? ` (needs ${needed})` : ''
  const fix = Object.hasOwn(ERROR_FIXES, code) ? ERROR_FIXES[code] : undefined
  return `slack ${method} failed: ${code}${scopes}${fix ? `\n  Fix: ${fix}` : ''}`
}

export function slackFailureMessage(error: unknown): string {
  if (error instanceof SlackApiError) {
    return error.message
  }
  const code =
    error !== null && typeof error === 'object' && 'code' in error
      ? error.code
      : undefined
  const condition =
    code === 'ABORT_ERR' || code === 'ETIMEDOUT'
      ? 'request timed out or was cancelled'
      : 'transport unavailable or invalid response'
  return `Slack request failed. Where: Web API. Saw: ${condition}. Fix: check connectivity and retry the read; verify writes before retrying.`
}
