import assert from 'node:assert/strict'
import test from 'node:test'

import {
  appleSigningInputArtifactName,
  appleSigningRequestArtifactName,
  createAppleSigningDraftReadApi,
  isAppleSigningRequestArtifactName,
} from '../../../../../../.vowen/scripts/registry/apple/signing/protocol.mts'

test('createAppleSigningDraftReadApi validates binding parameters', () => {
  const api = async () => Buffer.alloc(0)

  assert.throws(
    () => createAppleSigningDraftReadApi('other-org/code-sign', 10, 'tok', api),
    /Apple signing draft inspection binding is invalid\./u,
  )
  assert.throws(
    () =>
      createAppleSigningDraftReadApi('example-org/code-sign', 0, 'tok', api),
    /Apple signing draft inspection binding is invalid\./u,
  )
  assert.throws(
    () =>
      createAppleSigningDraftReadApi('example-org/code-sign', -5, 'tok', api),
    /Apple signing draft inspection binding is invalid\./u,
  )
  assert.throws(
    () =>
      createAppleSigningDraftReadApi('example-org/code-sign', 1.5, 'tok', api),
    /Apple signing draft inspection binding is invalid\./u,
  )
  assert.throws(
    () => createAppleSigningDraftReadApi('example-org/code-sign', 10, '', api),
    /Apple signing draft inspection binding is invalid\./u,
  )
})

test('createAppleSigningDraftReadApi enforces bound GET endpoint and options', async () => {
  const calls: Array<{
    endpoint: string
    options:
      | {
          method?: 'GET' | 'POST' | undefined
          input?: unknown | undefined
          token?: string | undefined
        }
      | undefined
  }> = []
  const wrapped = createAppleSigningDraftReadApi(
    'example-org/code-sign',
    42,
    'secret-token',
    async (endpoint, options) => {
      calls.push({ endpoint, options })
      return Buffer.from('ok')
    },
  )

  const resDefault = await wrapped('repos/example-org/code-sign/releases/42')
  assert.equal(resDefault.toString('utf8'), 'ok')

  const resGet = await wrapped('repos/example-org/code-sign/releases/42', {
    method: 'GET',
  })
  assert.equal(resGet.toString('utf8'), 'ok')

  assert.deepEqual(calls, [
    {
      endpoint: 'repos/example-org/code-sign/releases/42',
      options: { method: 'GET', token: 'secret-token' },
    },
    {
      endpoint: 'repos/example-org/code-sign/releases/42',
      options: { method: 'GET', token: 'secret-token' },
    },
  ])

  assert.throws(
    () => wrapped('repos/example-org/code-sign/releases/99'),
    /Apple signing draft inspection only permits its bound GET\./u,
  )
  assert.throws(
    () =>
      wrapped('repos/example-org/code-sign/releases/42', { method: 'POST' }),
    /Apple signing draft inspection only permits its bound GET\./u,
  )
  assert.throws(
    () =>
      wrapped('repos/example-org/code-sign/releases/42', {
        input: { bad: true },
      }),
    /Apple signing draft inspection only permits its bound GET\./u,
  )
  assert.throws(
    () =>
      wrapped('repos/example-org/code-sign/releases/42', {
        token: 'override',
      }),
    /Apple signing draft inspection only permits its bound GET\./u,
  )
})

test('appleSigningRequestArtifactName and appleSigningInputArtifactName validate request IDs', () => {
  assert.equal(
    appleSigningRequestArtifactName('req-1_2.3'),
    'apple-signing-request-req-1_2.3',
  )
  assert.equal(
    appleSigningInputArtifactName('A'.repeat(100)),
    `apple-signing-input-${'A'.repeat(100)}`,
  )

  for (const invalid of [
    '',
    '.lead-dot',
    '-lead-dash',
    'a/b',
    'A'.repeat(101),
  ]) {
    assert.throws(
      () => appleSigningRequestArtifactName(invalid),
      /Apple signing request ID is invalid\./u,
    )
    assert.throws(
      () => appleSigningInputArtifactName(invalid),
      /Apple signing request ID is invalid\./u,
    )
  }
})

test('isAppleSigningRequestArtifactName checks type, prefix, and request ID format', () => {
  assert.equal(
    isAppleSigningRequestArtifactName('apple-signing-request-req1'),
    true,
  )
  assert.equal(
    isAppleSigningRequestArtifactName(
      `apple-signing-request-${'z'.repeat(100)}`,
    ),
    true,
  )

  assert.equal(isAppleSigningRequestArtifactName(null), false)
  assert.equal(isAppleSigningRequestArtifactName(123), false)
  assert.equal(
    isAppleSigningRequestArtifactName('apple-signing-input-req1'),
    false,
  )
  assert.equal(
    isAppleSigningRequestArtifactName('apple-signing-request-'),
    false,
  )
  assert.equal(
    isAppleSigningRequestArtifactName('apple-signing-request-.bad'),
    false,
  )
  assert.equal(
    isAppleSigningRequestArtifactName(
      `apple-signing-request-${'z'.repeat(101)}`,
    ),
    false,
  )
})
