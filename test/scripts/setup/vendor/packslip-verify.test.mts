import assert from 'node:assert/strict'
import {
  createHash,
  createPrivateKey,
  generateKeyPairSync,
  sign,
  X509Certificate,
} from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  readStatement,
  verifyFile,
  inclusionProofHolds,
  verifyRelease,
  verifyCheckpoint,
  certificateSigner,
  verifyChain,
  verifyLogEntry,
  main,
  TRUSTED_ROOT,
  VerifyError,
} from '../../../../scripts/setup/vendor/packslip-verify.mts'

test('verification errors retain their code and message', () => {
  const error = new VerifyError('BAD_BUNDLE', 'Missing signature')
  assert.ok(error instanceof Error)
  assert.equal(error.name, 'VerifyError')
  assert.equal(error.code, 'BAD_BUNDLE')
  assert.equal(error.message, 'Missing signature')
})

const signingCertificate = Buffer.from(
  'MIIB2zCCAY2gAwIBAgIUftUWJSvO+X+P73ZI+C5UoVcmEbgwBQYDK2VwMCExHzAdBgNVBAMMFlZvd2VuIFBhY2tzbGlwIEZpeHR1cmUwHhcNMjYxMTE1MjExMTI1WhcNMjYxMTE2MjExMTI1WjAhMR8wHQYDVQQDDBZWb3dlbiBQYWNrc2xpcCBGaXh0dXJlMCowBQYDK2VwAyEAytnFXJUGLXsv5TxBNdx6G7UtPr6u7v3jAmFrG/UhZM+jgdYwgdMwCQYDVR0TBAIwADALBgNVHQ8EBAMCB4AwEwYDVR0lBAwwCgYIKwYBBQUHAwMwSAYDVR0RBEEwP4Y9aHR0cHM6Ly9naXRodWIuY29tL2V4YW1wbGUvcmVwby8uZ2l0aHViL3dvcmtmbG93cy9yZWxlYXNlLnltbDA7BgorBgEEAYO/MAEIBC0MK2h0dHBzOi8vdG9rZW4uYWN0aW9ucy5naXRodWJ1c2VyY29udGVudC5jb20wHQYKKwYBBAGDvzABDAQPDA1vd25lci9wcm9qZWN0MAUGAytlcANBAHLp51jzTjF1ly8aiAf5x2ehB2qL0FMhN49grHyekghqN4hS6obHzV0Q0eVbLt+x1FIFT8LP3SGOVGRMLkbHmQs=',
  'base64',
)

// Throwaway Ed25519 material for end-to-end verifier tests. These keys are
// test-only and have no trust outside this fixture.
const testRootCertificate = Buffer.from(
  `-----BEGIN CERTIFICATE-----
MIIBSTCB/KADAgECAhQW8QXSYEeJ7CSb9tKzeIk1Tv8NlDAFBgMrZXAwIzEhMB8G
A1UEAwwYVm93ZW4gUGFja3NsaXAgVGVzdCBSb290MB4XDTI2MTExNzAzNDQyMVoX
DTM2MTExNDAzNDQyMVowIzEhMB8GA1UEAwwYVm93ZW4gUGFja3NsaXAgVGVzdCBS
b290MCowBQYDK2VwAyEAG2Et3lO3uNyqH/AqCW66tC5sLEo0iMK4/6xmEmteiIWj
QjBAMB0GA1UdDgQWBBRha0J2yhUjBE+e8xMNKWUMQsT4HTAPBgNVHRMBAf8EBTAD
AQH/MA4GA1UdDwEB/wQEAwIBBjAFBgMrZXADQQAwegaxTB0fOWVTBFBGGRkQUtRB
HTZIZ7zTuhy/tceE6eijVImhJHZ7n8TZciqvSv05+C3WWygUeNw7DfFG+UAP
-----END CERTIFICATE-----`,
)
const testLeafKey = createPrivateKey(`-----BEGIN PRIVATE KEY-----
MC4CAQAwBQYDK2VwBCIEIN0Kd4AwNQzSrnKu87hSstju9ZM63OKLFw81nUltcrSd
-----END PRIVATE KEY-----`)
const testLeafCertificate = Buffer.from(
  `-----BEGIN CERTIFICATE-----
MIIB5TCCAZegAwIBAgIUc0QtmLgCJuOOW7PdUawSx+xon8gwBQYDK2VwMCMxITAf
BgNVBAMMGFZvd2VuIFBhY2tzbGlwIFRlc3QgUm9vdDAeFw0yNjExMTcwMzQ0MjFa
Fw0yODExMTYwMzQ0MjFaMCMxITAfBgNVBAMMGFZvd2VuIFBhY2tzbGlwIFRlc3Qg
TGVhZjAqMAUGAytlcAMhACN2gANsDw4coDYGdP3yEV6rcIA3e/nL15xjRXMKjfIa
o4HcMIHZMAwGA1UdEwEB/wQCMAAwDgYDVR0PAQH/BAQDAgeAMBMGA1UdJQQMMAoG
CCsGAQUFBwMDMEgGA1UdEQRBMD+GPWh0dHBzOi8vZ2l0aHViLmNvbS9leGFtcGxl
L3JlcG8vLmdpdGh1Yi93b3JrZmxvd3MvcmVsZWFzZS55bWwwOwYKKwYBBAGDvzAB
CAQtDCtodHRwczovL3Rva2VuLmFjdGlvbnMuZ2l0aHVidXNlcmNvbnRlbnQuY29t
MB0GCisGAQQBg78wAQwEDwwNb3duZXIvcHJvamVjdDAFBgMrZXADQQCJYAuRq9gq
VuIkIALYQpWI59jZB7vKZR6PnnihlgktWNirGkmxx6z8WU8hQhR1cibhgM7zssff
uEldD2vzFBAG
-----END CERTIFICATE-----`,
)
const testLeafDer = new X509Certificate(testLeafCertificate).raw
const testRootDer = new X509Certificate(testRootCertificate).raw

const bytes = Buffer.from('abc')
const digest = createHash('sha256').update(bytes).digest('hex')

function statement() {
  return {
    _type: 'https://in-toto.io/Statement/v1',
    predicateType: 'https://packslip.dev/release/v1',
    predicate: {
      project: 'owner/project',
      version: '1.0.0',
      source: { tag: 'v1.0.0' },
      artifacts: [{ name: 'release.tgz', size: bytes.length }],
    },
    subject: [
      {
        name: 'release.tgz',
        digest: { sha256: digest },
      },
    ],
  }
}

function signedPayload(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64')
}

function loggedEntry() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const keyId = Buffer.from('packslip-test-log').toString('base64')
  const integratedTime = Math.floor(Date.now() / 1000)
  const envelope = {
    payload: Buffer.from('signed payload').toString('base64'),
    signatures: [{ sig: Buffer.from('signed envelope').toString('base64') }],
  }
  const body = {
    kind: 'dsse',
    apiVersion: '0.0.1',
    spec: {
      payloadHash: {
        algorithm: 'sha256',
        value: createHash('sha256')
          .update(Buffer.from(envelope.payload, 'base64'))
          .digest('hex'),
      },
      signatures: [
        {
          signature: envelope.signatures[0].sig,
          verifier: Buffer.from(
            `-----BEGIN CERTIFICATE-----\n${signingCertificate.toString('base64')}\n-----END CERTIFICATE-----\n`,
          ).toString('base64'),
        },
      ],
    },
  }
  const canonicalizedBody = Buffer.from(JSON.stringify(body)).toString('base64')
  const signedFields = JSON.stringify({
    body: canonicalizedBody,
    integratedTime,
    logID: Buffer.from(keyId, 'base64').toString('hex'),
    logIndex: 0,
  })
  const signedEntryTimestamp = sign(
    null,
    Buffer.from(signedFields),
    privateKey,
  ).toString('base64')
  const leafHash = createHash('sha256')
    .update(Buffer.from([0]))
    .update(Buffer.from(canonicalizedBody, 'base64'))
    .digest()
  const rootHash = leafHash.toString('base64')
  const note = `test.rekor.sigstore.dev\n1\n${rootHash}\n`
  const checkpointSignature = sign(null, Buffer.from(note), privateKey)
  const bundle = {
    verificationMaterial: {
      tlogEntries: [
        {
          logId: { keyId },
          integratedTime,
          logIndex: 0,
          canonicalizedBody,
          inclusionPromise: { signedEntryTimestamp },
          inclusionProof: {
            logIndex: 0,
            treeSize: 1,
            hashes: [],
            rootHash,
            checkpoint: {
              envelope: `${note}\n— rekor ${Buffer.concat([Buffer.alloc(4), checkpointSignature]).toString('base64')}\n`,
            },
          },
        },
      ],
    },
  }
  const root = {
    tlogs: [
      {
        keyId,
        publicKey: publicKey
          .export({ type: 'spki', format: 'der' })
          .toString('base64'),
        start: '2020-01-01T00:00:00Z',
      },
    ],
  }
  return {
    root,
    bundle,
    envelope,
    leaf: signingCertificate,
    integratedTime,
    privateKey,
  }
}

function signedReleaseBundle() {
  const fixture = loggedEntry()
  const value = statement()
  const payload = Buffer.from(JSON.stringify(value))
  const payloadType = 'application/vnd.in-toto+json'
  const pae = Buffer.concat([
    Buffer.from(`DSSEv1 ${payloadType.length} `),
    Buffer.from(payloadType),
    Buffer.from(` ${payload.length} `),
    payload,
  ])
  const signature = sign(null, pae, testLeafKey).toString('base64')
  const envelope = {
    payloadType,
    payload: payload.toString('base64'),
    signatures: [{ sig: signature }],
  }
  const entry = fixture.bundle.verificationMaterial.tlogEntries[0]
  const body = JSON.parse(
    Buffer.from(entry.canonicalizedBody, 'base64').toString('utf8'),
  )
  body.spec.payloadHash.value = createHash('sha256')
    .update(payload)
    .digest('hex')
  body.spec.signatures[0].signature = signature
  body.spec.signatures[0].verifier = Buffer.from(
    testLeafCertificate.toString('utf8'),
  ).toString('base64')
  entry.canonicalizedBody = Buffer.from(JSON.stringify(body)).toString('base64')
  entry.integratedTime =
    Math.ceil(
      Date.parse(new X509Certificate(testLeafCertificate).validFrom) / 1000,
    ) + 1
  fixture.bundle.verificationMaterial.certificate = {
    rawBytes: testLeafDer.toString('base64'),
  }
  refreshLoggedProof(fixture)
  fixture.bundle.dsseEnvelope = envelope
  fixture.root.cas = [
    {
      start: new X509Certificate(testRootCertificate).validFrom,
      chain: [testRootDer.toString('base64')],
    },
  ]
  return fixture
}

function resignEntry(
  bundle: ReturnType<typeof loggedEntry>['bundle'],
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
) {
  const entry = bundle.verificationMaterial.tlogEntries[0]
  const signed = Buffer.from(
    JSON.stringify({
      body: entry.canonicalizedBody,
      integratedTime: Number(entry.integratedTime),
      logID: Buffer.from(entry.logId.keyId, 'base64').toString('hex'),
      logIndex: Number(entry.logIndex),
    }),
  )
  entry.inclusionPromise.signedEntryTimestamp = sign(
    null,
    signed,
    privateKey,
  ).toString('base64')
}

function refreshLoggedProof(fixture: ReturnType<typeof loggedEntry>) {
  const entry = fixture.bundle.verificationMaterial.tlogEntries[0]
  resignEntry(fixture.bundle, fixture.privateKey)
  const leafHash = createHash('sha256')
    .update(Buffer.from([0]))
    .update(Buffer.from(entry.canonicalizedBody, 'base64'))
    .digest()
  const rootHash = leafHash.toString('base64')
  const note = `test.rekor.sigstore.dev\n1\n${rootHash}\n`
  const checkpointSignature = sign(null, Buffer.from(note), fixture.privateKey)
  entry.inclusionProof = {
    logIndex: 0,
    treeSize: 1,
    hashes: [],
    rootHash,
    checkpoint: {
      envelope: `${note}\n— rekor ${Buffer.concat([Buffer.alloc(4), checkpointSignature]).toString('base64')}\n`,
    },
  }
}

function der(tag: number, body: Buffer) {
  if (body.length >= 128) throw new Error('fixture DER value is too large')
  return Buffer.concat([Buffer.from([tag, body.length]), body])
}

function oid(value: string) {
  const parts = value.split('.').map(Number)
  const bytes = [40 * parts[0] + parts[1]]
  for (const part of parts.slice(2)) {
    const encoded = [part & 0x7f]
    let rest = Math.floor(part / 128)
    while (rest > 0) {
      encoded.unshift((rest & 0x7f) | 0x80)
      rest = Math.floor(rest / 128)
    }
    bytes.push(...encoded)
  }
  return der(0x06, Buffer.from(bytes))
}

function certificate(extensions: Array<[string, Buffer]>) {
  const values = extensions.map(([name, value]) =>
    der(0x30, Buffer.concat([oid(name), der(0x04, value)])),
  )
  return der(0x30, der(0x30, der(0xa3, der(0x30, Buffer.concat(values)))))
}

const signingUsage = der(0x30, oid('1.3.6.1.5.5.7.3.3'))
const signerNames = (...names: Array<[number, string]>) =>
  der(
    0x30,
    Buffer.concat(names.map(([tag, name]) => der(tag, Buffer.from(name)))),
  )

test('Packslip statement reader validates the release contract and caller policy', () => {
  const value = statement()
  assert.equal(
    readStatement(signedPayload(value), {}).predicate.version,
    '1.0.0',
  )
  assert.throws(() => readStatement('not-base64-json', {}), /valid JSON/)
  assert.throws(
    () => readStatement(signedPayload({ ...value, _type: 'wrong' }), {}),
    /in-toto statement/,
  )
  assert.throws(
    () =>
      readStatement(signedPayload({ ...value, predicateType: 'wrong' }), {}),
    /predicate type/,
  )
  assert.throws(
    () => readStatement(signedPayload({ ...value, predicate: {} }), {}),
    /needs a project/,
  )
  assert.throws(
    () =>
      readStatement(
        signedPayload({
          ...value,
          predicate: {
            ...value.predicate,
            artifacts: [{ name: 'bad', size: -1 }],
          },
        }),
        {},
      ),
    /non-negative integer size/,
  )
  assert.throws(
    () => readStatement(signedPayload({ ...value, subject: [] }), {}),
    /no subjects/,
  )
  assert.throws(
    () => readStatement(signedPayload({ ...value, subject: [null] }), {}),
    /needs a name and a digest/,
  )
  assert.throws(
    () => readStatement(signedPayload({ ...value, subject: [{}] }), {}),
    /needs a name and a digest/,
  )
  assert.throws(
    () =>
      readStatement(
        signedPayload({
          ...value,
          subject: [value.subject[0], value.subject[0]],
        }),
        {},
      ),
    /twice/,
  )
  assert.throws(
    () =>
      readStatement(
        signedPayload({
          ...value,
          subject: [{ name: 'release.tgz', digest: { sha256: 'bad' } }],
        }),
        {},
      ),
    /64 lowercase hexadecimal/,
  )
  assert.throws(
    () =>
      readStatement(
        signedPayload({
          ...value,
          subject: [
            {
              name: 'release.tgz',
              digest: { sha256: digest, sha512: 'not-a-sha512' },
            },
          ],
        }),
        {},
      ),
    /128 lowercase hexadecimal/,
  )
  assert.throws(
    () => readStatement(signedPayload(value), { project: 'other/project' }),
    /not other\/project/,
  )
  assert.throws(
    () => readStatement(signedPayload(value), { tag: 'v2.0.0' }),
    /source tag/,
  )
})

test('Packslip file verification checks name, size, digests, and file errors', async t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-packslip-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = path.join(directory, 'release.tgz')
  writeFileSync(file, bytes)
  const value = statement()
  value.subject[0].digest.sha512 = createHash('sha512')
    .update(bytes)
    .digest('hex')
  assert.deepEqual(await verifyFile(value, file), {
    name: 'release.tgz',
    size: 3,
    sha256: digest,
    sha512: value.subject[0].digest.sha512,
  })
  await assert.rejects(
    verifyFile(value, path.join(directory, 'missing.tgz')),
    /does not list/,
  )
  const absent = structuredClone(value)
  absent.subject[0].name = 'absent.tgz'
  absent.predicate.artifacts[0].name = 'absent.tgz'
  await assert.rejects(
    verifyFile(absent, path.join(directory, 'absent.tgz')),
    /cannot read/,
  )
  const wrongSize = structuredClone(value)
  wrongSize.predicate.artifacts[0].size = 4
  await assert.rejects(verifyFile(wrongSize, file), /signed statement says 4/)
  const wrongDigest = structuredClone(value)
  wrongDigest.subject[0].digest.sha256 = '0'.repeat(64)
  await assert.rejects(verifyFile(wrongDigest, file), /digest-mismatch|sha256/)
  const withoutArtifactMetadata = structuredClone(value)
  withoutArtifactMetadata.predicate.artifacts = []
  assert.deepEqual(
    await verifyFile(withoutArtifactMetadata, file),
    await verifyFile(value, file),
  )
})

test('Packslip bundle verifier rejects missing policy and malformed envelopes', () => {
  assert.throws(() => verifyRelease('{}', {}), /signer policy/)
  assert.throws(
    () => verifyRelease('{', { issuer: 'issuer', identity: 'identity' }),
    /not valid JSON/,
  )
  assert.throws(
    () =>
      verifyRelease(
        JSON.stringify({ dsseEnvelope: { payloadType: 'wrong' } }),
        { issuer: 'issuer', identity: 'identity' },
      ),
    /DSSE envelope/,
  )
  const invalid = (value: unknown) =>
    verifyRelease(JSON.stringify(value), {
      issuer: 'issuer',
      identity: 'identity',
    })
  assert.throws(
    () =>
      invalid({
        dsseEnvelope: {
          payloadType: 'application/vnd.in-toto+json',
          payload: '{}',
          signatures: [],
        },
      }),
    /exactly one signature/,
  )
  assert.throws(
    () =>
      invalid({
        dsseEnvelope: {
          payloadType: 'application/vnd.in-toto+json',
          payload: '{}',
          signatures: [{ sig: 'x' }],
        },
      }),
    /no certificate/,
  )
  assert.throws(
    () =>
      invalid({
        dsseEnvelope: {
          payloadType: 'application/vnd.in-toto+json',
          payload: '{}',
          signatures: [{ sig: 'x' }],
        },
        verificationMaterial: {
          certificate: { rawBytes: Buffer.from([1, 2]).toString('base64') },
        },
      }),
    /malformed/,
  )
})

test('Packslip verifies a signed release, enforces signer policy, and reports artifacts', async t => {
  const fixture = signedReleaseBundle()
  const options = {
    issuer: 'https://token.actions.githubusercontent.com',
    identity: (identity: string) => identity.startsWith('https://github.com/'),
    sourceRepository: 'owner/project',
    project: 'owner/project',
    tag: 'v1.0.0',
    trustedRoot: fixture.root,
  }
  assert.deepEqual(verifyRelease(JSON.stringify(fixture.bundle), options), {
    ...statement(),
    signer: {
      identity: 'https://github.com/example/repo/.github/workflows/release.yml',
      issuer: 'https://token.actions.githubusercontent.com',
    },
  })
  assert.throws(
    () =>
      verifyRelease(JSON.stringify(fixture.bundle), {
        ...options,
        identity: () => false,
      }),
    /not the expected one/,
  )
  assert.throws(
    () =>
      verifyRelease(JSON.stringify(fixture.bundle), {
        ...options,
        issuer: 'other',
      }),
    /certificate issuer .* is not the expected/,
  )
  assert.throws(
    () =>
      verifyRelease(JSON.stringify(fixture.bundle), {
        ...options,
        sourceRepository: 'other/project',
      }),
    /source repository is owner\/project/,
  )

  const invalidSignature = signedReleaseBundle()
  const invalidEnvelopeSignature = Buffer.alloc(64, 1).toString('base64')
  invalidSignature.bundle.dsseEnvelope.signatures[0].sig =
    invalidEnvelopeSignature
  const entry = invalidSignature.bundle.verificationMaterial.tlogEntries[0]
  const body = JSON.parse(
    Buffer.from(entry.canonicalizedBody, 'base64').toString(),
  )
  body.spec.signatures[0].signature = invalidEnvelopeSignature
  entry.canonicalizedBody = Buffer.from(JSON.stringify(body)).toString('base64')
  refreshLoggedProof(invalidSignature)
  assert.throws(
    () =>
      verifyRelease(JSON.stringify(invalidSignature.bundle), {
        ...options,
        trustedRoot: invalidSignature.root,
        identity:
          'https://github.com/example/repo/.github/workflows/release.yml',
      }),
    /envelope signature does not match/,
  )

  const mismatchedCertificate = signedReleaseBundle()
  const certificateEntry =
    mismatchedCertificate.bundle.verificationMaterial.tlogEntries[0]
  const certificateBody = JSON.parse(
    Buffer.from(certificateEntry.canonicalizedBody, 'base64').toString(),
  )
  certificateBody.spec.signatures[0].verifier = Buffer.from(
    testRootCertificate.toString('utf8'),
  ).toString('base64')
  certificateEntry.canonicalizedBody = Buffer.from(
    JSON.stringify(certificateBody),
  ).toString('base64')
  resignEntry(mismatchedCertificate.bundle, mismatchedCertificate.privateKey)
  assert.throws(
    () =>
      verifyLogEntry(
        mismatchedCertificate.root,
        mismatchedCertificate.bundle,
        mismatchedCertificate.bundle.dsseEnvelope,
        testLeafDer,
      ),
    /log entry is for a different certificate/,
  )

  const directory = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-packslip-valid-cli-'),
  )
  const bundlePath = path.join(directory, 'bundle.json')
  const artifact = path.join(directory, 'release.tgz')
  writeFileSync(bundlePath, JSON.stringify(fixture.bundle))
  writeFileSync(artifact, bytes)
  const originalTlogs = TRUSTED_ROOT.tlogs.length
  const originalCas = TRUSTED_ROOT.cas.length
  const originalLog = console.log
  const originalError = console.error
  const logs: string[] = []
  const errors: string[] = []
  TRUSTED_ROOT.tlogs.push(fixture.root.tlogs[0])
  TRUSTED_ROOT.cas.push(fixture.root.cas[0])
  console.log = (...values) => logs.push(values.join(' '))
  console.error = (...values) => errors.push(values.join(' '))
  t.after(() => {
    TRUSTED_ROOT.tlogs.length = originalTlogs
    TRUSTED_ROOT.cas.length = originalCas
    console.log = originalLog
    console.error = originalError
    rmSync(directory, { recursive: true, force: true })
  })
  assert.equal(
    await main([
      bundlePath,
      '--issuer',
      options.issuer,
      '--identity-prefix',
      'https://github.com/example/repo/',
      '--project',
      'owner/project',
      '--tag',
      'v1.0.0',
      '--artifact',
      artifact,
      '--json',
    ]),
    0,
  )
  assert.equal(JSON.parse(logs.at(-1)!).files[0].name, 'release.tgz')
  assert.equal(
    await main([
      bundlePath,
      '--issuer',
      options.issuer,
      '--identity',
      'https://github.com/example/repo/.github/workflows/release.yml',
      '--artifact',
      artifact,
    ]),
    0,
  )
  assert.match(logs.at(-2)!, /verified owner\/project 1\.0\.0/)
  assert.equal(errors.length, 0)
})

test('Packslip Merkle inclusion proofs verify both leaf positions and reject invalid roots', () => {
  const left = Buffer.from('left leaf')
  const right = Buffer.from('right leaf')
  const node = (a: Buffer, b: Buffer) =>
    createHash('sha256')
      .update(Buffer.from([1]))
      .update(a)
      .update(b)
      .digest()
  const root = node(left, right)
  assert.equal(inclusionProofHolds(left, 0, 2, [right], root), true)
  assert.equal(inclusionProofHolds(right, 1, 2, [left], root), true)
  assert.equal(inclusionProofHolds(left, 2, 2, [right], root), false)
  assert.equal(inclusionProofHolds(left, 0, 1, [right], root), false)
  const rightmost = Buffer.from('rightmost leaf')
  const preceding = Buffer.from('preceding subtree')
  assert.equal(
    inclusionProofHolds(
      rightmost,
      4,
      5,
      [preceding],
      node(preceding, rightmost),
    ),
    true,
  )
  assert.equal(
    inclusionProofHolds(left, 0, 2, [right], Buffer.alloc(32)),
    false,
  )
})

test('Packslip signed checkpoint validates structure, hash binding, and Ed25519 signatures', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const root = Buffer.from('tree root')
  const note = `rekor.sigstore.dev\n4\n${root.toString('base64')}\n`
  const signature = sign(null, Buffer.from(note), privateKey)
  const proof = {
    treeSize: 4,
    rootHash: root.toString('base64'),
    checkpoint: {
      envelope: `${note}\n— rekor ${Buffer.concat([Buffer.alloc(4), signature]).toString('base64')}\n`,
    },
  }
  assert.equal(verifyCheckpoint(proof, publicKey), undefined)
  assert.throws(
    () =>
      verifyCheckpoint(
        { ...proof, checkpoint: { envelope: 'unsigned' } },
        publicKey,
      ),
    /not a signed note/,
  )
  assert.throws(
    () => verifyCheckpoint({ ...proof, treeSize: 5 }, publicKey),
    /does not match the inclusion proof/,
  )
  assert.throws(
    () =>
      verifyCheckpoint(
        {
          ...proof,
          checkpoint: {
            envelope: `${note}\n— rekor ${Buffer.alloc(8).toString('base64')}\n`,
          },
        },
        publicKey,
      ),
    /no valid log signature/,
  )

  const p256 = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const p256Signature = sign('sha256', Buffer.from(note), p256.privateKey)
  const p256Proof = {
    ...proof,
    checkpoint: {
      envelope: `${note}\n— rekor ${Buffer.concat([Buffer.alloc(4), p256Signature]).toString('base64')}\n`,
    },
  }
  assert.equal(verifyCheckpoint(p256Proof, p256.publicKey), undefined)

  const unsupportedCurve = generateKeyPairSync('ec', {
    namedCurve: 'secp256k1',
  })
  assert.throws(
    () => verifyCheckpoint(p256Proof, unsupportedCurve.publicKey),
    /unsupported elliptic curve/,
  )
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
  assert.throws(
    () => verifyCheckpoint(proof, rsa.publicKey),
    /unsupported key type rsa/,
  )
})

test('Packslip verifies the signed Rekor entry, certificate binding, and inclusion proof', () => {
  const fixture = loggedEntry()
  assert.throws(
    () =>
      verifyLogEntry(
        fixture.root,
        { verificationMaterial: { tlogEntries: [] } },
        fixture.envelope,
        fixture.leaf,
      ),
    /no transparency log entry/,
  )
  assert.equal(
    verifyLogEntry(
      fixture.root,
      fixture.bundle,
      fixture.envelope,
      fixture.leaf,
    ),
    fixture.integratedTime * 1000,
  )
  assert.throws(
    () =>
      verifyLogEntry(
        { tlogs: [] },
        fixture.bundle,
        fixture.envelope,
        fixture.leaf,
      ),
    /log this verifier does not trust/,
  )
  const invalidWindow = structuredClone(fixture.bundle)
  invalidWindow.verificationMaterial.tlogEntries[0].integratedTime = Number.NaN
  assert.throws(
    () =>
      verifyLogEntry(
        fixture.root,
        invalidWindow,
        fixture.envelope,
        fixture.leaf,
      ),
    /log key was not valid/,
  )
  assert.throws(
    () =>
      verifyLogEntry(
        {
          ...fixture.root,
          tlogs: fixture.root.tlogs.map(log => ({
            ...log,
            start: '2999-01-01T00:00:00Z',
          })),
        },
        fixture.bundle,
        fixture.envelope,
        fixture.leaf,
      ),
    /not valid when the entry was logged/,
  )
  const badTimestamp = structuredClone(fixture.bundle)
  badTimestamp.verificationMaterial.tlogEntries[0].inclusionPromise.signedEntryTimestamp =
    Buffer.alloc(64).toString('base64')
  assert.throws(
    () =>
      verifyLogEntry(
        fixture.root,
        badTimestamp,
        fixture.envelope,
        fixture.leaf,
      ),
    /signed entry timestamp is not valid/,
  )
  const noTimestamp = structuredClone(fixture.bundle)
  delete noTimestamp.verificationMaterial.tlogEntries[0].inclusionPromise
  assert.throws(
    () =>
      verifyLogEntry(fixture.root, noTimestamp, fixture.envelope, fixture.leaf),
    /no signed entry timestamp/,
  )
  const changedEnvelope = structuredClone(fixture.envelope)
  changedEnvelope.payload = Buffer.from('different payload').toString('base64')
  assert.throws(
    () =>
      verifyLogEntry(
        fixture.root,
        fixture.bundle,
        changedEnvelope,
        fixture.leaf,
      ),
    /different envelope/,
  )
  const noProof = structuredClone(fixture.bundle)
  delete noProof.verificationMaterial.tlogEntries[0].inclusionProof
  assert.throws(
    () => verifyLogEntry(fixture.root, noProof, fixture.envelope, fixture.leaf),
    /no inclusion proof/,
  )
  const nonDsse = structuredClone(fixture.bundle)
  const nonDsseEntry = nonDsse.verificationMaterial.tlogEntries[0]
  const nonDsseBody = JSON.parse(
    Buffer.from(nonDsseEntry.canonicalizedBody, 'base64').toString(),
  )
  nonDsseBody.kind = 'other'
  nonDsseEntry.canonicalizedBody = Buffer.from(
    JSON.stringify(nonDsseBody),
  ).toString('base64')
  resignEntry(nonDsse, fixture.privateKey)
  assert.throws(
    () => verifyLogEntry(fixture.root, nonDsse, fixture.envelope, fixture.leaf),
    /not a DSSE entry/,
  )
  const badProof = structuredClone(fixture.bundle)
  badProof.verificationMaterial.tlogEntries[0].inclusionProof.rootHash =
    Buffer.alloc(32, 7).toString('base64')
  assert.throws(
    () =>
      verifyLogEntry(fixture.root, badProof, fixture.envelope, fixture.leaf),
    /inclusion proof does not match/,
  )
})

test('Packslip extracts the certified workflow identity, issuer, and source repository', () => {
  assert.deepEqual(certificateSigner(signingCertificate), {
    identity: 'https://github.com/example/repo/.github/workflows/release.yml',
    issuer: 'https://token.actions.githubusercontent.com',
    sourceRepository: 'owner/project',
  })
})

test('Packslip rejects malformed certificates and extracts legacy issuer certificates', () => {
  assert.throws(
    () => certificateSigner(Buffer.from([0x30])),
    /truncated certificate/,
  )
  assert.throws(
    () => certificateSigner(Buffer.from([0x30, 0x02, 0x30, 0x02])),
    /truncated certificate/,
  )
  assert.throws(
    () => certificateSigner(Buffer.from([0x30, 0x82, 0x01])),
    /bad DER length/,
  )
  assert.throws(
    () => certificateSigner(certificate([])),
    /not a code signing certificate/,
  )
  assert.throws(
    () => certificateSigner(der(0x30, der(0x30, Buffer.alloc(0)))),
    /not a code signing certificate/,
  )
  const malformedExtension = der(
    0x30,
    der(
      0x30,
      der(
        0xa3,
        der(
          0x30,
          der(
            0x30,
            Buffer.concat([oid('2.5.29.37'), der(0x03, Buffer.from([0]))]),
          ),
        ),
      ),
    ),
  )
  assert.throws(
    () => certificateSigner(malformedExtension),
    /bad certificate extension/,
  )
  assert.throws(
    () =>
      certificateSigner(
        certificate([['2.5.29.37', der(0x30, Buffer.alloc(0))]]),
      ),
    /not a code signing certificate/,
  )
  assert.throws(
    () => certificateSigner(certificate([['2.5.29.37', signingUsage]])),
    /no subject alternative name/,
  )
  const eku = ['2.5.29.37', signingUsage] as [string, Buffer]
  assert.throws(
    () =>
      certificateSigner(
        certificate([
          eku,
          [
            '2.5.29.17',
            signerNames([0x86, 'https://one.test'], [0x86, 'https://two.test']),
          ],
        ]),
      ),
    /exactly one URI or email identity/,
  )
  const san = [
    '2.5.29.17',
    signerNames([0x86, 'https://example.test/workflow']),
  ] as [string, Buffer]
  assert.throws(
    () => certificateSigner(certificate([eku, san])),
    /does not record an OIDC issuer/,
  )
  assert.throws(
    () =>
      certificateSigner(
        certificate([
          eku,
          san,
          ['1.3.6.1.4.1.57264.1.8', der(0x13, Buffer.from('issuer'))],
        ]),
      ),
    /issuer is not a UTF8String/,
  )
  const legacy = certificateSigner(
    certificate([
      eku,
      san,
      ['1.3.6.1.4.1.57264.1.1', Buffer.from('https://issuer.test')],
    ]),
  )
  assert.deepEqual(legacy, {
    identity: 'https://example.test/workflow',
    issuer: 'https://issuer.test',
    sourceRepository: undefined,
  })
  assert.throws(
    () => certificateSigner(certificate([eku, eku, san])),
    /repeats extension/,
  )
})

test('Packslip certificate chain accepts a trusted CA and rejects expired or untrusted leaves', () => {
  const rootCertificate = Buffer.from(
    'MIIDNzCCAh+gAwIBAgIUDVJ84F5svZNtO2e/3MOmxsWDq7kwDQYJKoZIhvcNAQELBQAwIzEhMB8GA1UEAwwYVm93ZW4gUGFja3NsaXAgVGVzdCBSb290MB4XDTI2MTExNTIxMTIxN1oXDTM2MTExMjIxMTIxN1owIzEhMB8GA1UEAwwYVm93ZW4gUGFja3NsaXAgVGVzdCBSb290MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA2Gly1M4jhGhIFKYm4TVwp6w+4fhNpCTQKDKsxic8vU1C24K1/BypCg2WGEHb39ZPB/pLl9P0H7Fgw2EaUl+epiVEzEY99f8WLv8lYuBIkflD7OzPRQrRVraVMEcfYRRE3773+OjLqtyPm9iggH4/VaWaeRRi3pmYjCH7uPFZnEHPYfPB6CxDqMGkEoeDUuNyzC1OzCKni69wwmYysfbiOMlZhFv2/7z0wN/gVR9DrtAi19/b1c2A6YKrbsHdFSA6xyitikAQamzgsVOCZixL9TE1mugRv8qBHN9FGvA9ioUV2j0bUA7L4Wck9cVxTuUZpwYGBgxxkzrza2fFyQkE8QIDAQABo2MwYTAPBgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIBBjAdBgNVHQ4EFgQUpNv/0Z3IDIfX5XTstLH1Sm0EAzMwHwYDVR0jBBgwFoAUpNv/0Z3IDIfX5XTstLH1Sm0EAzMwDQYJKoZIhvcNAQELBQADggEBABKNNK9Xf5zlCd00rcFzY+oV+gK0ba7TNAsiDPPSGRYV4YEd9ik0/bsibxyKuwd+r5p+CSgU39RgGc4oW19leY0DIoUxxw8f3pNL2cGnHOcxW/umcvcJZ2qtgbvvqHR0R0LSa+xlJAlyqUh1aIK7P3zYu7OuaXZ77QVdJ6YfZIQHiVxa/p8f7VG9JTHs8Mts+N9VtGVeTDZjDihhGI1BzKoUy0OGRc03265vvQf/xVWhf1itisprPKRpHiBfrbAlatLVoNGfkjR1qoRnSeJUWnlyK40DiVoUFC5xNgkG1H0WCMrO/6m9Es6vddqqNFi30+mM14FORt4xp5K4hwer478=',
    'base64',
  )
  const leafCertificate = new X509Certificate(
    Buffer.from(
      'MIIDqzCCApOgAwIBAgIUQz0mqpmCsVq4lAlsNs4HKpPWdC0wDQYJKoZIhvcNAQELBQAwIzEhMB8GA1UEAwwYVm93ZW4gUGFja3NsaXAgVGVzdCBSb290MB4XDTI2MTExNTIxMTIxN1oXDTM2MTExMjIxMTIxN1owIzEhMB8GA1UEAwwYVm93ZW4gUGFja3NsaXAgVGVzdCBMZWFmMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAj6NM4d1Esuz//DBU9b/ugX8DoIQkreSPr3YBalK9dixWvp4lJ2q7Sbdiw/wVKQ5qDvesn3OU69BsZob6sQHBHrlN2EE/WMd55hlrfjv8thsEmKEy0McmLh/Zb1x6uZCjbSIufdoMj8+kmKIG4uvRsYkZw4mM4duXG2kP/0QlKRwFta673KnHlir9dwpCI/odHA29DvtkxXs07ARFU27rP/dxvBWy3UUIU+wlGympMl/w8XFIJunkMHbl6baNhAW8zYUjmshQC+2z7kNPrp2S3a9R89o0gw4uC89tzwAbK/O29sEFG+TJV/QiPtEbnX25pxDN6leBzq1rZxC5keESrwIDAQABo4HWMIHTMAkGA1UdEwQCMAAwCwYDVR0PBAQDAgeAMBMGA1UdJQQMMAoGCCsGAQUFBwMDMEgGA1UdEQRBMD+GPWh0dHBzOi8vZ2l0aHViLmNvbS9leGFtcGxlL3JlcG8vLmdpdGh1Yi93b3JrZmxvd3MvcmVsZWFzZS55bWwwOwYKKwYBBAGDvzABCAQtDCtodHRwczovL3Rva2VuLmFjdGlvbnMuZ2l0aHVidXNlcmNvbnRlbnQuY29tMB0GCisGAQQBg78wAQwEDwwNb3duZXIvcHJvamVjdDANBgkqhkiG9w0BAQsFAAOCAQEAcgabmLeOG3DohVgLzCCZ8DyeZ7kYhXl+v23jsUktIAVbWK/fUdAGJ5WPzfTVtmQeulF9nlE+n/PoTATpm+HW4PA56x8RpqUWCafPRTcW/UIHM9mDge6p8bt1xzmJ//xgT5hNOSpwSxnAhVmIn+ZTiCIQk48cxYGwsQY97Nt2FEGGgaG+5Fhl7sLU8ve4DV9eWYV/4otJm9DhRQxAndDEXNAvLx6++KNgHEhUS5jg8Da/Vdzrd9QRWFwhINSuQ60fbBRs0/WMGExosk1wtf2AMw2+JslZ7S638UFWew4r6HNXXzvKyvnndwMXxXJa8MzldS47d0yNGO+HGzWNvRhaKw==',
      'base64',
    ),
  )
  const validAt = Date.parse(leafCertificate.validFrom) + 1000
  const trust = {
    cas: [
      {
        start: new Date(validAt - 60_000).toISOString(),
        chain: [rootCertificate.toString('base64')],
      },
    ],
  }
  assert.equal(verifyChain(trust, leafCertificate, validAt), undefined)
  assert.throws(
    () =>
      verifyChain(
        {
          cas: [
            {
              start: new Date(validAt - 60_000).toISOString(),
              chain: [leafCertificate.raw.toString('base64')],
            },
          ],
        },
        leafCertificate,
        validAt,
      ),
    /does not chain to the sigstore Fulcio root/,
  )
  const notYetValidRoot = new X509Certificate(testRootCertificate)
  assert.throws(
    () =>
      verifyChain(
        {
          cas: [
            {
              start: new Date(validAt - 60_000).toISOString(),
              chain: [notYetValidRoot.raw.toString('base64')],
            },
          ],
        },
        leafCertificate,
        Date.parse(notYetValidRoot.validFrom) - 1,
      ),
    /does not chain to the sigstore Fulcio root/,
  )
  assert.throws(
    () => verifyChain({ cas: [] }, leafCertificate, validAt),
    /does not chain to the sigstore Fulcio root/,
  )
  assert.throws(
    () =>
      verifyChain(
        trust,
        leafCertificate,
        Date.parse(leafCertificate.validTo) + 1,
      ),
    /not valid when the signature was logged/,
  )
})

test('Packslip verifier command rejects missing arguments with its usage', async t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-packslip-cli-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const script = new URL(
    '../../../../scripts/setup/vendor/packslip-verify.mts',
    import.meta.url,
  )
  const missing = spawnSync(process.execPath, [fileURLToPath(script)], {
    encoding: 'utf8',
  })
  assert.equal(missing.status, 2)
  assert.match(missing.stderr, /usage: node packslip-verify\.mjs/)
  const invalid = spawnSync(
    process.execPath,
    [fileURLToPath(script), '--unknown'],
    { encoding: 'utf8' },
  )
  assert.equal(invalid.status, 2)
  assert.match(invalid.stderr, /unknown option/i)
  const missingBundle = spawnSync(
    process.execPath,
    [
      fileURLToPath(script),
      path.join(directory, 'missing.json'),
      '--issuer',
      'issuer',
      '--identity',
      'identity',
      '--json',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(missingBundle.status, 1)
  assert.equal(JSON.parse(missingBundle.stdout).code, 'bundle')

  const noPolicy = spawnSync(
    process.execPath,
    [fileURLToPath(script), 'bundle', '--issuer', 'issuer'],
    { encoding: 'utf8' },
  )
  assert.equal(noPolicy.status, 2)
  const multiplePolicies = spawnSync(
    process.execPath,
    [
      fileURLToPath(script),
      'bundle',
      '--issuer',
      'issuer',
      '--identity',
      'identity',
      '--source-repository',
      'owner/repo',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(multiplePolicies.status, 2)
  const emptyPrefix = spawnSync(
    process.execPath,
    [
      fileURLToPath(script),
      'bundle',
      '--issuer',
      'issuer',
      '--identity-prefix',
      '',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(emptyPrefix.status, 2)
})

test('Packslip verifier CLI reports usage and verification failures in text and JSON modes', async t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-packslip-main-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const originalLog = console.log
  const originalError = console.error
  const logs: string[] = []
  const errors: string[] = []
  console.log = (...values) => logs.push(values.join(' '))
  console.error = (...values) => errors.push(values.join(' '))
  try {
    assert.equal(await main(['--unknown']), 2)
    assert.match(errors.at(-1)!, /usage: node packslip-verify\.mjs/)
    assert.equal(await main(['bundle', '--issuer', 'issuer']), 2)
    assert.match(errors.at(-1)!, /usage: node packslip-verify\.mjs/)
    assert.equal(
      await main([
        path.join(directory, 'missing.json'),
        '--issuer',
        'issuer',
        '--identity',
        'trusted',
        '--json',
      ]),
      1,
    )
    assert.equal(JSON.parse(logs.at(-1)!).code, 'bundle')
    const malformed = path.join(directory, 'malformed.json')
    writeFileSync(malformed, '{}')
    assert.equal(
      await main([malformed, '--issuer', 'issuer', '--identity', 'trusted']),
      1,
    )
    assert.match(
      errors.at(-1)!,
      /verification failed: the bundle needs a DSSE envelope/,
    )
  } finally {
    console.log = originalLog
    console.error = originalError
  }
})
