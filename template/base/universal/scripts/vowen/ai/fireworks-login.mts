import crypto from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage } from 'node:http'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import { mintFireworksKey } from './fireworks-keys.mts'
import type { FireworksCredential } from './fireworks-keys.mts'
import { readFireworksResponse } from './fireworks-rpc.mts'
import type { BrowserTask } from './browser/bridge.mts'

// Wire contract: fw-ai/fireconnect cc1d8417911517d1507a6c5c0b857aafe51c4bb0, lib/auth/browser-auth.mjs.
export const FIREWORKS_OAUTH_CLIENT = 'sueas7prsfrdp16nantbeqcjv'
export const FIREWORKS_OAUTH_ORIGIN =
  'https://fireworks.auth.us-west-2.amazoncognito.com'
export const FIREWORKS_CALLBACK_URI = 'http://localhost:18000'

export interface FireworksCallbackConfig {
  readonly authorizeUrl: string
  readonly state: string
  readonly present: (url: string, callbackPort: number) => void | Promise<void>
  readonly signal: AbortSignal
  readonly port?: number | undefined
}

function callbackUrl(request: IncomingMessage, port: number): URL | undefined {
  const host = request.headers.host
  if (
    request.method !== 'GET' ||
    !request.url?.startsWith('/') ||
    /^\/[/\\]/u.test(request.url) ||
    (host !== `localhost:${port}` && host !== `127.0.0.1:${port}`)
  ) {
    return undefined
  }
  const url = new URL(request.url, FIREWORKS_CALLBACK_URI)
  return url.origin === FIREWORKS_CALLBACK_URI && url.pathname === '/'
    ? url
    : undefined
}

export function waitForFireworksCode(
  config: FireworksCallbackConfig,
): Promise<string> {
  const {
    authorizeUrl,
    state,
    present,
    signal,
    port = 18_000,
  } = { __proto__: null, ...config } as FireworksCallbackConfig
  if (signal.aborted) {
    return Promise.reject(new Error('Fireworks login cancelled or timed out.'))
  }
  return new Promise((resolve, reject) => {
    let finished = false
    const server = createServer((request, response) => {
      response.setHeader('Cache-Control', 'no-store')
      response.setHeader('Content-Type', 'text/plain; charset=utf-8')
      response.setHeader('Referrer-Policy', 'no-referrer')
      response.setHeader('X-Content-Type-Options', 'nosniff')
      response.setHeader('Connection', 'close')
      const address = server.address()
      const actualPort = typeof address === 'object' ? address?.port : undefined
      const params = callbackUrl(request, actualPort ?? port)?.searchParams
      if (
        !params ||
        params.getAll('state').length !== 1 ||
        params.get('state') !== state
      ) {
        response.writeHead(400).end('Invalid login callback.')
        return
      }
      const code = params.get('code')
      if (
        params.has('error') ||
        params.getAll('code').length !== 1 ||
        !code ||
        code.length > 8192 ||
        /[\s\x00-\x1f\x7f]/u.test(code)
      ) {
        response.writeHead(400).end('Fireworks login was not approved.', () => {
          finish(undefined, new Error('Fireworks browser login was denied.'))
        })
        return
      }
      response.end(
        'Fireworks sign-in received. Return to your terminal.',
        () => {
          finish(code)
        },
      )
    })
    server.requestTimeout = 10_000
    server.headersTimeout = 10_000
    server.maxHeadersCount = 32
    function finish(
      code?: string | undefined,
      error?: Error | undefined,
    ): void {
      if (finished) {
        return
      }
      finished = true
      signal.removeEventListener('abort', cancel)
      server.closeAllConnections()
      server.close(() => {
        if (error) {
          reject(error)
        } else {
          resolve(code!)
        }
      })
    }
    function cancel(): void {
      finish(undefined, new Error('Fireworks login cancelled or timed out.'))
    }
    signal.addEventListener('abort', cancel, { once: true })
    server.once('error', () => {
      finish(
        undefined,
        new Error(
          'Could not listen for Fireworks login. Check localhost port 18000.',
        ),
      )
    })
    server.listen(port, '127.0.0.1', () => {
      if (signal.aborted) {
        cancel()
        return
      }
      const address = server.address()
      const actualPort = typeof address === 'object' ? address?.port : undefined
      Promise.resolve()
        .then(() => present(authorizeUrl, actualPort!))
        .catch(() => {
          finish(
            undefined,
            new Error('Could not present Fireworks browser login.'),
          )
        })
    })
  })
}

export interface FireworksLoginConfig {
  readonly present: FireworksCallbackConfig['present']
  readonly chooseAccount: (accounts: readonly string[]) => Promise<string>
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly callback?: typeof waitForFireworksCode | undefined
  readonly mint?: typeof mintFireworksKey | undefined
}

export async function advanceFireworksAuthorization(
  task: BrowserTask,
  origin: string,
): Promise<void> {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    const result = await task.action('fireworks.oauth-authorize', {
      expectedOrigin: origin,
    })
    if (result['state'] === 'authorized') {
      return
    }
    const challenge = result['challenge']
    if (challenge === 'otp') {
      await task.action('browser.otp-submit')
      await new Promise(resolve =>
        setTimeout(resolve, Math.min(500, Math.max(0, deadline - Date.now()))),
      )
      continue
    }
    if (typeof challenge === 'string') {
      const help = await task.help(
        challenge === 'ambiguity'
          ? 'Review the Fireworks authorization page and complete only the expected consent or sign-in step.'
          : `Complete the Fireworks ${challenge} challenge in the task window.`,
        Math.max(1, deadline - Date.now()),
      )
      if (help.outcome !== 'completed') {
        throw new Error('Fireworks browser authorization was not completed.')
      }
      continue
    }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw new Error('Fireworks browser authorization timed out.')
}

export async function authorizeFireworks(
  config: FireworksLoginConfig,
): Promise<FireworksCredential> {
  const signal = AbortSignal.any([
    AbortSignal.timeout(300_000),
    ...(config.signal ? [config.signal] : []),
  ])
  const verifier = crypto.randomBytes(32).toString('base64url')
  const state = crypto.randomBytes(32).toString('base64url')
  const url = new URL('/oauth2/authorize', FIREWORKS_OAUTH_ORIGIN)
  url.search = new URLSearchParams({
    client_id: FIREWORKS_OAUTH_CLIENT,
    response_type: 'code',
    redirect_uri: FIREWORKS_CALLBACK_URI,
    state,
    code_challenge_method: 'S256',
    code_challenge: crypto
      .createHash('sha256')
      .update(verifier)
      .digest('base64url'),
  }).toString()
  const code = await (config.callback ?? waitForFireworksCode)({
    authorizeUrl: url.href,
    state,
    present: config.present,
    signal,
  })
  let idToken: string
  try {
    signal.throwIfAborted()
    const response = await (config.fetchImpl ?? fetch)(
      `${FIREWORKS_OAUTH_ORIGIN}/oauth2/token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: FIREWORKS_OAUTH_CLIENT,
          code,
          redirect_uri: FIREWORKS_CALLBACK_URI,
          code_verifier: verifier,
        }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        redirect: 'error',
      },
    )
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('Token exchange failed.')
    }
    const tokens: unknown = JSON.parse(
      (await readFireworksResponse(response)).toString('utf8'),
    )
    if (
      !isPlainObject(tokens) ||
      typeof tokens['id_token'] !== 'string' ||
      !tokens['id_token'] ||
      tokens['id_token'].length > 16_384 ||
      /[\s\x00-\x1f\x7f]/u.test(tokens['id_token'])
    ) {
      throw new Error('Invalid token response.')
    }
    idToken = tokens['id_token']
  } catch {
    throw new Error(
      signal.aborted
        ? 'Fireworks login cancelled or timed out.'
        : 'Fireworks token exchange failed. Retry browser login.',
    )
  }
  return await (config.mint ?? mintFireworksKey)({
    idToken,
    chooseAccount: config.chooseAccount,
    fetchImpl: config.fetchImpl,
    signal,
  })
}
