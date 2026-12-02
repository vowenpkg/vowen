import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/process/tls-child-env.mts',
  ),
).href

const MOCK_KEY = Symbol.for('vowen.tls-child-env.test.mocks')
interface MockState {
  tlsCertificatesOverride?:
    | ((type?: 'bundled' | 'default' | 'system') => string[])
    | undefined
}
const mockState: MockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:tce-tls') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realTls from 'node:tls'
          export * from 'node:tls'
          const state = globalThis[Symbol.for('vowen.tls-child-env.test.mocks')]
          export function getCACertificates(type) {
            if (state.tlsCertificatesOverride) {
              return state.tlsCertificatesOverride(type)
            }
            return realTls.getCACertificates(type)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === 'node:tls') {
      return { shortCircuit: true, url: 'mock:tce-tls' }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hooks.deregister()
})

const { validateEmptyCertificateDirectory, withFilteredTlsChildEnv } =
  await import('../../../../.vowen/scripts/process/tls-child-env.mts')
const { TLS_MAX_CA_BYTES } =
  await import('../../../../.vowen/scripts/paths/tls-trust.mts')
const { ensureTlsTrustDisabledCaDirectory } =
  await import('../../../../.vowen/scripts/setup/tls/trust/disabled-ca-directory.mts')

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

function createSelfSignedCaPem(commonName = 'TestChildEnvCA'): string {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
  const spki = publicKey.export({ format: 'der', type: 'spki' })
  const algId = derTlv(0x30, Buffer.from([0x06, 0x03, 0x2b, 0x65, 0x70]))
  const cnAttr = derTlv(
    0x30,
    Buffer.concat([
      Buffer.from([0x06, 0x03, 0x55, 0x04, 0x03]),
      derTlv(0x0c, Buffer.from(commonName, 'utf8')),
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

const CA_PEM_A = createSelfSignedCaPem('TestCA-A')
const CA_PEM_B = createSelfSignedCaPem('TestCA-B')
const CA_PEM_C = createSelfSignedCaPem('TestCA-C')

describe('validateEmptyCertificateDirectory', () => {
  it('returns undefined when directory is empty or omitted', async () => {
    assert.equal(
      await validateEmptyCertificateDirectory(
        undefined,
        'SSL_CERT_DIR',
        'SSL_CERT_FILE',
      ),
      undefined,
    )
    assert.equal(
      await validateEmptyCertificateDirectory(
        '',
        'SSL_CERT_DIR',
        'SSL_CERT_FILE',
      ),
      undefined,
    )
  })

  it('throws when the directory cannot be read', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tce-dir-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const missing = path.join(dir, 'missing')

    await assert.rejects(
      validateEmptyCertificateDirectory(
        missing,
        'SSL_CERT_DIR',
        'SSL_CERT_FILE or NODE_EXTRA_CA_CERTS',
      ),
      {
        message:
          'SSL_CERT_DIR is unreadable or is not one directory; move public CA PEM certificates to SSL_CERT_FILE or NODE_EXTRA_CA_CERTS.',
      },
    )
  })

  it('accepts an empty directory and a safe disabled CA directory with README.md', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tce-dir-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const emptyDir = path.join(dir, 'empty')
    mkdirSync(emptyDir)
    assert.equal(
      await validateEmptyCertificateDirectory(
        emptyDir,
        'SSL_CERT_DIR',
        'SSL_CERT_FILE',
      ),
      emptyDir,
    )

    const disabledDir = path.join(dir, 'disabled')
    await ensureTlsTrustDisabledCaDirectory(disabledDir)
    assert.equal(
      await validateEmptyCertificateDirectory(
        disabledDir,
        'GIT_SSL_CAPATH',
        'GIT_SSL_CAINFO',
      ),
      disabledDir,
    )
  })

  it('throws when the directory contains extra files or an unsafe README.md', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tce-dir-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    writeFileSync(path.join(dir, 'extra.pem'), CA_PEM_A, 'utf8')
    await assert.rejects(
      validateEmptyCertificateDirectory(dir, 'SSL_CERT_DIR', 'SSL_CERT_FILE'),
      {
        message:
          'SSL_CERT_DIR contains extra trust roots; move public CA PEM certificates to SSL_CERT_FILE.',
      },
    )
  })
})

describe('withFilteredTlsChildEnv', () => {
  it('passes through directly when inside a PURL proxy TLS wrapper using process.env default', async t => {
    const previous = process.env['VOWEN_PURL_GUARD_ACTIVE_PNPM']
    process.env['VOWEN_PURL_GUARD_ACTIVE_PNPM'] = '1'
    t.after(() => {
      if (previous === undefined) {
        delete process.env['VOWEN_PURL_GUARD_ACTIVE_PNPM']
      } else {
        process.env['VOWEN_PURL_GUARD_ACTIVE_PNPM'] = previous
      }
    })

    const seen = await withFilteredTlsChildEnv(async env => env)
    assert.equal(seen, process.env)
  })

  it('builds filtered bundles from SSL_CERT_FILE, NODE_EXTRA_CA_CERTS, VPG_CA_CERT_PATH, tool CAs, and cargo trust', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tce-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const baseCa = path.join(dir, 'base.pem')
    const extraCa = path.join(dir, 'extra.pem')
    const proxyCa = path.join(dir, 'proxy.pem')
    const gitCa = path.join(dir, 'git.pem')
    const emptyDir = path.join(dir, 'empty')
    mkdirSync(emptyDir)
    writeFileSync(baseCa, CA_PEM_A, 'utf8')
    writeFileSync(extraCa, CA_PEM_B, 'utf8')
    writeFileSync(proxyCa, CA_PEM_C, 'utf8')
    writeFileSync(gitCa, CA_PEM_A, 'utf8')

    let capturedDir = ''
    const result = await withFilteredTlsChildEnv(
      async childEnv => {
        capturedDir = path.dirname(childEnv['SSL_CERT_FILE']!)
        assert.equal(existsSync(capturedDir), true)
        assert.match(
          childEnv['NODE_OPTIONS']!,
          /--max-old-space-size=512 --use-openssl-ca/,
        )
        assert.ok(childEnv['NODE_EXTRA_CA_CERTS'])
        assert.ok(childEnv['VPG_CA_CERT_PATH'])
        assert.ok(childEnv['CURL_CA_BUNDLE'])
        assert.ok(childEnv['GIT_PROXY_SSL_CAINFO'])
        assert.ok(childEnv['GIT_SSL_CAINFO'])
        assert.ok(childEnv['REQUESTS_CA_BUNDLE'])
        assert.ok(childEnv['CARGO_HTTP_CAINFO'])
        assert.equal(
          readFileSync(childEnv['GIT_SSL_CAINFO']!, 'utf8').includes(
            '-----BEGIN CERTIFICATE-----',
          ),
          true,
        )
        assert.equal(
          readFileSync(childEnv['NODE_EXTRA_CA_CERTS']!, 'utf8').includes(
            CA_PEM_C.trim(),
          ),
          true,
        )
        return 'ok'
      },
      {
        cargo: true,
        env: {
          SSL_CERT_FILE: baseCa,
          SSL_CERT_DIR: emptyDir,
          GIT_SSL_CAPATH: emptyDir,
          NODE_EXTRA_CA_CERTS: extraCa,
          VPG_CA_CERT_PATH: proxyCa,
          GIT_SSL_CAINFO: gitCa,
          NODE_OPTIONS: '--max-old-space-size=512',
        },
      },
    )

    assert.equal(result, 'ok')
    assert.equal(existsSync(capturedDir), false)
  })

  it('uses bundled/system defaults when SSL_CERT_FILE is absent, deletes empty extra vars, and skips empty roots', async () => {
    mockState.tlsCertificatesOverride = type =>
      type === 'bundled' ? [CA_PEM_A] : []
    try {
      const result = await withFilteredTlsChildEnv(
        async childEnv => {
          assert.equal(childEnv['NODE_EXTRA_CA_CERTS'], undefined)
          assert.equal(childEnv['VPG_CA_CERT_PATH'], undefined)
          assert.equal(childEnv['CARGO_HTTP_CAINFO'], undefined)
          assert.equal(childEnv['NODE_OPTIONS'], '--use-openssl-ca')
          assert.ok(childEnv['SSL_CERT_FILE'])
          return readFileSync(childEnv['SSL_CERT_FILE']!, 'utf8')
        },
        {
          env: {
            NODE_EXTRA_CA_CERTS: '',
            VPG_CA_CERT_PATH: '',
          },
        },
      )
      assert.equal(result.includes(CA_PEM_A.trim()), true)
    } finally {
      mockState.tlsCertificatesOverride = undefined
    }
  })

  it('keeps explicit CARGO_HTTP_CAINFO when cargo is enabled and tool bundle already exists', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tce-cargo-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const baseCa = path.join(dir, 'base.pem')
    const cargoCa = path.join(dir, 'cargo.pem')
    writeFileSync(baseCa, CA_PEM_A, 'utf8')
    writeFileSync(cargoCa, CA_PEM_B, 'utf8')

    await withFilteredTlsChildEnv(
      async childEnv => {
        assert.equal(
          path.basename(childEnv['CARGO_HTTP_CAINFO']!),
          'cargo-http-cainfo.pem',
        )
        assert.notEqual(
          childEnv['CARGO_HTTP_CAINFO'],
          childEnv['CURL_CA_BUNDLE'],
        )
      },
      {
        cargo: true,
        env: {
          SSL_CERT_FILE: baseCa,
          CARGO_HTTP_CAINFO: cargoCa,
        },
      },
    )
  })

  it('reports TLS policy conflicts to onFailure and swallows errors thrown by onFailure', async () => {
    const summaries: string[] = []
    await assert.rejects(
      withFilteredTlsChildEnv(async () => 'never', {
        env: {
          NODE_TLS_REJECT_UNAUTHORIZED: '0',
        },
        onFailure: summary => {
          summaries.push(summary)
        },
      }),
      {
        message:
          'TLS environment conflicts with the filtered CA policy: NODE_TLS_REJECT_UNAUTHORIZED=0.',
      },
    )
    assert.deepEqual(summaries, ['GitHub TLS trust: no configured sources.'])

    await assert.rejects(
      withFilteredTlsChildEnv(async () => 'never', {
        env: {
          NODE_OPTIONS: '--use-bundled-ca',
        },
        onFailure: () => {
          throw new Error('ignored callback failure')
        },
      }),
      /TLS environment conflicts with the filtered CA policy/,
    )
  })

  it('cleans up temp directory and reports configured sources on CA read errors', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tce-err-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const summaries: string[] = []
    await assert.rejects(
      withFilteredTlsChildEnv(async () => 'never', {
        env: {
          SSL_CERT_FILE: path.join(dir, 'missing.pem'),
        },
        onFailure: summary => {
          summaries.push(summary)
        },
      }),
      {
        message:
          'TLS trust input is unreadable; check the configured CA file permissions.',
      },
    )
    assert.deepEqual(summaries, ['GitHub TLS trust: SSL_CERT_FILE=reading.'])

    const subDir = path.join(dir, 'sub')
    mkdirSync(subDir)
    await assert.rejects(
      withFilteredTlsChildEnv(async () => 'never', {
        env: {
          SSL_CERT_FILE: subDir,
        },
      }),
      {
        message: 'TLS trust input must be a regular public PEM file.',
      },
    )

    const oversized = path.join(dir, 'oversized.pem')
    writeFileSync(oversized, Buffer.alloc(TLS_MAX_CA_BYTES + 1, 0x41))
    await assert.rejects(
      withFilteredTlsChildEnv(async () => 'never', {
        env: {
          SSL_CERT_FILE: oversized,
        },
      }),
      {
        message: 'TLS trust input exceeds the 4 MiB limit.',
      },
    )
  })
})
