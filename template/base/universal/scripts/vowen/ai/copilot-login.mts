/**
 * @file Bounded, cancellable GitHub Copilot device authorization.
 */
import { setTimeout as delay } from 'node:timers/promises'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import {
  COPILOT_USER_AGENT,
  COPILOT_USER_API_VERSION,
  copilotApiEndpoint,
  isCopilotToken,
} from './copilot-auth.mts'
import type { CopilotCredential } from './copilot-auth.mts'

export const COPILOT_CLIENT_ID = 'Ov23li8tweQw6odWQebz'
const REQUEST_TIMEOUT_MS = 15_000
const POLLING_MARGIN_MS = 3000

export interface CopilotLoginConfig {
  readonly present: (challenge: {
    url: string
    code: string
    expiresAt: number
  }) => void | Promise<void>
  readonly signal?: AbortSignal | undefined
  readonly fetch?: typeof fetch | undefined
  readonly now?: (() => number) | undefined
  readonly wait?:
    | ((ms: number, signal?: AbortSignal | undefined) => Promise<void>)
    | undefined
}

interface DeviceChallenge {
  readonly deviceCode: string
  readonly userCode: string
  readonly url: string
  readonly interval: number
  readonly lifetime: number
}

function positiveSeconds(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= 86_400
  )
}

function parseChallenge(value: unknown): DeviceChallenge {
  if (
    !isPlainObject(value) ||
    !isCopilotToken(value['device_code']) ||
    !isCopilotToken(value['user_code']) ||
    !positiveSeconds(value['interval']) ||
    !positiveSeconds(value['expires_in'])
  ) {
    throw new Error('GitHub returned an invalid device authorization response.')
  }
  if (value['verification_uri'] !== 'https://github.com/login/device') {
    throw new Error('GitHub returned an unexpected verification URL.')
  }
  return {
    deviceCode: value['device_code'],
    userCode: value['user_code'],
    url: value['verification_uri'],
    interval: value['interval'] * 1000,
    lifetime: value['expires_in'] * 1000,
  }
}

async function requestJson(
  url: string,
  init: RequestInit,
  config: CopilotLoginConfig,
  timeout = REQUEST_TIMEOUT_MS,
): Promise<unknown> {
  const signal = AbortSignal.any([
    ...(config.signal ? [config.signal] : []),
    AbortSignal.timeout(Math.max(1, Math.min(timeout, REQUEST_TIMEOUT_MS))),
  ])
  try {
    signal.throwIfAborted()
    const response = await (config.fetch ?? fetch)(url, {
      ...init,
      signal,
      redirect: 'error',
    })
    if (!response.ok) {
      throw new Error('Unexpected HTTP response.')
    }
    return await response.json()
  } catch {
    // Do not expose server response bodies, URLs with codes, or transport errors.
    throw new Error(
      config.signal?.aborted
        ? 'Copilot login cancelled.'
        : 'GitHub authorization request failed. Retry login.',
    )
  }
}

async function checkEntitlement(
  token: string,
  config: CopilotLoginConfig,
): Promise<CopilotCredential['metadata']> {
  let value: unknown
  try {
    value = await requestJson(
      'https://api.github.com/copilot_internal/user',
      {
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          'User-Agent': COPILOT_USER_AGENT,
          'X-GitHub-Api-Version': COPILOT_USER_API_VERSION,
        },
      },
      config,
    )
  } catch {
    if (config.signal?.aborted) {
      throw new Error('Copilot login cancelled.')
    }
    // Match OpenCode: only an explicit entitlement denial blocks the grant.
    return undefined
  }
  if (!isPlainObject(value)) {
    return undefined
  }
  if (value['chat_enabled'] === false) {
    throw new Error(
      value['can_signup_for_limited'] === true
        ? 'Sign up for GitHub Copilot Free, then reconnect.'
        : 'This GitHub account needs an active Copilot subscription or assigned seat.',
    )
  }
  const endpoints = value['endpoints']
  if (!isPlainObject(endpoints) || typeof endpoints['api'] !== 'string') {
    return undefined
  }
  return { apiEndpoint: copilotApiEndpoint(endpoints['api']) }
}

/**
 * The device code stays in memory; only the completed OAuth grant is stored.
 */
export async function authorizeCopilot(
  config: CopilotLoginConfig,
): Promise<CopilotCredential> {
  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': COPILOT_USER_AGENT,
  }
  const challenge = parseChallenge(
    await requestJson(
      'https://github.com/login/device/code',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          client_id: COPILOT_CLIENT_ID,
          scope: 'read:user',
        }),
      },
      config,
    ),
  )
  const now = config.now ?? Date.now
  const expires = now() + challenge.lifetime
  let interval = challenge.interval
  const wait =
    config.wait ??
    (async (ms, signal) => {
      await delay(ms, undefined, { signal })
    })
  await config.present({
    url: challenge.url,
    code: challenge.userCode,
    expiresAt: expires,
  })
  while (now() < expires) {
    const token = await requestJson(
      'https://github.com/login/oauth/access_token',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          client_id: COPILOT_CLIENT_ID,
          device_code: challenge.deviceCode,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        }),
      },
      config,
      expires - now(),
    )
    if (now() >= expires) {
      throw new Error('Copilot device authorization expired. Retry login.')
    }
    if (!isPlainObject(token)) {
      throw new Error('GitHub returned an invalid authorization response.')
    }
    if (isCopilotToken(token['access_token'])) {
      const metadata = await checkEntitlement(token['access_token'], config)
      return {
        type: 'oauth',
        methodID: 'device',
        access: token['access_token'],
        refresh: token['access_token'],
        expires: 0,
        ...(metadata ? { metadata } : {}),
      }
    }
    if (token['error'] === 'slow_down') {
      interval = Math.max(
        interval + 5000,
        positiveSeconds(token['interval']) ? token['interval'] * 1000 : 0,
      )
    } else if (token['error'] !== 'authorization_pending') {
      throw new Error(
        token['error'] === 'access_denied'
          ? 'Copilot authorization was denied.'
          : 'Copilot device authorization expired or failed. Retry login.',
      )
    }
    try {
      await wait(
        Math.min(interval + POLLING_MARGIN_MS, Math.max(0, expires - now())),
        config.signal,
      )
    } catch {
      throw new Error('Copilot login cancelled.')
    }
  }
  throw new Error('Copilot device authorization expired. Retry login.')
}
