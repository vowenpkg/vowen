import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { describe, it } from 'node:test'

import {
  DISTRUSTED_CA_SPKI_SHA256,
  filterTlsCertificates,
  inspectTlsEnvironment,
} from '../../../../.vowen/scripts/process/tls-policy.mts'

function derLength(length: number): Buffer {
  if (length < 0x80) {
    return Buffer.from([length])
  }
  const bytes: number[] = []
  let remaining = length
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff)
    remaining >>= 8
  }
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content])
}

function derSequence(items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items))
}

/**
 * Build a self-signed Ed25519 X.509 v3 PEM certificate for policy tests.
 */
function createTestCertificatePem(options: {
  ca: boolean
  commonName: string
  serial?: number
}): { pem: string; spkiSha256: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  const spkiSha256 = crypto.createHash('sha256').update(spki).digest('hex')

  // Ed25519 algorithm identifier (OID 1.3.101.112).
  const ed25519AlgId = derSequence([
    Buffer.from([0x06, 0x03, 0x2b, 0x65, 0x70]),
  ])
  const cnBytes = Buffer.from(options.commonName, 'utf8')
  const name = derSequence([
    derTag(
      0x31,
      derSequence([
        Buffer.from([0x06, 0x03, 0x55, 0x04, 0x03]),
        derTag(0x0c, cnBytes),
      ]),
    ),
  ])
  const validity = derSequence([
    derTag(0x17, Buffer.from('250101000000Z', 'ascii')),
    derTag(0x17, Buffer.from('350101000000Z', 'ascii')),
  ])
  // BasicConstraints OID 2.5.29.19, critical = true.
  const basicConstraintsValue = options.ca
    ? Buffer.from([0x30, 0x03, 0x01, 0x01, 0xff])
    : Buffer.from([0x30, 0x00])
  const basicConstraints = derSequence([
    Buffer.from([0x06, 0x03, 0x55, 0x1d, 0x13]),
    Buffer.from([0x01, 0x01, 0xff]),
    derTag(0x04, basicConstraintsValue),
  ])
  const tbs = derSequence([
    derTag(0xa0, Buffer.from([0x02, 0x01, 0x02])), // v3
    derTag(0x02, Buffer.from([options.serial ?? 1])),
    ed25519AlgId,
    name,
    validity,
    name,
    spki,
    derTag(0xa3, derSequence([basicConstraints])),
  ])

  const signature = crypto.sign(null, tbs, privateKey)
  const der = derSequence([
    tbs,
    ed25519AlgId,
    derTag(0x03, Buffer.concat([Buffer.from([0x00]), signature])),
  ])
  const base64 = der.toString('base64')
  const lines = base64.match(/.{1,64}/g) ?? []
  return {
    pem: `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----`,
    spkiSha256,
  }
}

describe('filterTlsCertificates', () => {
  it('accepts valid CA certs, ignores comments/whitespace, and deduplicates', () => {
    const ca1 = createTestCertificatePem({
      ca: true,
      commonName: 'Test CA 1',
      serial: 1,
    })
    const ca2 = createTestCertificatePem({
      ca: true,
      commonName: 'Test CA 2',
      serial: 2,
    })

    const bundle = [
      '# Leading comment',
      '',
      ca1.pem,
      '   # Indented comment',
      ca1.pem,
      ca2.pem,
      '',
    ].join('\r\n')

    const result = filterTlsCertificates(bundle)
    assert.deepEqual(result.certificates, [ca1.pem, ca2.pem])
    assert.equal(result.pem, `${ca1.pem}\n${ca2.pem}\n`)
    assert.deepEqual(result.rejectedFingerprints, [])
  })

  it('rejects private key material and non-certificate residue', () => {
    const ca = createTestCertificatePem({ ca: true, commonName: 'Test CA' })

    assert.throws(
      () =>
        filterTlsCertificates(
          `${ca.pem}\n-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----`,
        ),
      /private key material/,
    )

    assert.throws(
      () => filterTlsCertificates(`${ca.pem}\nextra non-comment line\n`),
      /data outside PEM certificates/,
    )
  })

  it('handles empty input based on requireNonEmpty', () => {
    assert.deepEqual(
      filterTlsCertificates('   \n  \r\n ', { requireNonEmpty: false }),
      {
        pem: '',
        certificates: [],
        rejectedFingerprints: [],
      },
    )

    assert.throws(
      () => filterTlsCertificates('   \n '),
      /no PEM CA certificates/,
    )
    assert.throws(
      () =>
        filterTlsCertificates('# comment only\n', { requireNonEmpty: false }),
      /no PEM CA certificates/,
    )
  })

  it('rejects malformed certificates and handles non-CA certificates', () => {
    const ca = createTestCertificatePem({ ca: true, commonName: 'Root CA' })
    const leaf = createTestCertificatePem({
      ca: false,
      commonName: 'Leaf Cert',
    })

    assert.throws(
      () =>
        filterTlsCertificates(
          '-----BEGIN CERTIFICATE-----\nnotvalidbase64!\n-----END CERTIFICATE-----',
        ),
      /malformed certificate/,
    )

    assert.throws(() => filterTlsCertificates(leaf.pem), /non-CA certificate/)

    const skipped = filterTlsCertificates(`${leaf.pem}\n${ca.pem}`, {
      skipNonCa: true,
    })
    assert.deepEqual(skipped.certificates, [ca.pem])
    assert.deepEqual(skipped.rejectedFingerprints, [])
  })

  it('filters distrusted SPKI fingerprints and handles all-filtered results', t => {
    const ca1 = createTestCertificatePem({
      ca: true,
      commonName: 'Distrusted CA',
    })
    const ca2 = createTestCertificatePem({ ca: true, commonName: 'Trusted CA' })
    const distrustedDigest = DISTRUSTED_CA_SPKI_SHA256[0]
    const realCreateHash = crypto.createHash.bind(crypto)

    t.mock.method(crypto, 'createHash', (algorithm: string) => {
      const hash = realCreateHash(algorithm)
      let input = Buffer.alloc(0)
      return {
        update(data: crypto.BinaryLike) {
          input = Buffer.isBuffer(data) ? data : Buffer.from(data as string)
          hash.update(data)
          return this
        },
        digest(encoding?: crypto.BinaryToTextEncoding) {
          const actual = encoding ? hash.digest(encoding) : hash.digest()
          if (
            encoding === 'hex' &&
            realCreateHash('sha256').update(input).digest('hex') ===
              ca1.spkiSha256
          ) {
            return distrustedDigest
          }
          return actual
        },
      }
    })

    const mixed = filterTlsCertificates(`${ca1.pem}\n${ca2.pem}`)
    assert.deepEqual(mixed.certificates, [ca2.pem])
    assert.deepEqual(mixed.rejectedFingerprints, [distrustedDigest])

    assert.throws(
      () => filterTlsCertificates(ca1.pem),
      /no trusted CA certificates after policy filtering/,
    )

    const allowedEmpty = filterTlsCertificates(ca1.pem, {
      requireNonEmpty: false,
    })
    assert.deepEqual(allowedEmpty, {
      pem: '',
      certificates: [],
      rejectedFingerprints: [distrustedDigest],
    })
  })
})

describe('inspectTlsEnvironment', () => {
  it('passes for a compliant environment with quoted/escaped NODE_OPTIONS', () => {
    const dir = '/tmp/managed-empty-certs'
    const result = inspectTlsEnvironment(
      {
        NODE_OPTIONS:
          '--title="my \\"app\\""  --max-old-space-size=4096 --require \'/path\\with/file.cjs\' --use-openssl-ca ',
        SSL_CERT_DIR: dir,
        GIT_SSL_NO_VERIFY: ' false ',
        CARGO_HTTP_SSL_VERIFY: 'true',
      },
      { controlledSslCertDir: dir },
    )

    assert.deepEqual(result, {
      ok: true,
      conflicts: [],
      errors: [],
      warnings: [],
    })
  })

  it('supports execArgv, underscore flags, and trailing token without trailing space', () => {
    const dir = '/tmp/managed-empty-certs'
    const result = inspectTlsEnvironment(
      {
        NODE_OPTIONS: '--tls-reject-unauthorized=1',
        SSL_CERT_DIR: dir,
      },
      {
        execArgv: ['--use_openssl_ca'],
        controlledSslCertDir: dir,
      },
    )

    assert.equal(result.ok, true)
    assert.deepEqual(result.conflicts, [])
    assert.deepEqual(result.errors, [])
  })

  it('reports missing --use-openssl-ca, conflicting Node flags, and disabled TLS checks', () => {
    const result = inspectTlsEnvironment({
      NODE_OPTIONS:
        '--no-use-openssl-ca --use_bundled_ca --use-system-ca=1 --tls-reject-unauthorized=0',
      SSL_CERT_DIR: '/tmp/certs',
    })

    assert.equal(result.ok, false)
    assert.ok(result.conflicts.includes('--no-use-openssl-ca'))
    assert.ok(result.conflicts.includes('--use_bundled_ca'))
    assert.ok(result.conflicts.includes('--use-system-ca=1'))
    assert.ok(result.conflicts.includes('--tls-reject-unauthorized=0'))
    assert.ok(
      result.errors.some(error =>
        error.includes('Node startup options must include --use-openssl-ca.'),
      ),
    )
    assert.ok(
      result.errors.some(error =>
        error.includes('Node startup options disable TLS certificate checks.'),
      ),
    )
    assert.ok(
      result.warnings.some(warning =>
        warning.includes('SSL_CERT_DIR requires validation'),
      ),
    )
  })

  it('detects space-separated --tls-reject_unauthorized 0', () => {
    const result = inspectTlsEnvironment(
      {
        SSL_CERT_DIR: '/tmp/empty',
      },
      {
        execArgv: ['--use-openssl-ca', '--tls-reject_unauthorized', '0'],
        controlledSslCertDir: '/tmp/empty',
      },
    )

    assert.equal(result.ok, false)
    assert.deepEqual(result.conflicts, ['--tls-reject_unauthorized'])
    assert.deepEqual(result.errors, [
      'Node startup options disable TLS certificate checks.',
    ])
  })

  it('detects insecure verification environment variables and SSL_CERT_DIR mismatches', () => {
    const result = inspectTlsEnvironment(
      {
        NODE_OPTIONS: '--use-openssl-ca',
        NODE_TLS_REJECT_UNAUTHORIZED: '0',
        NODE_USE_SYSTEM_CA: '1',
        GIT_SSL_NO_VERIFY: '1',
        CARGO_HTTP_SSL_VERIFY: ' FALSE ',
        UV_INSECURE_HOST: 'example.com',
        SSL_CERT_DIR: '/tmp/other',
      },
      {
        controlledSslCertDir: '/tmp/managed',
        platform: 'win32',
      },
    )

    assert.equal(result.ok, false)
    assert.deepEqual(result.conflicts, [
      'NODE_TLS_REJECT_UNAUTHORIZED=0',
      'NODE_USE_SYSTEM_CA=1',
      'GIT_SSL_NO_VERIFY disables certificate checks',
      'CARGO_HTTP_SSL_VERIFY disables certificate checks',
      'UV_INSECURE_HOST disables certificate checks for a host',
      'SSL_CERT_DIR is not the managed empty directory',
    ])
    assert.equal(result.errors.length, 6)
    assert.deepEqual(result.warnings, [
      'Windows TLS trust persistence needs runtime-specific verification before it can be reported as enforced.',
    ])
  })

  it('errors when SSL_CERT_DIR is missing', () => {
    const result = inspectTlsEnvironment({
      NODE_OPTIONS: '--use-openssl-ca',
    })

    assert.equal(result.ok, false)
    assert.deepEqual(result.errors, [
      'SSL_CERT_DIR must point to the managed empty certificate directory.',
    ])
  })
})
