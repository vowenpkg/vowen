import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import os from 'node:os'
import { describe, it } from 'node:test'

import {
  mintFireworksKey,
  revokeFireworksKey,
} from '../../../../../.vowen/scripts/ai/fireworks/keys.mts'
import { fireworksField } from '../../../../../.vowen/scripts/ai/fireworks/rpc.mts'

function grpcOk(payload: Buffer): Response {
  const frame = Buffer.alloc(5)
  frame.writeUInt32BE(payload.length, 1)
  return new Response(Buffer.concat([frame, payload]), {
    status: 200,
    headers: { 'grpc-status': '0' },
  })
}

function makeIdToken(claims: unknown): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256' })).toString(
    'base64url',
  )
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
  return `${header}.${payload}.sig`
}

function encodeScalarField(field: number, value: number): Buffer {
  return Buffer.from([field * 8, value])
}

describe('fireworks-keys', () => {
  describe('revokeFireworksKey', () => {
    it('validates ownership metadata before calling DeleteApiKey', async () => {
      await assert.rejects(
        () =>
          revokeFireworksKey({
            userName: 'invalid-user',
            keyId: 'k1',
            apiKey: 'fw_abc',
          }),
        /Invalid Fireworks key ownership metadata/,
      )
      await assert.rejects(
        () =>
          revokeFireworksKey({
            userName: 'accounts/acct/users/alice',
            keyId: 'bad/id',
            apiKey: 'fw_abc',
          }),
        /Invalid Fireworks key ownership metadata/,
      )
      await assert.rejects(
        () =>
          revokeFireworksKey({
            userName: 'accounts/acct/users/alice',
            keyId: 'k1',
            apiKey: 'not_fw_key',
          }),
        /Invalid Fireworks key ownership metadata/,
      )
    })

    it('sends DeleteApiKey with apiKey and wraps RPC failures', async () => {
      let calledUrl = ''
      await revokeFireworksKey({
        userName: 'accounts/acct-1/users/alice@example.com',
        keyId: 'key-1',
        apiKey: 'fw_12345',
        fetchImpl: async input => {
          calledUrl = String(input)
          return grpcOk(Buffer.alloc(0))
        },
      })
      assert.match(calledUrl, /DeleteApiKey$/)

      await assert.rejects(
        () =>
          revokeFireworksKey({
            userName: 'accounts/acct-1/users/alice',
            keyId: 'key-1',
            apiKey: 'fw_12345',
            fetchImpl: async () => new Response('err', { status: 500 }),
          }),
        /Could not revoke the newly created Fireworks key/,
      )
    })
  })

  describe('mintFireworksKey', () => {
    it('mints and verifies a key for a single account and user', async t => {
      t.mock.method(os, 'hostname', () => '.local')
      const calls: string[] = []
      const idToken = makeIdToken({ email: 'alice@example.com' })

      const fetchImpl: typeof fetch = async (input, init) => {
        const url = String(input)
        calls.push(url)
        if (url.endsWith('/ListAccounts')) {
          return grpcOk(fireworksField(1, fireworksField(1, 'accounts/acct-1')))
        }
        if (url.endsWith('/ListUsers')) {
          const body = Buffer.from(init?.body as Uint8Array)
          assert.ok(body.includes(Buffer.from('email="alice@example.com"')))
          return grpcOk(
            fireworksField(1, fireworksField(1, 'accounts/acct-1/users/alice')),
          )
        }
        if (url.endsWith('/CreateApiKey')) {
          const body = Buffer.from(init?.body as Uint8Array)
          assert.ok(body.includes(Buffer.from('vowen-cli')))
          return grpcOk(
            Buffer.concat([
              fireworksField(1, 'key-1'),
              fireworksField(3, 'fw_secret_key'),
            ]),
          )
        }
        assert.equal(url, 'https://api.fireworks.ai/verifyApiKey')
        assert.equal(
          new Headers(init?.headers).get('authorization'),
          'Bearer fw_secret_key',
        )
        return new Response('ok', {
          status: 200,
          headers: { 'x-fireworks-account-id': 'acct-1' },
        })
      }

      const credential = await mintFireworksKey({
        idToken,
        chooseAccount: async () => {
          throw new Error('should not prompt for single account')
        },
        fetchImpl,
      })

      assert.deepEqual(credential, {
        apiKey: 'fw_secret_key',
        accountId: 'acct-1',
        keyId: 'key-1',
        userName: 'accounts/acct-1/users/alice',
      })
      assert.equal(calls.length, 4)
    })

    it('supports tokens without email claims or invalid JSON payloads and multi-account selection', async () => {
      const noEmailToken = makeIdToken({ sub: 'user-1' })
      const controller = new AbortController()
      let chosenAccounts: readonly string[] = []

      const fetchImpl: typeof fetch = async url => {
        const target = String(url)
        if (target.endsWith('/ListAccounts')) {
          return grpcOk(
            Buffer.concat([
              fireworksField(1, fireworksField(1, 'accounts/a1')),
              fireworksField(1, fireworksField(1, 'accounts/a2')),
              fireworksField(1, fireworksField(1, 'accounts/a1')),
            ]),
          )
        }
        if (target.endsWith('/ListUsers')) {
          return grpcOk(
            fireworksField(1, fireworksField(1, 'accounts/a2/users/bob')),
          )
        }
        if (target.endsWith('/CreateApiKey')) {
          return grpcOk(
            Buffer.concat([
              fireworksField(1, 'key-2'),
              fireworksField(3, 'fw_bob_key'),
            ]),
          )
        }
        return new Response(null, {
          status: 200,
          headers: { 'x-fireworks-account-id': 'a2' },
        })
      }

      const cred = await mintFireworksKey({
        idToken: noEmailToken,
        signal: controller.signal,
        chooseAccount: async accounts => {
          chosenAccounts = accounts
          return 'accounts/a2'
        },
        fetchImpl,
      })
      assert.deepEqual(chosenAccounts, ['accounts/a1', 'accounts/a2'])
      assert.equal(cred.accountId, 'a2')

      // Non-JSON payload segment falls back to empty email filter
      const nonJsonToken = 'hdr.!!!.sig'
      const cred2 = await mintFireworksKey({
        idToken: nonJsonToken,
        chooseAccount: async () => 'accounts/a2',
        fetchImpl,
      })
      assert.equal(cred2.userName, 'accounts/a2/users/bob')
    })

    it('aborts selectAccount when signal is aborted before or during selection', async () => {
      const preAbortedInList = new AbortController()
      await assert.rejects(
        () =>
          mintFireworksKey({
            idToken: makeIdToken({}),
            signal: preAbortedInList.signal,
            chooseAccount: async () => 'accounts/a1',
            fetchImpl: async () => {
              preAbortedInList.abort()
              return grpcOk(
                Buffer.concat([
                  fireworksField(1, fireworksField(1, 'accounts/a1')),
                  fireworksField(1, fireworksField(1, 'accounts/a2')),
                ]),
              )
            },
          }),
        /Fireworks login cancelled/,
      )

      const abortDuringChoice = new AbortController()
      await assert.rejects(
        () =>
          mintFireworksKey({
            idToken: makeIdToken({}),
            signal: abortDuringChoice.signal,
            chooseAccount: () =>
              new Promise(() => {
                queueMicrotask(() => abortDuringChoice.abort())
              }),
            fetchImpl: async () =>
              grpcOk(
                Buffer.concat([
                  fireworksField(1, fireworksField(1, 'accounts/a1')),
                  fireworksField(1, fireworksField(1, 'accounts/a2')),
                ]),
              ),
          }),
        /Fireworks login cancelled/,
      )
    })

    it('rejects invalid idTokens and email claims', async () => {
      const badTokens = ['', 'has space', 'x'.repeat(32_769)]
      for (const idToken of badTokens) {
        await assert.rejects(
          () =>
            mintFireworksKey({
              idToken,
              chooseAccount: async () => 'accounts/a1',
              fetchImpl: async () => grpcOk(Buffer.alloc(0)),
            }),
          /Invalid Fireworks identity token/,
        )
      }

      const badEmailTokens = [
        makeIdToken({ email: 123 }),
        makeIdToken({ email: `${'a'.repeat(321)}` }),
        makeIdToken({ email: 'bad"quote@example.com' }),
      ]
      for (const idToken of badEmailTokens) {
        await assert.rejects(
          () =>
            mintFireworksKey({
              idToken,
              chooseAccount: async () => 'accounts/a1',
              fetchImpl: async () => grpcOk(Buffer.alloc(0)),
            }),
          /invalid email claim/,
        )
      }
    })

    it('rejects paginated, malformed, empty, or mismatched accounts and users', async () => {
      const idToken = makeIdToken({})

      // Paginated accounts response (field 2 set)
      await assert.rejects(
        () =>
          mintFireworksKey({
            idToken,
            chooseAccount: async () => 'accounts/a1',
            fetchImpl: async () => grpcOk(fireworksField(2, 'next-page')),
          }),
        /paginated identity list/,
      )

      // Non-buffer entry in resource list
      await assert.rejects(
        () =>
          mintFireworksKey({
            idToken,
            chooseAccount: async () => 'accounts/a1',
            fetchImpl: async () => grpcOk(encodeScalarField(1, 42)),
          }),
        /Invalid Fireworks resource\./,
      )

      // Invalid resource name pattern
      await assert.rejects(
        () =>
          mintFireworksKey({
            idToken,
            chooseAccount: async () => 'accounts/a1',
            fetchImpl: async () =>
              grpcOk(fireworksField(1, fireworksField(1, 'bad-account'))),
          }),
        /Invalid Fireworks resource name/,
      )

      // No accounts
      await assert.rejects(
        () =>
          mintFireworksKey({
            idToken,
            chooseAccount: async () => 'accounts/a1',
            fetchImpl: async () => grpcOk(Buffer.alloc(0)),
          }),
        /No Fireworks account is available/,
      )

      // Selected account not in list
      await assert.rejects(
        () =>
          mintFireworksKey({
            idToken,
            chooseAccount: async () => 'accounts/other',
            fetchImpl: async () =>
              grpcOk(
                Buffer.concat([
                  fireworksField(1, fireworksField(1, 'accounts/a1')),
                  fireworksField(1, fireworksField(1, 'accounts/a2')),
                ]),
              ),
          }),
        /No valid Fireworks account was selected/,
      )

      // Non-unique or cross-account user
      await assert.rejects(
        () =>
          mintFireworksKey({
            idToken,
            chooseAccount: async () => 'accounts/a1',
            fetchImpl: async url => {
              if (String(url).endsWith('/ListAccounts')) {
                return grpcOk(
                  fireworksField(1, fireworksField(1, 'accounts/a1')),
                )
              }
              return grpcOk(
                fireworksField(
                  1,
                  fireworksField(1, 'accounts/other/users/alice'),
                ),
              )
            },
          }),
        /Cannot identify a unique Fireworks user/,
      )
    })

    it('rejects incomplete CreateApiKey response and revokes key on verification failure', async () => {
      const idToken = makeIdToken({})

      // Incomplete CreateApiKey
      await assert.rejects(
        () =>
          mintFireworksKey({
            idToken,
            chooseAccount: async () => 'accounts/a1',
            fetchImpl: async url => {
              const target = String(url)
              if (target.endsWith('/ListAccounts')) {
                return grpcOk(
                  fireworksField(1, fireworksField(1, 'accounts/a1')),
                )
              }
              if (target.endsWith('/ListUsers')) {
                return grpcOk(
                  fireworksField(1, fireworksField(1, 'accounts/a1/users/u1')),
                )
              }
              return grpcOk(fireworksField(1, 'key-only'))
            },
          }),
        /incomplete key details/,
      )

      // Verification mismatch revokes created key
      let deleted = false
      await assert.rejects(
        () =>
          mintFireworksKey({
            idToken,
            chooseAccount: async () => 'accounts/a1',
            fetchImpl: async url => {
              const target = String(url)
              if (target.endsWith('/ListAccounts')) {
                return grpcOk(
                  fireworksField(1, fireworksField(1, 'accounts/a1')),
                )
              }
              if (target.endsWith('/ListUsers')) {
                return grpcOk(
                  fireworksField(1, fireworksField(1, 'accounts/a1/users/u1')),
                )
              }
              if (target.endsWith('/CreateApiKey')) {
                return grpcOk(
                  Buffer.concat([
                    fireworksField(1, 'key-1'),
                    fireworksField(3, 'fw_bad_verify'),
                  ]),
                )
              }
              if (target === 'https://api.fireworks.ai/verifyApiKey') {
                return new Response('bad', {
                  status: 200,
                  headers: { 'x-fireworks-account-id': 'wrong-acct' },
                })
              }
              if (target.endsWith('/DeleteApiKey')) {
                deleted = true
                return grpcOk(Buffer.alloc(0))
              }
              throw new Error(`Unexpected URL: ${target}`)
            },
          }),
        /key verification failed; the newly created key was revoked/,
      )
      assert.equal(deleted, true)
    })
  })
})
