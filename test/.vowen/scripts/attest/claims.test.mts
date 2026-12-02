import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import test from 'node:test'

import {
  decodeJwtClaims,
  REQUIRED_CLAIMS,
  readClaims,
  type OidcClaims,
} from '../../../../.vowen/scripts/attest/claims.mts'

function makeJwt(payload: unknown): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256' })).toString(
    'base64url',
  )
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.signature`
}

function makeFullClaims(): OidcClaims {
  return {
    event_name: 'push',
    job_workflow_ref: 'octo/repo/.github/workflows/ci.yml@refs/heads/main',
    ref: 'refs/heads/main',
    repository: 'octo/repo',
    repository_id: '12345',
    repository_owner_id: '67890',
    run_attempt: '1',
    run_id: '99999',
    runner_environment: 'github-hosted',
    sha: '0123456789abcdef0123456789abcdef01234567',
    workflow_ref: 'octo/repo/.github/workflows/ci.yml@refs/heads/main',
  }
}

test('decodeJwtClaims decodes object payload', () => {
  const claims = makeFullClaims()
  assert.deepEqual(decodeJwtClaims(makeJwt(claims)), claims)
})

test('decodeJwtClaims returns undefined for malformed JWTs and non-object payloads', () => {
  assert.equal(decodeJwtClaims(''), undefined)
  assert.equal(decodeJwtClaims('a.b'), undefined)
  assert.equal(decodeJwtClaims('a.b.c.d'), undefined)
  assert.equal(decodeJwtClaims('header..sig'), undefined)

  const badJson = Buffer.from('{not-json', 'utf8').toString('base64url')
  assert.equal(decodeJwtClaims(`header.${badJson}.sig`), undefined)

  assert.equal(decodeJwtClaims(makeJwt(null)), undefined)
  assert.equal(decodeJwtClaims(makeJwt(['a', 'b'])), undefined)
  assert.equal(decodeJwtClaims(makeJwt('string-payload')), undefined)
  assert.equal(decodeJwtClaims(makeJwt(42)), undefined)
})

test('decodeJwtClaims returns undefined if base64url decoding throws', t => {
  t.mock.method(Buffer, 'from', () => {
    throw new Error('decode failure')
  })
  assert.equal(decodeJwtClaims('header.payload.sig'), undefined)
})

test('readClaims returns claims when all required fields are non-empty strings', () => {
  const claims = makeFullClaims()
  assert.deepEqual(readClaims({ ...claims }), claims)
})

test('readClaims reports all missing, empty, or non-string claims', () => {
  assert.throws(() => readClaims(undefined), {
    message: new RegExp(REQUIRED_CLAIMS.join(', ')),
  })

  const partial: Record<string, unknown> = {
    ...makeFullClaims(),
    event_name: '',
    run_id: 123,
  }
  delete partial['sha']

  assert.throws(() => readClaims(partial), {
    message: /event_name, run_id, sha/,
  })
})
