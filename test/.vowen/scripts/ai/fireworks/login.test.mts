import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server } from 'node:http'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { FireworksCredential } from '../../../../../.vowen/scripts/ai/fireworks/keys.mts'

interface HttpMockState {
  lastServer?: Server | undefined
}

const MOCK_KEY = Symbol.for('vowen.fireworks-login.test.mocks')
const httpMockState: HttpMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = httpMockState

const TARGET_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/ai/fireworks/login.mts'),
).href
const MOCK_QUERY = '?fireworks-login-http-mock=1'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === 'node:http') {
      const resolved = nextResolve(specifier, context)
      return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `node:http${MOCK_QUERY}`) {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
import * as realHttp from 'node:http'
const state = globalThis[Symbol.for('vowen.fireworks-login.test.mocks')]
export * from 'node:http'
export function createServer(...args) {
  const server = realHttp.createServer(...args)
  state.lastServer = server
  return server
}
`,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  FIREWORKS_CALLBACK_URI,
  FIREWORKS_OAUTH_CLIENT,
  FIREWORKS_OAUTH_ORIGIN,
  authorizeFireworks,
  waitForFireworksCode,
} = await import('../../../../../.vowen/scripts/ai/fireworks/login.mts')

interface SimulatedResponse {
  statusCode: number
  headers: Record<string, string>
  body: string
}

function dispatchCallback(options: {
  method?: string
  url?: string
  host?: string
}): Promise<SimulatedResponse> {
  const server = httpMockState.lastServer
  assert.ok(server, 'expected server to be created')
  return new Promise(resolve => {
    const headers: Record<string, string> = {}
    let statusCode = 200
    let body = ''
    const req = {
      method: options.method ?? 'GET',
      url: options.url,
      headers: options.host ? { host: options.host } : {},
    } as unknown as IncomingMessage
    const res = {
      setHeader(name: string, value: string) {
        headers[name.toLowerCase()] = value
        return res
      },
      writeHead(code: number) {
        statusCode = code
        return res
      },
      end(chunk?: string, cb?: () => void) {
        body = chunk ?? ''
        cb?.()
        resolve({ statusCode, headers, body })
        return res
      },
    }
    server.emit('request', req, res)
  })
}

describe('fireworks-login', () => {
  describe('waitForFireworksCode', () => {
    it('rejects immediately if signal is already aborted', async () => {
      await assert.rejects(
        () =>
          waitForFireworksCode({
            authorizeUrl: 'https://example.test/auth',
            state: 'state-1',
            present: () => {
              throw new Error('should not present')
            },
            signal: AbortSignal.abort(),
          }),
        /Fireworks login cancelled or timed out/,
      )
    })

    it('rejects bad callbacks (wrong method, host, path, state) and accepts valid code', async () => {
      const controller = new AbortController()
      let boundPort = 0

      const codePromise = waitForFireworksCode({
        authorizeUrl: 'https://example.test/auth',
        state: 'expected-state',
        port: 0,
        signal: controller.signal,
        present: async (_url, port) => {
          boundPort = port
          const wrongMethod = await dispatchCallback({
            method: 'POST',
            url: '/?state=expected-state&code=abc',
            host: `localhost:${port}`,
          })
          assert.equal(wrongMethod.statusCode, 400)
          assert.equal(wrongMethod.headers['cache-control'], 'no-store')

          const wrongHost = await dispatchCallback({
            url: '/?state=expected-state&code=abc',
            host: `evil.test:${port}`,
          })
          assert.equal(wrongHost.statusCode, 400)

          const wrongPath = await dispatchCallback({
            url: '/other?state=expected-state&code=abc',
            host: `localhost:${port}`,
          })
          assert.equal(wrongPath.statusCode, 400)

          const doubleSlash = await dispatchCallback({
            url: '//evil?state=expected-state&code=abc',
            host: `localhost:${port}`,
          })
          assert.equal(doubleSlash.statusCode, 400)

          const nonRelative = await dispatchCallback({
            url: 'http://localhost/?state=expected-state&code=abc',
            host: `localhost:${port}`,
          })
          assert.equal(nonRelative.statusCode, 400)

          const wrongState = await dispatchCallback({
            url: '/?state=wrong&code=abc',
            host: `127.0.0.1:${port}`,
          })
          assert.equal(wrongState.statusCode, 400)

          const dupState = await dispatchCallback({
            url: '/?state=expected-state&state=expected-state&code=abc',
            host: `127.0.0.1:${port}`,
          })
          assert.equal(dupState.statusCode, 400)

          const ok = await dispatchCallback({
            url: '/?state=expected-state&code=auth-code-123',
            host: `127.0.0.1:${port}`,
          })
          assert.equal(ok.statusCode, 200)
          assert.match(ok.body, /Return to your terminal/)
        },
      })

      const code = await codePromise
      assert.ok(boundPort > 0)
      assert.equal(code, 'auth-code-123')
    })

    it('rejects denied or invalid authorization codes', async () => {
      await assert.rejects(
        () =>
          waitForFireworksCode({
            authorizeUrl: 'https://example.test/auth',
            state: 's1',
            port: 0,
            signal: new AbortController().signal,
            present: async (_url, port) => {
              const res = await dispatchCallback({
                url: '/?state=s1&error=access_denied',
                host: `localhost:${port}`,
              })
              assert.equal(res.statusCode, 400)
              assert.match(res.body, /not approved/)
            },
          }),
        /Fireworks browser login was denied/,
      )

      await assert.rejects(
        () =>
          waitForFireworksCode({
            authorizeUrl: 'https://example.test/auth',
            state: 's1',
            port: 0,
            signal: new AbortController().signal,
            present: async (_url, port) => {
              const res = await dispatchCallback({
                url: '/?state=s1&code=bad%20space',
                host: `localhost:${port}`,
              })
              assert.equal(res.statusCode, 400)
            },
          }),
        /Fireworks browser login was denied/,
      )
    })

    it('handles abort during wait, abort before listen completes, present error, and duplicate finish', async () => {
      // Abort while waiting after present
      const abortController = new AbortController()
      await assert.rejects(
        () =>
          waitForFireworksCode({
            authorizeUrl: 'https://example.test/auth',
            state: 's1',
            port: 0,
            signal: abortController.signal,
            present: () => {
              abortController.abort()
            },
          }),
        /Fireworks login cancelled or timed out/,
      )

      // Abort and throw inside present to hit duplicate finish guard
      const dupController = new AbortController()
      await assert.rejects(
        () =>
          waitForFireworksCode({
            authorizeUrl: 'https://example.test/auth',
            state: 's1',
            port: 0,
            signal: dupController.signal,
            present: () => {
              dupController.abort()
              throw new Error('present failed after abort')
            },
          }),
        /Fireworks login cancelled or timed out/,
      )

      // Present throws without abort
      await assert.rejects(
        () =>
          waitForFireworksCode({
            authorizeUrl: 'https://example.test/auth',
            state: 's1',
            port: 0,
            signal: new AbortController().signal,
            present: () => {
              throw new Error('no browser')
            },
          }),
        /Could not present Fireworks browser login/,
      )

      // Signal flips aborted before listen callback runs
      const raceSignal = {
        aborted: false,
        addEventListener() {
          this.aborted = true
        },
        removeEventListener() {},
      }
      await assert.rejects(
        () =>
          waitForFireworksCode({
            authorizeUrl: 'https://example.test/auth',
            state: 's1',
            port: 0,
            signal: raceSignal as unknown as AbortSignal,
            present: () => {},
          }),
        /Fireworks login cancelled or timed out/,
      )
    })

    it('reports server listen errors when port is already bound', async t => {
      const blocker = createServer()
      await new Promise<void>(resolve =>
        blocker.listen(0, '127.0.0.1', resolve),
      )
      t.after(
        () => new Promise<void>(resolve => blocker.close(() => resolve())),
      )
      const address = blocker.address()
      assert.ok(address && typeof address === 'object')

      await assert.rejects(
        () =>
          waitForFireworksCode({
            authorizeUrl: 'https://example.test/auth',
            state: 's1',
            port: address.port,
            signal: new AbortController().signal,
            present: () => {},
          }),
        /Could not listen for Fireworks login/,
      )
    })
  })

  describe('authorizeFireworks', () => {
    it('builds PKCE authorize URL, exchanges code for id_token, and mints key', async () => {
      let seenAuthorizeUrl = ''
      let seenTokenRequest:
        | { url: string; body: string; contentType: string | null }
        | undefined
      const expectedCred: FireworksCredential = {
        apiKey: 'fw_key_123',
        accountId: 'acct-1',
        keyId: 'key-1',
        userName: 'accounts/acct-1/users/alice',
      }

      const credential = await authorizeFireworks({
        present: () => {},
        chooseAccount: async () => 'accounts/acct-1',
        signal: new AbortController().signal,
        callback: async cfg => {
          seenAuthorizeUrl = cfg.authorizeUrl
          return 'code-xyz'
        },
        fetchImpl: async (input, init) => {
          seenTokenRequest = {
            url: String(input),
            body: String(init?.body),
            contentType: new Headers(init?.headers).get('content-type'),
          }
          return new Response(JSON.stringify({ id_token: 'tok.payload.sig' }), {
            status: 200,
          })
        },
        mint: async cfg => {
          assert.equal(cfg.idToken, 'tok.payload.sig')
          assert.equal(
            await cfg.chooseAccount(['accounts/acct-1']),
            'accounts/acct-1',
          )
          return expectedCred
        },
      })

      assert.deepEqual(credential, expectedCred)
      const parsedAuth = new URL(seenAuthorizeUrl)
      assert.equal(parsedAuth.origin, FIREWORKS_OAUTH_ORIGIN)
      assert.equal(parsedAuth.pathname, '/oauth2/authorize')
      assert.equal(
        parsedAuth.searchParams.get('client_id'),
        FIREWORKS_OAUTH_CLIENT,
      )
      assert.equal(
        parsedAuth.searchParams.get('redirect_uri'),
        FIREWORKS_CALLBACK_URI,
      )
      assert.equal(parsedAuth.searchParams.get('code_challenge_method'), 'S256')

      assert.ok(seenTokenRequest)
      assert.equal(
        seenTokenRequest.url,
        `${FIREWORKS_OAUTH_ORIGIN}/oauth2/token`,
      )
      assert.equal(
        seenTokenRequest.contentType,
        'application/x-www-form-urlencoded',
      )
      const form = new URLSearchParams(seenTokenRequest.body)
      assert.equal(form.get('code'), 'code-xyz')
      const expectedChallenge = crypto
        .createHash('sha256')
        .update(form.get('code_verifier')!)
        .digest('base64url')
      assert.equal(
        parsedAuth.searchParams.get('code_challenge'),
        expectedChallenge,
      )
    })

    it('rejects HTTP errors, invalid token payloads, and cancellations during token exchange', async () => {
      // Non-OK token response
      await assert.rejects(
        () =>
          authorizeFireworks({
            present: () => {},
            chooseAccount: async () => 'accounts/a1',
            callback: async () => 'code-1',
            fetchImpl: async () => new Response('denied', { status: 400 }),
          }),
        /token exchange failed/,
      )

      // Invalid id_token payload
      await assert.rejects(
        () =>
          authorizeFireworks({
            present: () => {},
            chooseAccount: async () => 'accounts/a1',
            callback: async () => 'code-1',
            fetchImpl: async () =>
              new Response(JSON.stringify({ id_token: '' }), { status: 200 }),
          }),
        /token exchange failed/,
      )

      // Cancelled during token exchange
      const controller = new AbortController()
      await assert.rejects(
        () =>
          authorizeFireworks({
            present: () => {},
            chooseAccount: async () => 'accounts/a1',
            signal: controller.signal,
            callback: async () => {
              controller.abort()
              return 'code-1'
            },
            fetchImpl: async () =>
              new Response(JSON.stringify({ id_token: 'x' }), { status: 200 }),
          }),
        /Fireworks login cancelled or timed out/,
      )
    })
  })
})
