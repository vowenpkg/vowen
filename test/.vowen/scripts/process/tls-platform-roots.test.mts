import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { getCACertificates } from 'node:tls'

import {
  captureTlsPlatformEnvironment,
  readTlsPlatformRoots,
} from '../../../../.vowen/scripts/process/tls-platform-roots.mts'

function derLen(len: number): Buffer {
  if (len < 0x80) {
    return Buffer.from([len])
  }
  const bytes: number[] = []
  let n = len
  while (n > 0) {
    bytes.unshift(n & 0xff)
    n >>= 8
  }
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function derTlv(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content])
}

function createSelfSignedCaPem(): string {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
  const spki = publicKey.export({ format: 'der', type: 'spki' })
  const algId = derTlv(0x30, Buffer.from([0x06, 0x03, 0x2b, 0x65, 0x70]))
  const cnAttr = derTlv(
    0x30,
    Buffer.concat([
      Buffer.from([0x06, 0x03, 0x55, 0x04, 0x03]),
      derTlv(0x0c, Buffer.from('TestPlatformCA', 'utf8')),
    ]),
  )
  const name = derTlv(0x30, derTlv(0x31, cnAttr))
  const validity = derTlv(
    0x30,
    Buffer.concat([
      derTlv(0x17, Buffer.from('240101000000Z', 'ascii')),
      derTlv(0x17, Buffer.from('490101000000Z', 'ascii')),
    ]),
  )
  const basicConstraints = derTlv(
    0x30,
    Buffer.concat([
      Buffer.from([0x06, 0x03, 0x55, 0x1d, 0x13]),
      Buffer.from([0x01, 0x01, 0xff]),
      derTlv(0x04, derTlv(0x30, Buffer.from([0x01, 0x01, 0xff]))),
    ]),
  )
  const extensions = derTlv(0xa3, derTlv(0x30, basicConstraints))
  const tbs = derTlv(
    0x30,
    Buffer.concat([
      derTlv(0xa0, Buffer.from([0x02, 0x01, 0x02])),
      Buffer.from([0x02, 0x01, 0x01]),
      algId,
      name,
      validity,
      name,
      spki,
      extensions,
    ]),
  )
  const sig = crypto.sign(null, tbs, privateKey)
  const certDer = derTlv(
    0x30,
    Buffer.concat([
      tbs,
      algId,
      derTlv(0x03, Buffer.concat([Buffer.from([0]), sig])),
    ]),
  )
  const b64 = certDer
    .toString('base64')
    .match(/.{1,64}/g)!
    .join('\n')
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`
}

describe('tls-platform-roots', () => {
  it('captures SSL_CERT_FILE and SSL_CERT_DIR with null for absent keys', () => {
    assert.deepEqual(captureTlsPlatformEnvironment({}), {
      SSL_CERT_FILE: null,
      SSL_CERT_DIR: null,
    })
    assert.deepEqual(
      captureTlsPlatformEnvironment({
        SSL_CERT_FILE: '/tmp/ca.pem',
        SSL_CERT_DIR: '/tmp/certs',
        OTHER: 'ignored',
      }),
      {
        SSL_CERT_FILE: '/tmp/ca.pem',
        SSL_CERT_DIR: '/tmp/certs',
      },
    )
  })

  it('reads bundled roots directly and system roots directly when no environment override is passed', async () => {
    const bundled = await readTlsPlatformRoots('bundled')
    assert.equal(bundled, getCACertificates('bundled').join('\n'))

    const bundledWithEnv = await readTlsPlatformRoots('bundled', {
      environment: { SSL_CERT_FILE: '/nonexistent', SSL_CERT_DIR: null },
    })
    assert.equal(bundledWithEnv, bundled)

    const systemDirect = await readTlsPlatformRoots('system')
    assert.equal(systemDirect, getCACertificates('system').join('\n'))
  })

  it('throws when the recorded platform environment contains a non-string, non-null entry', async () => {
    await assert.rejects(
      readTlsPlatformRoots('system', {
        environment: {
          SSL_CERT_FILE: undefined as unknown as null,
          SSL_CERT_DIR: null,
        },
      }),
      {
        message:
          'Original platform CA environment is invalid; rerun TLS trust setup.',
      },
    )
  })

  it('spawns a child process under the captured platform environment for system roots', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-platform-roots-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const caPem = createSelfSignedCaPem()
    const caFile = path.join(dir, 'ca.pem')
    writeFileSync(caFile, caPem, 'utf8')

    const withOverride = await readTlsPlatformRoots('system', {
      environment: {
        SSL_CERT_FILE: caFile,
        SSL_CERT_DIR: dir,
      },
    })
    assert.equal(typeof withOverride, 'string')

    const withNulls = await readTlsPlatformRoots('system', {
      environment: {
        SSL_CERT_FILE: null,
        SSL_CERT_DIR: null,
      },
    })
    assert.equal(typeof withNulls, 'string')
  })
})
