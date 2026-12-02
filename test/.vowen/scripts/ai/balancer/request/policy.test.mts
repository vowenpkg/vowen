import assert from 'node:assert/strict'
import type { ServerResponse } from 'node:http'
import test from 'node:test'

import {
  providerModelFromBody,
  refuseBlockedProviderRequest,
} from '../../../../../../.vowen/scripts/ai/balancer/request/policy.mts'
import { BLOCKED_PROVIDER_MESSAGE } from '../../../../../../.vowen/scripts/ai/balancer/provider-policy.mts'

function createMockResponse(): {
  body: string
  headers: Record<string, unknown> | undefined
  response: ServerResponse
  statusCode: number | undefined
} {
  const state = {
    body: '',
    headers: undefined as Record<string, unknown> | undefined,
    statusCode: undefined as number | undefined,
  }
  const response = {
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) {
        state.body += String(chunk)
      }
      return this
    },
    writeHead(statusCode: number, headers?: Record<string, unknown>) {
      state.statusCode = statusCode
      state.headers = headers
      return this
    },
  } as unknown as ServerResponse
  return {
    get body() {
      return state.body
    },
    get headers() {
      return state.headers
    },
    response,
    get statusCode() {
      return state.statusCode
    },
  }
}

test('refuseBlockedProviderRequest allows clean references and returns 403 for blocked providers', () => {
  const allowedRes = createMockResponse()
  assert.equal(
    refuseBlockedProviderRequest(
      allowedRes.response,
      'fireworks-ai',
      'claude-sonnet-4-5',
      undefined,
    ),
    false,
  )
  assert.equal(allowedRes.statusCode, undefined)
  assert.equal(allowedRes.body, '')

  const blockedRes = createMockResponse()
  assert.equal(
    refuseBlockedProviderRequest(
      blockedRes.response,
      'fireworks-ai',
      'moonshotai/kimi-k2',
    ),
    true,
  )
  assert.equal(blockedRes.statusCode, 403)
  assert.deepEqual(blockedRes.headers, { 'content-type': 'application/json' })
  assert.deepEqual(JSON.parse(blockedRes.body), {
    error: { message: BLOCKED_PROVIDER_MESSAGE, type: 'permission_error' },
    type: 'error',
  })
})

test('providerModelFromBody uses cached original model when buffer matches and falls back to JSON parsing', () => {
  const cachedBuf = Buffer.from('{"model":"claude-opus-4-5"}', 'utf8')
  const otherBuf = Buffer.from('{"model":"gpt-5"}', 'utf8')

  assert.equal(
    providerModelFromBody(cachedBuf, {
      body: cachedBuf,
      model: 'cached-model',
    }),
    'cached-model',
  )
  assert.equal(
    providerModelFromBody(otherBuf, {
      body: cachedBuf,
      model: 'cached-model',
    }),
    'gpt-5',
  )

  assert.equal(providerModelFromBody(Buffer.from('{"a":1}', 'utf8')), undefined)
  assert.equal(providerModelFromBody(Buffer.from('null', 'utf8')), undefined)
  assert.equal(providerModelFromBody(Buffer.from('42', 'utf8')), undefined)
  assert.equal(
    providerModelFromBody(Buffer.from('not-json', 'utf8')),
    undefined,
  )
})
