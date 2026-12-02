import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'

import {
  TLS_CA_SOURCE_KEYS,
  TLS_MAX_CA_BYTES,
  getTlsTrustBundlePath,
  getTlsTrustDisabledCaDirectoryPath,
} from '../../../../../../.vowen/scripts/paths/tls-trust.mts'
import type { TlsPlatformEnvironment } from '../../../../../../.vowen/scripts/process/tls-platform-roots.mts'
import type { TlsTrustState } from '../../../../../../.vowen/scripts/setup/tls/trust/bundles.mts'

interface BundlesMockState {
  filterOverride?:
    | ((
        body: string,
        options?: { requireNonEmpty?: boolean; skipNonCa?: boolean },
      ) => {
        certificates: string[]
        pem: string
        rejectedFingerprints: string[]
      })
    | undefined
  platformCalls: Array<{
    environment?: TlsPlatformEnvironment | undefined
    kind: 'bundled' | 'system'
  }>
  platformRoots: Record<'bundled' | 'system', string>
}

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

function createSelfSignedCaPem(cn: string): string {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
  const spki = publicKey.export({ format: 'der', type: 'spki' })
  const algId = derTlv(0x30, Buffer.from([0x06, 0x03, 0x2b, 0x65, 0x70]))
  const cnAttr = derTlv(
    0x30,
    Buffer.concat([
      Buffer.from([0x06, 0x03, 0x55, 0x04, 0x03]),
      derTlv(0x0c, Buffer.from(cn, 'utf8')),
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
    .match(/.{1,64}/gu)!
    .join('\n')
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`
}

const CA_PRIMARY = createSelfSignedCaPem('PrimaryCA')
const CA_PROXY = createSelfSignedCaPem('ProxyCA')
const CA_EXTRA = createSelfSignedCaPem('ExtraCA')
const CA_BUNDLED = createSelfSignedCaPem('BundledCA')
const CA_SYSTEM = createSelfSignedCaPem('SystemCA')

const MOCK_KEY = Symbol.for('vowen.test.tlsTrustBundlesMocks')
const mockState: BundlesMockState = {
  platformCalls: [],
  platformRoots: { bundled: CA_BUNDLED, system: CA_SYSTEM },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const realPlatformRootsUrl = new URL(
  '../../../../../../.vowen/scripts/process/tls-platform-roots.mts',
  import.meta.url,
).href
const realPolicyUrl = new URL(
  '../../../../../../.vowen/scripts/process/tls-policy.mts',
  import.meta.url,
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:bundles-platform-roots') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(realPlatformRootsUrl)}
          const state = globalThis[Symbol.for('vowen.test.tlsTrustBundlesMocks')]
          export async function readTlsPlatformRoots(kind, options = {}) {
            state.platformCalls.push({ kind, environment: options.environment })
            return state.platformRoots[kind]
          }
        `,
      }
    }
    if (url === 'mock:bundles-tls-policy') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realPolicy from ${JSON.stringify(realPolicyUrl)}
          export * from ${JSON.stringify(realPolicyUrl)}
          const state = globalThis[Symbol.for('vowen.test.tlsTrustBundlesMocks')]
          export function filterTlsCertificates(body, options) {
            if (state.filterOverride) {
              return state.filterOverride(body, options)
            }
            return realPolicy.filterTlsCertificates(body, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/setup/tls/trust/bundles.mts')
    ) {
      if (specifier === '../../../process/tls-platform-roots.mts') {
        return { shortCircuit: true, url: 'mock:bundles-platform-roots' }
      }
      if (specifier === '../../../process/tls-policy.mts') {
        return { shortCircuit: true, url: 'mock:bundles-tls-policy' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { CA_SOURCE_KEYS, buildTlsBundles, readTlsTrustFile } =
  await import('../../../../../../.vowen/scripts/setup/tls/trust/bundles.mts')

afterEach(() => {
  mockState.filterOverride = undefined
  mockState.platformCalls.length = 0
  mockState.platformRoots = { bundled: CA_BUNDLED, system: CA_SYSTEM }
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('tls-trust-bundles', () => {
  it('exposes CA_SOURCE_KEYS matching TLS_CA_SOURCE_KEYS', () => {
    assert.deepEqual(CA_SOURCE_KEYS, TLS_CA_SOURCE_KEYS)
  })

  it('readTlsTrustFile reads valid files and enforces optional, type, and size limits', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tls-read-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const caFile = path.join(dir, 'ca.pem')
    writeFileSync(caFile, CA_PRIMARY, 'utf8')
    assert.equal(await readTlsTrustFile(caFile), CA_PRIMARY)

    const missing = path.join(dir, 'missing.pem')
    assert.equal(await readTlsTrustFile(missing, { optional: true }), undefined)
    await assert.rejects(
      () => readTlsTrustFile(missing),
      /TLS trust source is unreadable/u,
    )

    // Non-ENOENT error (parent is a file -> ENOTDIR) still throws even when optional.
    await assert.rejects(
      () =>
        readTlsTrustFile(path.join(caFile, 'nested.pem'), { optional: true }),
      /TLS trust source is unreadable/u,
    )

    await assert.rejects(
      () => readTlsTrustFile(dir),
      /TLS trust source is not a regular file/u,
    )

    const huge = path.join(dir, 'huge.pem')
    writeFileSync(huge, '', 'utf8')
    truncateSync(huge, TLS_MAX_CA_BYTES + 1)
    await assert.rejects(
      () => readTlsTrustFile(huge),
      /TLS trust source exceeds 4 MiB/u,
    )
  })

  it('buildTlsBundles merges VPG_CA_CERT_PATH, explicit inputs, and saved state metadata', async t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-tls-build-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))

    const trustDirectory = path.join(root, 'trust')
    mkdirSync(trustDirectory, { mode: 0o700 })
    const sslFile = path.join(root, 'ssl.pem')
    const proxyFile = path.join(root, 'proxy.pem')
    const extraFile = path.join(root, 'extra.pem')
    writeFileSync(sslFile, CA_PRIMARY, 'utf8')
    writeFileSync(proxyFile, CA_PROXY, 'utf8')
    writeFileSync(extraFile, CA_EXTRA, 'utf8')

    const result = await buildTlsBundles({
      env: {
        NODE_EXTRA_CA_CERTS: extraFile,
        SSL_CERT_FILE: sslFile,
        VPG_CA_CERT_PATH: proxyFile,
      },
      homeDir: root,
      state: undefined,
      trustDirectory,
    })

    assert.equal(
      result.bundlePaths['SSL_CERT_FILE'],
      getTlsTrustBundlePath(trustDirectory, 'SSL_CERT_FILE'),
    )
    assert.ok(result.bundles['SSL_CERT_FILE']!.includes(CA_PRIMARY.trim()))
    assert.ok(result.bundles['SSL_CERT_FILE']!.includes(CA_PROXY.trim()))
    assert.ok(result.bundles['NODE_EXTRA_CA_CERTS']!.includes(CA_EXTRA.trim()))
    assert.ok(result.bundles['NODE_EXTRA_CA_CERTS']!.includes(CA_PROXY.trim()))
    assert.ok(result.bundles['GIT_SSL_CAINFO']!.includes(CA_PRIMARY.trim()))
    assert.deepEqual(
      result.sources.map(source => source.name),
      ['VPG_CA_CERT_PATH', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS'],
    )

    // Rebuilding when env points to managed bundle paths uses saved state sources.
    const savedState: TlsTrustState = {
      version: 2,
      bundlePaths: result.bundlePaths,
      emptyDirectoryPath: getTlsTrustDisabledCaDirectoryPath(trustDirectory),
      sources: result.sources,
    }
    const rebuilt = await buildTlsBundles({
      env: {
        ...result.bundlePaths,
        VPG_CA_CERT_PATH: proxyFile,
      },
      homeDir: root,
      state: savedState,
      trustDirectory,
    })
    assert.deepEqual(rebuilt.bundles, result.bundles)

    // Env pointing inside trustDirectory without matching state metadata throws.
    const rogueManaged = path.join(trustDirectory, 'rogue.pem')
    await assert.rejects(
      () =>
        buildTlsBundles({
          env: { SSL_CERT_FILE: rogueManaged },
          homeDir: root,
          state: undefined,
          trustDirectory,
        }),
      /Managed TLS output has no valid source metadata/u,
    )
  })

  it('buildTlsBundles loads platform roots and deduplicates rejected fingerprints', async t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-tls-platform-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))

    const trustDirectory = path.join(root, 'trust')
    mkdirSync(trustDirectory, { mode: 0o700 })

    // First run without state captures platform environment from env.
    const first = await buildTlsBundles({
      env: { SSL_CERT_DIR: '/custom/certs' },
      homeDir: root,
      state: undefined,
      trustDirectory,
    })
    assert.equal(mockState.platformCalls.length, 2)
    assert.equal(mockState.platformCalls[0]!.kind, 'bundled')
    assert.equal(mockState.platformCalls[0]!.environment, undefined)
    assert.equal(mockState.platformCalls[1]!.kind, 'system')
    assert.deepEqual(mockState.platformCalls[1]!.environment, {
      SSL_CERT_DIR: '/custom/certs',
      SSL_CERT_FILE: null,
    })
    assert.ok(first.bundles['SSL_CERT_FILE']!.includes(CA_BUNDLED.trim()))
    assert.ok(first.bundles['SSL_CERT_FILE']!.includes(CA_SYSTEM.trim()))

    // Second run with state reuses saved system environment and deduplicates rejected fingerprints.
    mockState.platformCalls.length = 0
    mockState.platformRoots = { bundled: '', system: CA_SYSTEM }
    mockState.filterOverride = body => ({
      certificates: body ? [CA_SYSTEM.trim()] : [],
      pem: body ? CA_SYSTEM : '',
      rejectedFingerprints: body ? ['deadbeef'] : [],
    })
    const savedEnvironment: TlsPlatformEnvironment = {
      SSL_CERT_DIR: '/saved/dir',
      SSL_CERT_FILE: '/saved/file.pem',
    }
    const second = await buildTlsBundles({
      env: {},
      homeDir: root,
      state: {
        version: 2,
        bundlePaths: first.bundlePaths,
        emptyDirectoryPath: getTlsTrustDisabledCaDirectoryPath(trustDirectory),
        sources: [
          {
            kind: 'node-ca',
            name: 'system',
            environment: savedEnvironment,
            sha256: 'abc',
          },
        ],
      },
      trustDirectory,
    })
    assert.deepEqual(mockState.platformCalls[1]!.environment, savedEnvironment)
    assert.deepEqual(second.rejected, ['deadbeef'])
  })
})
