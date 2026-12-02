import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  COPILOT_CLIENT_ID,
  authorizeCopilot,
} from '../../../../../.vowen/scripts/ai/copilot/login.mts'

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    json: async () => body,
  } as unknown as Response
}

const VALID_CHALLENGE = {
  device_code: 'dev_code_123',
  user_code: 'ABCD-1234',
  verification_uri: 'https://github.com/login/device',
  interval: 5,
  expires_in: 600,
}

describe('copilot-login', () => {
  it('completes device flow through pending, slow_down, and entitlement endpoint', async () => {
    const presented: Array<{ url: string; code: string; expiresAt: number }> =
      []
    const waits: number[] = []
    const requests: string[] = []
    let time = 10_000
    let step = 0

    const mockFetch: typeof fetch = async url => {
      requests.push(String(url))
      step += 1
      if (step === 1) {
        return jsonResponse(VALID_CHALLENGE)
      }
      if (step === 2) {
        return jsonResponse({ error: 'authorization_pending' })
      }
      if (step === 3) {
        return jsonResponse({ error: 'slow_down', interval: 12 })
      }
      if (step === 4) {
        return jsonResponse({ error: 'slow_down' })
      }
      if (step === 5) {
        return jsonResponse({ access_token: 'gho_token_ok' })
      }
      return jsonResponse({
        chat_enabled: true,
        endpoints: { api: 'https://enterprise.ghe.com/' },
      })
    }

    const credential = await authorizeCopilot({
      fetch: mockFetch,
      now: () => time,
      wait: async ms => {
        waits.push(ms)
        time += ms
      },
      present: challenge => {
        presented.push(challenge)
      },
    })

    assert.equal(COPILOT_CLIENT_ID, 'Ov23li8tweQw6odWQebz')
    assert.deepEqual(presented, [
      {
        url: 'https://github.com/login/device',
        code: 'ABCD-1234',
        expiresAt: 10_000 + 600_000,
      },
    ])
    assert.deepEqual(waits, [8000, 15_000, 20_000])
    assert.deepEqual(requests, [
      'https://github.com/login/device/code',
      'https://github.com/login/oauth/access_token',
      'https://github.com/login/oauth/access_token',
      'https://github.com/login/oauth/access_token',
      'https://github.com/login/oauth/access_token',
      'https://api.github.com/copilot_internal/user',
    ])
    assert.deepEqual(credential, {
      type: 'oauth',
      methodID: 'device',
      access: 'gho_token_ok',
      refresh: 'gho_token_ok',
      expires: 0,
      metadata: { apiEndpoint: 'https://enterprise.ghe.com' },
    })
  })

  it('uses global fetch fallback and omits metadata when entitlement has no api endpoint', async t => {
    let call = 0
    t.mock.method(globalThis, 'fetch', async () => {
      call += 1
      if (call === 1) {
        return jsonResponse(VALID_CHALLENGE)
      }
      if (call === 2) {
        return jsonResponse({ access_token: 'gho_global_fetch' })
      }
      return jsonResponse({ chat_enabled: true })
    })

    const credential = await authorizeCopilot({
      present: () => {},
    })

    assert.deepEqual(credential, {
      type: 'oauth',
      methodID: 'device',
      access: 'gho_global_fetch',
      refresh: 'gho_global_fetch',
      expires: 0,
    })
  })

  it('uses default timers/promises delay and cancels cleanly on abort', async () => {
    const controller = new AbortController()
    let call = 0

    await assert.rejects(
      () =>
        authorizeCopilot({
          signal: controller.signal,
          present: () => {},
          fetch: async () => {
            call += 1
            if (call === 1) {
              return jsonResponse({ ...VALID_CHALLENGE, expires_in: 1 })
            }
            setTimeout(() => controller.abort(), 5)
            return jsonResponse({ error: 'authorization_pending' })
          },
        }),
      /Copilot login cancelled\./,
    )
  })

  it('handles pre-aborted signals and HTTP/transport request failures', async () => {
    const controller = new AbortController()
    controller.abort()

    await assert.rejects(
      () =>
        authorizeCopilot({
          signal: controller.signal,
          present: () => {},
          fetch: async () => jsonResponse(VALID_CHALLENGE),
        }),
      /Copilot login cancelled\./,
    )

    await assert.rejects(
      () =>
        authorizeCopilot({
          present: () => {},
          fetch: async () => jsonResponse({}, false),
        }),
      /GitHub authorization request failed\. Retry login\./,
    )

    await assert.rejects(
      () =>
        authorizeCopilot({
          present: () => {},
          fetch: async () =>
            ({
              ok: true,
              json: async () => {
                throw new Error('bad json')
              },
            }) as unknown as Response,
        }),
      /GitHub authorization request failed\. Retry login\./,
    )
  })

  it('validates challenge shape and verification URL', async () => {
    for (const badChallenge of [
      null,
      { ...VALID_CHALLENGE, device_code: '' },
      { ...VALID_CHALLENGE, user_code: 'bad code' },
      { ...VALID_CHALLENGE, interval: 0 },
      { ...VALID_CHALLENGE, interval: 1.5 },
      { ...VALID_CHALLENGE, expires_in: 86_401 },
    ]) {
      await assert.rejects(
        () =>
          authorizeCopilot({
            present: () => {},
            fetch: async () => jsonResponse(badChallenge),
          }),
        /GitHub returned an invalid device authorization response\./,
      )
    }

    await assert.rejects(
      () =>
        authorizeCopilot({
          present: () => {},
          fetch: async () =>
            jsonResponse({
              ...VALID_CHALLENGE,
              verification_uri: 'https://evil.example.com/device',
            }),
        }),
      /GitHub returned an unexpected verification URL\./,
    )
  })

  it('rejects on polling expiry, invalid token payload, denied/error states, and wait errors', async () => {
    // Expiry detected immediately after polling request returns.
    let time = 1000
    await assert.rejects(
      () =>
        authorizeCopilot({
          present: () => {},
          now: () => time,
          fetch: async url => {
            if (String(url).endsWith('/device/code')) {
              return jsonResponse({ ...VALID_CHALLENGE, expires_in: 1 })
            }
            time += 2000
            return jsonResponse({ error: 'authorization_pending' })
          },
        }),
      /Copilot device authorization expired\. Retry login\./,
    )

    // Expiry detected when wait advances past deadline and loop terminates.
    time = 1000
    await assert.rejects(
      () =>
        authorizeCopilot({
          present: () => {},
          now: () => time,
          wait: async () => {
            time = 5000
          },
          fetch: async url => {
            if (String(url).endsWith('/device/code')) {
              return jsonResponse({ ...VALID_CHALLENGE, expires_in: 1 })
            }
            return jsonResponse({ error: 'authorization_pending' })
          },
        }),
      /Copilot device authorization expired\. Retry login\./,
    )

    // Non-object polling payload.
    await assert.rejects(
      () =>
        authorizeCopilot({
          present: () => {},
          now: () => 0,
          fetch: async url =>
            String(url).endsWith('/device/code')
              ? jsonResponse(VALID_CHALLENGE)
              : jsonResponse(['unexpected']),
        }),
      /GitHub returned an invalid authorization response\./,
    )

    // Explicit access_denied error.
    await assert.rejects(
      () =>
        authorizeCopilot({
          present: () => {},
          now: () => 0,
          fetch: async url =>
            String(url).endsWith('/device/code')
              ? jsonResponse(VALID_CHALLENGE)
              : jsonResponse({ error: 'access_denied' }),
        }),
      /Copilot authorization was denied\./,
    )

    // Other OAuth error.
    await assert.rejects(
      () =>
        authorizeCopilot({
          present: () => {},
          now: () => 0,
          fetch: async url =>
            String(url).endsWith('/device/code')
              ? jsonResponse(VALID_CHALLENGE)
              : jsonResponse({ error: 'expired_token' }),
        }),
      /Copilot device authorization expired or failed\. Retry login\./,
    )

    // Custom wait rejection surfaces as cancellation.
    await assert.rejects(
      () =>
        authorizeCopilot({
          present: () => {},
          now: () => 0,
          wait: async () => {
            throw new Error('aborted')
          },
          fetch: async url =>
            String(url).endsWith('/device/code')
              ? jsonResponse(VALID_CHALLENGE)
              : jsonResponse({ error: 'authorization_pending' }),
        }),
      /Copilot login cancelled\./,
    )
  })

  it('handles entitlement failures, non-object responses, signup prompts, and seat denials', async () => {
    const runWithEntitlement = async (
      entitlementHandler: (controller: AbortController) => Promise<Response>,
    ) => {
      const controller = new AbortController()
      return authorizeCopilot({
        signal: controller.signal,
        present: () => {},
        now: () => 0,
        fetch: async url => {
          const target = String(url)
          if (target.endsWith('/device/code')) {
            return jsonResponse(VALID_CHALLENGE)
          }
          if (target.endsWith('/access_token')) {
            return jsonResponse({ access_token: 'gho_token' })
          }
          return entitlementHandler(controller)
        },
      })
    }

    // Non-aborted entitlement error is non-fatal (matches OpenCode).
    assert.deepEqual(
      await runWithEntitlement(async () => jsonResponse({}, false)),
      {
        type: 'oauth',
        methodID: 'device',
        access: 'gho_token',
        refresh: 'gho_token',
        expires: 0,
      },
    )

    // Aborted during entitlement check cancels login.
    await assert.rejects(
      () =>
        runWithEntitlement(async controller => {
          controller.abort()
          throw new Error('aborted')
        }),
      /Copilot login cancelled\./,
    )

    // Non-object entitlement response ignores metadata cleanly.
    assert.deepEqual(await runWithEntitlement(async () => jsonResponse(null)), {
      type: 'oauth',
      methodID: 'device',
      access: 'gho_token',
      refresh: 'gho_token',
      expires: 0,
    })

    // Denied entitlement with free signup option.
    await assert.rejects(
      () =>
        runWithEntitlement(async () =>
          jsonResponse({ chat_enabled: false, can_signup_for_limited: true }),
        ),
      /Sign up for GitHub Copilot Free, then reconnect\./,
    )

    // Denied entitlement without free signup option.
    await assert.rejects(
      () =>
        runWithEntitlement(async () =>
          jsonResponse({ chat_enabled: false, can_signup_for_limited: false }),
        ),
      /This GitHub account needs an active Copilot subscription or assigned seat\./,
    )
  })
})
