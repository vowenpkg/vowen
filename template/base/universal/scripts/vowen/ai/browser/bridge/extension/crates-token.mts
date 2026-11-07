import type { BrowserBridgeSession } from './types.mts'
import type {
  CratesConfigurePublisherInput,
  CratesTokenInput,
} from '../crates-token-schema.mts'
import { extensionChrome } from './chrome.mts'
import { ownedTab } from './state.mts'

interface CratesBrowserLease {
  sessionId: string
  timer: ReturnType<typeof setTimeout>
}

type CratesBrowserGlobal = typeof globalThis & {
  keelCratesTokenLeases?: Map<string, CratesBrowserLease> | undefined
}

export async function commitCratesToken(
  session: BrowserBridgeSession,
  label: string,
) {
  const tab = await ownedTab(session)
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    target: { tabId: tab.id! },
    args: [label, session.sessionId],
    func: (expectedLabel: string, sessionId: string) => {
      if (location.origin !== 'https://crates.io') {
        return { __proto__: null, state: 'failed' }
      }
      const leases = (globalThis as CratesBrowserGlobal).vowenCratesTokenLeases
      const lease = leases?.get(expectedLabel)
      if (!lease || lease.sessionId !== sessionId) {
        return { __proto__: null, state: 'failed' }
      }
      clearTimeout(lease.timer)
      leases!.delete(expectedLabel)
      return { __proto__: null, state: 'committed' }
    },
  })
  return result ?? { __proto__: null, state: 'failed' }
}

/**
 * Configure the crate's trusted publisher through crates.io's
 * session-authenticated settings API — the same `github_configs` endpoint the
 * token-authed CLI path uses, so the in-page form and this handler never write
 * two shapes of config. Runs on `/crates/<crate>/settings`; the crate is read
 * from the page itself so a stale tab cannot configure the wrong crate.
 */
export async function configureTrustedPublisher(
  session: BrowserBridgeSession,
  input: CratesConfigurePublisherInput,
) {
  const tab = await ownedTab(session)
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    target: { tabId: tab.id! },
    args: [input],
    func: async (request: CratesConfigurePublisherInput) => {
      async function cratesRequest(
        url: string,
        init?: RequestInit | undefined,
      ): Promise<Response> {
        const target = new URL(url, 'https://crates.io')
        if (
          target.origin !== 'https://crates.io' ||
          target.search !== '' ||
          target.hash !== '' ||
          target.pathname !== '/api/v1/trusted_publishing/github_configs'
        ) {
          throw new Error('INVALID_CRATES_API_URL')
        }
        // oxlint-disable-next-line keel/no-fetch-prefer-http-request -- serialized browser function uses same-origin session credentials
        return await fetch(target.href, init)
      }
      const crate =
        /^\/crates\/(?<name>[A-Za-z][A-Za-z0-9_-]{0,63})\/settings$/u.exec(
          location.pathname,
        )?.groups?.['name']
      if (location.origin !== 'https://crates.io' || crate !== request.crate) {
        return { __proto__: null, state: 'failed' }
      }
      try {
        const created = await cratesRequest(
          '/api/v1/trusted_publishing/github_configs',
          {
            method: 'POST',
            credentials: 'same-origin',
            redirect: 'error',
            signal: AbortSignal.timeout(20_000),
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              github_config: {
                crate: request.crate,
                // crates.io models "no environment gate" as an explicit JSON
                // null; omitting the key is a different request.
                // oxlint-disable-next-line keel/prefer-undefined-over-null -- crates.io's own schema types this field string|null
                environment: request.environmentName || null,
                repository_name: request.repositoryName,
                repository_owner: request.repositoryOwner,
                workflow_filename: request.workflowFilename,
              },
            }),
          },
        )
        if (!created.ok) {
          return { __proto__: null, state: 'failed' }
        }
        const data = await created.json()
        const config = data?.github_config
        return config?.id
          ? { __proto__: null, state: 'configured', id: config.id }
          : { __proto__: null, state: 'failed' }
      } catch {
        return { __proto__: null, state: 'failed' }
      }
    },
  })
  return result ?? { __proto__: null, state: 'failed' }
}

export async function bootstrapCratesToken(
  session: BrowserBridgeSession,
  input: CratesTokenInput,
) {
  const tab = await ownedTab(session)
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    target: { tabId: tab.id! },
    args: [input, session.sessionId],
    func: async (request: CratesTokenInput, sessionId: string) => {
      async function cratesRequest(
        endpoint: 'identity' | 'tokens' | 'revoke',
        init?: RequestInit | undefined,
        tokenId?: number | undefined,
      ): Promise<Response> {
        if (endpoint === 'identity') {
          // oxlint-disable-next-line keel/no-fetch-prefer-http-request -- serialized browser function uses same-origin session credentials
          return await fetch('https://crates.io/api/v1/me', init)
        }
        if (endpoint === 'tokens') {
          // oxlint-disable-next-line keel/no-fetch-prefer-http-request -- serialized browser function uses same-origin session credentials
          return await fetch('https://crates.io/api/v1/me/tokens', init)
        }
        if (!Number.isSafeInteger(tokenId) || tokenId! <= 0) {
          throw new Error('INVALID_CRATES_TOKEN_ID')
        }
        // oxlint-disable-next-line keel/no-fetch-prefer-http-request -- serialized browser function uses same-origin session credentials
        return await fetch(
          `https://crates.io/api/v1/me/tokens/${tokenId}`,
          init,
        )
      }
      async function revokeToken(id: number): Promise<boolean> {
        try {
          const response = await cratesRequest(
            'revoke',
            {
              method: 'DELETE',
              credentials: 'same-origin',
              redirect: 'error',
              signal: AbortSignal.timeout(20_000),
            },
            id,
          )
          return response.ok
        } catch {
          return false
        }
      }
      if (
        location.origin !== 'https://crates.io' ||
        location.pathname !== '/settings/tokens/new' ||
        !request.transport
      ) {
        return { __proto__: null, state: 'failed' }
      }
      const { transport, crates } = request
      if (Date.now() >= transport.deadline) {
        return { __proto__: null, state: 'failed' }
      }
      const leases = ((
        globalThis as CratesBrowserGlobal
      ).vowenCratesTokenLeases ??= new Map())
      if (leases.has(transport.label)) {
        return { __proto__: null, state: 'failed' }
      }
      let tokenId: number | undefined
      async function issueToken() {
        const keyBytes = Uint8Array.from(atob(transport.publicKey), character =>
          character.charCodeAt(0),
        )
        const key = await crypto.subtle.importKey(
          'spki',
          keyBytes,
          { name: 'RSA-OAEP', hash: 'SHA-256' },
          false,
          ['encrypt'],
        )
        const identityResponse = await cratesRequest('identity', {
          credentials: 'same-origin',
          redirect: 'error',
          signal: AbortSignal.timeout(20_000),
        })
        if (!identityResponse.ok) {
          return { __proto__: null, state: 'authentication-required' }
        }
        const identity = await identityResponse.json()
        const account = identity?.user?.login
        if (
          typeof account !== 'string' ||
          !/^[a-z0-9-]{1,100}$/iu.test(account)
        ) {
          return { __proto__: null, state: 'failed' }
        }
        if (Date.now() >= transport.deadline) {
          return { __proto__: null, state: 'failed' }
        }
        const created = await cratesRequest('tokens', {
          method: 'PUT',
          credentials: 'same-origin',
          redirect: 'error',
          signal: AbortSignal.timeout(20_000),
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            api_token: {
              name: `keel-trusted-publishing-${transport.label.slice(0, 12)}`,
              endpoint_scopes: ['trusted-publishing'],
              crate_scopes: crates,
              expired_at: transport.expiresAt,
            },
          }),
        })
        if (!created.ok) {
          return { __proto__: null, state: 'failed' }
        }
        const data = await created.json()
        tokenId = data?.api_token?.id
        const token = data?.api_token?.token
        if (!Number.isSafeInteger(tokenId) || typeof token !== 'string') {
          throw new Error('INVALID_TOKEN')
        }
        const leaseTokenId = tokenId!
        const timer = setTimeout(() => {
          leases.delete(transport.label)
          void revokeToken(leaseTokenId)
        }, 120_000)
        leases.set(transport.label, { sessionId, timer })
        const bytes = new TextEncoder().encode(token)
        let sealed: ArrayBuffer
        try {
          sealed = await crypto.subtle.encrypt(
            {
              name: 'RSA-OAEP',
              label: new TextEncoder().encode(transport.label),
            },
            key,
            bytes,
          )
        } finally {
          bytes.fill(0)
        }
        return {
          __proto__: null,
          state: 'sealed',
          sessionId,
          label: transport.label,
          origin: location.origin,
          account,
          tokenId,
          crates,
          expiresAt: transport.expiresAt,
          sealedToken: btoa(String.fromCharCode(...new Uint8Array(sealed))),
        }
      }
      try {
        return await issueToken()
      } catch {
        const lease = leases.get(transport.label)
        if (lease) {
          clearTimeout(lease.timer)
        }
        leases.delete(transport.label)
        if (
          Number.isSafeInteger(tokenId) &&
          tokenId !== undefined &&
          !(await revokeToken(tokenId))
        ) {
          return { __proto__: null, state: 'revoke-failed' }
        }
        return { __proto__: null, state: 'failed' }
      }
    },
  })
  return result ?? { __proto__: null, state: 'failed' }
}
