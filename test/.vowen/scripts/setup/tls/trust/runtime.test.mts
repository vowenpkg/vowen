import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  chmodSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { CA_SOURCE_KEYS } from '../../../../../../.vowen/scripts/setup/tls/trust/bundles.mts'
import {
  applyRuntimeTlsTrust,
  reuseRuntimeTlsTrust,
  runtimeTlsTrustReady,
  TLS_RUNTIME_CA_KEY,
  TLS_RUNTIME_DIRECTORY_KEY,
} from '../../../../../../.vowen/scripts/setup/tls/trust/runtime.mts'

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

function createTestCaPem(commonName: string, serial = 1): string {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  const ed25519AlgId = derSequence([
    Buffer.from([0x06, 0x03, 0x2b, 0x65, 0x70]),
  ])
  const name = derSequence([
    derTag(
      0x31,
      derSequence([
        Buffer.from([0x06, 0x03, 0x55, 0x04, 0x03]),
        derTag(0x0c, Buffer.from(commonName, 'utf8')),
      ]),
    ),
  ])
  const validity = derSequence([
    derTag(0x17, Buffer.from('250101000000Z', 'ascii')),
    derTag(0x17, Buffer.from('350101000000Z', 'ascii')),
  ])
  const basicConstraints = derSequence([
    Buffer.from([0x06, 0x03, 0x55, 0x1d, 0x13]),
    Buffer.from([0x01, 0x01, 0xff]),
    derTag(0x04, Buffer.from([0x30, 0x03, 0x01, 0x01, 0xff])),
  ])
  const tbs = derSequence([
    derTag(0xa0, Buffer.from([0x02, 0x01, 0x02])),
    derTag(0x02, Buffer.from([serial])),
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
  return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`
}

function makeTempDir(
  t: { after: (fn: () => void) => void },
  prefix = 'vowen-tls-runtime-wrapper-',
): string {
  const dir = mkdtempSync(path.join(realpathSync(os.tmpdir()), prefix), {
    mode: 0o700,
  })
  chmodSync(dir, 0o700)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function createBundleFixture(dir: string, pem: string): Record<string, string> {
  const bundlePaths: Record<string, string> = {}
  for (const key of CA_SOURCE_KEYS) {
    const file = path.join(dir, `${key}.pem`)
    writeFileSync(file, pem, { mode: 0o600 })
    bundlePaths[key] = file
  }
  return bundlePaths
}

describe('tls-trust-runtime', () => {
  it('clears runtime keys when no active PURL proxy CA source is present', async t => {
    const dir = makeTempDir(t)
    const pem = createTestCaPem('PersistentCA', 1)
    const bundlePaths = createBundleFixture(dir, pem)

    const result = await applyRuntimeTlsTrust({ CUSTOM: 'keep' }, bundlePaths)
    assert.equal(result['CUSTOM'], 'keep')
    assert.equal(result[TLS_RUNTIME_DIRECTORY_KEY], '')
    assert.equal(result[TLS_RUNTIME_CA_KEY], '')
    for (const key of CA_SOURCE_KEYS) {
      assert.equal(result[key], bundlePaths[key])
    }
    assert.equal(await runtimeTlsTrustReady(result, bundlePaths), true)
    assert.equal(await reuseRuntimeTlsTrust(result, bundlePaths), undefined)
  })

  it('rejects explicit caSource outside PURL proxy wrapper and missing runtime CA sources', async t => {
    const dir = makeTempDir(t)
    const pem = createTestCaPem('CA', 2)
    const bundlePaths = createBundleFixture(dir, pem)
    const caFile = path.join(dir, 'proxy-ca.pem')
    writeFileSync(caFile, pem, { mode: 0o600 })

    await assert.rejects(
      () => applyRuntimeTlsTrust({}, bundlePaths, { caSource: caFile }),
      /Explicit runtime CA source requires an active PURL Guard/u,
    )

    await assert.rejects(
      () =>
        applyRuntimeTlsTrust(
          { [TLS_RUNTIME_DIRECTORY_KEY]: path.join(dir, 'active') },
          bundlePaths,
        ),
      /Active TLS runtime has no PURL Guard CA source/u,
    )

    await assert.rejects(
      () =>
        applyRuntimeTlsTrust(
          { VOWEN_PURL_GUARD_ACTIVE_PNPM: '1' },
          bundlePaths,
        ),
      /Vowen PURL Guard runtime CA is missing/u,
    )
  })

  it('creates and reuses runtime trust via explicit caSource, runtime env, NODE_EXTRA_CA_CERTS, and VPG_CA_CERT_PATH', async t => {
    const dir = makeTempDir(t)
    const persistentPem = createTestCaPem('PersistentCA', 3)
    const proxyPem = createTestCaPem('ProxyCA', 4)
    const bundlePaths = createBundleFixture(dir, persistentPem)
    const proxyCa = path.join(dir, 'proxy-ca.pem')
    writeFileSync(proxyCa, proxyPem, { mode: 0o600 })

    // 1. Explicit caSource inside active PURL proxy wrapper
    const explicitEnv = await applyRuntimeTlsTrust(
      { VOWEN_PURL_GUARD_ACTIVE_PNPM: '1' },
      bundlePaths,
      { caSource: proxyCa },
    )
    t.after(() =>
      rmSync(explicitEnv[TLS_RUNTIME_DIRECTORY_KEY]!, {
        recursive: true,
        force: true,
      }),
    )
    assert.equal(explicitEnv[TLS_RUNTIME_CA_KEY], proxyCa)
    assert.equal(await runtimeTlsTrustReady(explicitEnv, bundlePaths), true)
    const reused = await reuseRuntimeTlsTrust(explicitEnv, bundlePaths)
    assert.ok(reused)
    assert.equal(
      reused[TLS_RUNTIME_DIRECTORY_KEY],
      explicitEnv[TLS_RUNTIME_DIRECTORY_KEY],
    )

    // 2. Existing runtime directory + runtime CA source in env
    const fromRuntimeEnv = await applyRuntimeTlsTrust(
      {
        [TLS_RUNTIME_DIRECTORY_KEY]: explicitEnv[TLS_RUNTIME_DIRECTORY_KEY],
        [TLS_RUNTIME_CA_KEY]: proxyCa,
      },
      bundlePaths,
    )
    t.after(() =>
      rmSync(fromRuntimeEnv[TLS_RUNTIME_DIRECTORY_KEY]!, {
        recursive: true,
        force: true,
      }),
    )
    assert.equal(fromRuntimeEnv[TLS_RUNTIME_CA_KEY], proxyCa)
    assert.equal(await runtimeTlsTrustReady(fromRuntimeEnv, bundlePaths), true)

    // 3. Active wrapper with NODE_EXTRA_CA_CERTS differing from persistent & bundlePaths
    const fromExtraCa = await applyRuntimeTlsTrust(
      {
        VOWEN_PURL_GUARD_ACTIVE_CARGO: '1',
        VOWEN_TLS_TRUST_INPUTS_VERSION: '1',
        VOWEN_TLS_TRUST_INPUT_SSL_CERT_FILE: '~',
        VOWEN_TLS_TRUST_INPUT_NODE_EXTRA_CA_CERTS: '~',
        VOWEN_TLS_TRUST_INPUT_GIT_SSL_CAINFO: '~',
        VOWEN_TLS_TRUST_INPUT_CURL_CA_BUNDLE: '~',
        VOWEN_TLS_TRUST_INPUT_REQUESTS_CA_BUNDLE: '~',
        VOWEN_TLS_TRUST_INPUT_CARGO_HTTP_CAINFO: '~',
        VOWEN_TLS_TRUST_INPUT_PIP_CERT: '~',
        VOWEN_TLS_TRUST_INPUT_npm_config_cafile: '~',
        VOWEN_TLS_TRUST_INPUT_YARN_HTTPS_CA_FILE_PATH: '~',
        VOWEN_TLS_TRUST_INPUT_SSL_CERT_DIR: '~',
        VOWEN_TLS_TRUST_INPUT_GIT_SSL_CAPATH: '~',
        VOWEN_TLS_TRUST_INPUT_VPG_CA_CERT_PATH: '~',
        NODE_EXTRA_CA_CERTS: proxyCa,
      },
      bundlePaths,
    )
    t.after(() =>
      rmSync(fromExtraCa[TLS_RUNTIME_DIRECTORY_KEY]!, {
        recursive: true,
        force: true,
      }),
    )
    assert.equal(fromExtraCa[TLS_RUNTIME_CA_KEY], proxyCa)

    // 4. VPG_CA_CERT_PATH differing from persistent snapshot
    const fromProxyCaEnv = await applyRuntimeTlsTrust(
      {
        VOWEN_TLS_TRUST_INPUTS_VERSION: '1',
        VOWEN_TLS_TRUST_INPUT_SSL_CERT_FILE: '~',
        VOWEN_TLS_TRUST_INPUT_NODE_EXTRA_CA_CERTS: '~',
        VOWEN_TLS_TRUST_INPUT_GIT_SSL_CAINFO: '~',
        VOWEN_TLS_TRUST_INPUT_CURL_CA_BUNDLE: '~',
        VOWEN_TLS_TRUST_INPUT_REQUESTS_CA_BUNDLE: '~',
        VOWEN_TLS_TRUST_INPUT_CARGO_HTTP_CAINFO: '~',
        VOWEN_TLS_TRUST_INPUT_PIP_CERT: '~',
        VOWEN_TLS_TRUST_INPUT_npm_config_cafile: '~',
        VOWEN_TLS_TRUST_INPUT_YARN_HTTPS_CA_FILE_PATH: '~',
        VOWEN_TLS_TRUST_INPUT_SSL_CERT_DIR: '~',
        VOWEN_TLS_TRUST_INPUT_GIT_SSL_CAPATH: '~',
        VOWEN_TLS_TRUST_INPUT_VPG_CA_CERT_PATH: '~',
        VPG_CA_CERT_PATH: proxyCa,
      },
      bundlePaths,
    )
    t.after(() =>
      rmSync(fromProxyCaEnv[TLS_RUNTIME_DIRECTORY_KEY]!, {
        recursive: true,
        force: true,
      }),
    )
    assert.equal(fromProxyCaEnv[TLS_RUNTIME_CA_KEY], proxyCa)
  })
})
