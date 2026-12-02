import assert from 'node:assert/strict'
import test from 'node:test'

import {
  attestationBody,
  attestationsPath,
  parseAttestationId,
  parseRepoSlug,
  writeAttestation,
} from '../../../../.vowen/scripts/attest/store.mts'

test('attestationsPath and attestationBody construct API wire shapes', () => {
  assert.equal(
    attestationsPath('octo', 'vowen'),
    '/repos/octo/vowen/attestations',
  )
  const bundle = { mediaType: 'application/vnd.dev.sigstore.bundle.v0.3+json' }
  assert.deepEqual(attestationBody(bundle), { bundle })
})

test('parseRepoSlug splits valid owner/repo and rejects malformed slugs', () => {
  assert.deepEqual(parseRepoSlug('octo/vowen'), {
    owner: 'octo',
    repo: 'vowen',
  })
  assert.equal(parseRepoSlug('octo'), undefined)
  assert.equal(parseRepoSlug('octo/vowen/extra'), undefined)
  assert.equal(parseRepoSlug('/vowen'), undefined)
  assert.equal(parseRepoSlug('octo/'), undefined)
  assert.equal(parseRepoSlug('/'), undefined)
  assert.equal(parseRepoSlug(''), undefined)
})

test('parseAttestationId extracts non-empty string or numeric id', () => {
  assert.equal(parseAttestationId({ id: 'att-1' }), 'att-1')
  assert.equal(parseAttestationId({ id: 42 }), '42')
  assert.equal(parseAttestationId({ id: 0 }), '0')
  assert.equal(parseAttestationId({ id: '' }), undefined)
  assert.equal(parseAttestationId({ id: null }), undefined)
  assert.equal(parseAttestationId({ id: true }), undefined)
  assert.equal(parseAttestationId({}), undefined)
  assert.equal(parseAttestationId(undefined), undefined)
  assert.equal(parseAttestationId(null), undefined)
})

test('writeAttestation posts bundle and returns attestation id', async () => {
  const calls: Array<{ path: string; body: { bundle: unknown } }> = []
  const bundle = { dsseEnvelope: {} }

  const id = await writeAttestation({
    bundle,
    post: async (path, body) => {
      calls.push({ path, body })
      return { id: 98_765 }
    },
    slug: 'octo/vowen',
  })

  assert.equal(id, '98765')
  assert.deepEqual(calls, [
    {
      path: '/repos/octo/vowen/attestations',
      body: { bundle },
    },
  ])
})

test('writeAttestation throws on invalid slug or missing response id', async () => {
  await assert.rejects(
    () =>
      writeAttestation({
        bundle: {},
        post: async () => ({ id: '1' }),
        slug: 'bad-slug',
      }),
    { message: /Unusable repository "bad-slug"/ },
  )

  await assert.rejects(
    () =>
      writeAttestation({
        bundle: {},
        post: async () => ({}),
        slug: 'octo/vowen',
      }),
    {
      message:
        /\/repos\/octo\/vowen\/attestations accepted the attestation but returned no id/,
    },
  )
})
