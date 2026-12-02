import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  DISTRUSTED_CA_SPKI_SHA256,
  filterTlsCertificates,
} from '../../../../../../.vowen/scripts/process/tls-policy.mts'
import { CA_SOURCE_KEYS } from '../../../../../../.vowen/scripts/setup/tls/trust/bundles.mts'
import {
  createRuntimeTlsTrust,
  reuseRuntimeTlsTrust,
  runtimeTlsTrustReady,
  TLS_RUNTIME_CA_KEY,
  TLS_RUNTIME_DIRECTORY_KEY,
  tlsTrustBundleMatches,
  validatePurlGuardTlsInputBundles,
} from '../../../../../../.vowen/scripts/setup/tls/trust/runtime-bundles.mts'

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

function createTestCaPem(
  commonName: string,
  serial = 1,
): { pem: string; spkiSha256: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  const spkiSha256 = crypto.createHash('sha256').update(spki).digest('hex')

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
  return {
    pem: `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----`,
    spkiSha256,
  }
}

function makeTempDir(
  t: { after: (fn: () => void) => void },
  prefix = 'vowen-tls-runtime-test-',
): string {
  const dir = mkdtempSync(path.join(realpathSync(os.tmpdir()), prefix), {
    mode: 0o700,
  })
  chmodSync(dir, 0o700)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function mockDistrustedSpki(
  t: {
    mock: {
      method: (
        obj: object,
        name: string,
        fn: (algorithm: string) => unknown,
      ) => unknown
    }
  },
  targetSpkiSha256: string,
): void {
  const realCreateHash = crypto.createHash.bind(crypto)
  const distrustedDigest = DISTRUSTED_CA_SPKI_SHA256[0]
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
            targetSpkiSha256
        ) {
          return distrustedDigest
        }
        return actual
      },
    }
  })
}

function createPersistentBundleFixture(
  dir: string,
  caPem: string,
): { bundlePaths: Record<string, string>; persistentCaFile: string } {
  const persistentCaFile = path.join(dir, 'persistent-ca.pem')
  writeFileSync(persistentCaFile, `${caPem}\n`, { mode: 0o600 })
  const bundlePaths: Record<string, string> = {}
  for (const key of CA_SOURCE_KEYS) {
    const file = path.join(dir, `${key}.pem`)
    writeFileSync(file, `${caPem}\n`, { mode: 0o600 })
    bundlePaths[key] = file
  }
  return { bundlePaths, persistentCaFile }
}

describe('tlsTrustBundleMatches', () => {
  it('verifies file type, private permissions, certificate matching, and distrusted keys', async t => {
    const dir = makeTempDir(t)
    const ca1 = createTestCaPem('Bundle CA 1', 1)
    const ca2 = createTestCaPem('Bundle CA 2', 2)
    const ca3 = createTestCaPem('Bundle CA 3', 3)

    const bundleFile = path.join(dir, 'bundle.pem')
    writeFileSync(bundleFile, `${ca2.pem}\n${ca1.pem}\n${ca1.pem}\n`, {
      mode: 0o600,
    })

    assert.equal(
      await tlsTrustBundleMatches(bundleFile, `${ca1.pem}\n${ca2.pem}`),
      true,
    )
    assert.equal(await tlsTrustBundleMatches(bundleFile, ca1.pem), false)
    assert.equal(
      await tlsTrustBundleMatches(bundleFile, `${ca1.pem}\n${ca3.pem}`),
      false,
    )
    assert.equal(
      await tlsTrustBundleMatches(path.join(dir, 'missing.pem'), ca1.pem),
      false,
    )

    const subDir = path.join(dir, 'subdir')
    mkdirSync(subDir, { mode: 0o700 })
    assert.equal(await tlsTrustBundleMatches(subDir, ca1.pem), false)

    const linkFile = path.join(dir, 'link.pem')
    symlinkSync(bundleFile, linkFile)
    assert.equal(
      await tlsTrustBundleMatches(linkFile, `${ca1.pem}\n${ca2.pem}`),
      false,
    )

    chmodSync(bundleFile, 0o644)
    assert.equal(
      await tlsTrustBundleMatches(bundleFile, `${ca1.pem}\n${ca2.pem}`),
      false,
    )

    chmodSync(bundleFile, 0o600)
    mockDistrustedSpki(t, ca2.spkiSha256)
    assert.equal(await tlsTrustBundleMatches(bundleFile, ca1.pem), false)
  })
})

describe('validatePurlGuardTlsInputBundles', () => {
  it('accepts valid reference and matching overlay bundle paths', async t => {
    const dir = makeTempDir(t)
    const persistentCa = createTestCaPem('Persistent CA', 1)
    const proxyCa = createTestCaPem('Proxy CA', 2)
    const { bundlePaths } = createPersistentBundleFixture(dir, persistentCa.pem)

    const caSource = path.join(dir, 'proxy-ca.pem')
    writeFileSync(caSource, `${proxyCa.pem}\n`, { mode: 0o600 })

    const refBundle = path.join(dir, 'purl-guard-ca-bundle.pem')
    writeFileSync(refBundle, `${persistentCa.pem}\n${proxyCa.pem}\n`, {
      mode: 0o600,
    })

    const altGitBundle = path.join(dir, 'purl-guard-git.pem')
    writeFileSync(altGitBundle, `${proxyCa.pem}\n${persistentCa.pem}\n`, {
      mode: 0o600,
    })

    const runtimeBundlePaths = {
      CURL_CA_BUNDLE: path.join(dir, 'runtime-curl.pem'),
    }

    await validatePurlGuardTlsInputBundles(
      {
        SSL_CERT_FILE: refBundle,
        GIT_SSL_CAINFO: altGitBundle,
        CURL_CA_BUNDLE: runtimeBundlePaths.CURL_CA_BUNDLE,
        REQUESTS_CA_BUNDLE: bundlePaths['REQUESTS_CA_BUNDLE'],
      },
      bundlePaths,
      caSource,
      runtimeBundlePaths,
    )
  })

  it('rejects missing, aliased, unsafe, mismatched, and distrusted reference or secondary bundles', async t => {
    const dir = makeTempDir(t)
    const persistentCa = createTestCaPem('Persistent CA', 1)
    const proxyCa = createTestCaPem('Proxy CA', 2)
    const otherCa = createTestCaPem('Other CA', 3)
    const { bundlePaths } = createPersistentBundleFixture(dir, persistentCa.pem)

    const caSource = path.join(dir, 'proxy-ca.pem')
    writeFileSync(caSource, `${proxyCa.pem}\n`, { mode: 0o600 })
    const runtimeBundlePaths = {
      SSL_CERT_FILE: path.join(dir, 'runtime-ssl.pem'),
    }

    await assert.rejects(
      validatePurlGuardTlsInputBundles({}, bundlePaths, caSource),
      /does not match its filtered source/,
    )
    await assert.rejects(
      validatePurlGuardTlsInputBundles(
        { SSL_CERT_FILE: caSource },
        bundlePaths,
        caSource,
      ),
      /does not match its filtered source/,
    )
    await assert.rejects(
      validatePurlGuardTlsInputBundles(
        { SSL_CERT_FILE: bundlePaths['SSL_CERT_FILE'] },
        bundlePaths,
        caSource,
      ),
      /does not match its filtered source/,
    )
    await assert.rejects(
      validatePurlGuardTlsInputBundles(
        { SSL_CERT_FILE: runtimeBundlePaths.SSL_CERT_FILE },
        bundlePaths,
        caSource,
        runtimeBundlePaths,
      ),
      /does not match its filtered source/,
    )

    const subDir = path.join(dir, 'not-a-file')
    mkdirSync(subDir, { mode: 0o700 })
    await assert.rejects(
      validatePurlGuardTlsInputBundles(
        { SSL_CERT_FILE: subDir },
        bundlePaths,
        caSource,
      ),
      /unsafe permissions or type/,
    )

    const refBundle = path.join(dir, 'ref.pem')
    writeFileSync(refBundle, `${persistentCa.pem}\n${proxyCa.pem}\n`, {
      mode: 0o600,
    })
    const refLink = path.join(dir, 'ref-link.pem')
    symlinkSync(refBundle, refLink)
    await assert.rejects(
      validatePurlGuardTlsInputBundles(
        { SSL_CERT_FILE: refLink },
        bundlePaths,
        caSource,
      ),
      /unsafe permissions or type/,
    )

    chmodSync(refBundle, 0o620)
    await assert.rejects(
      validatePurlGuardTlsInputBundles(
        { SSL_CERT_FILE: refBundle },
        bundlePaths,
        caSource,
      ),
      /unsafe permissions or type/,
    )
    chmodSync(refBundle, 0o600)

    const refWithoutProxyCa = path.join(dir, 'ref-no-proxy.pem')
    writeFileSync(refWithoutProxyCa, `${persistentCa.pem}\n`, { mode: 0o600 })
    await assert.rejects(
      validatePurlGuardTlsInputBundles(
        { SSL_CERT_FILE: refWithoutProxyCa },
        bundlePaths,
        caSource,
      ),
      /does not contain its allowed source/,
    )

    const multiCaSource = path.join(dir, 'multi-ca-source.pem')
    writeFileSync(multiCaSource, `${proxyCa.pem}\n${otherCa.pem}\n`, {
      mode: 0o600,
    })
    await assert.rejects(
      validatePurlGuardTlsInputBundles(
        { SSL_CERT_FILE: refBundle },
        bundlePaths,
        multiCaSource,
      ),
      /does not contain its allowed source/,
    )

    const badSecondary = path.join(dir, 'bad-git.pem')
    writeFileSync(badSecondary, `${otherCa.pem}\n`, { mode: 0o600 })
    await assert.rejects(
      validatePurlGuardTlsInputBundles(
        { SSL_CERT_FILE: refBundle, GIT_SSL_CAINFO: badSecondary },
        bundlePaths,
        caSource,
      ),
      /GIT_SSL_CAINFO bundle does not match/,
    )

    writeFileSync(badSecondary, `${persistentCa.pem}\n${proxyCa.pem}\n`, {
      mode: 0o600,
    })
    chmodSync(badSecondary, 0o620)
    await assert.rejects(
      validatePurlGuardTlsInputBundles(
        { SSL_CERT_FILE: refBundle, GIT_SSL_CAINFO: badSecondary },
        bundlePaths,
        caSource,
      ),
      /GIT_SSL_CAINFO bundle does not match/,
    )

    await assert.rejects(
      validatePurlGuardTlsInputBundles(
        {
          SSL_CERT_FILE: refBundle,
          GIT_SSL_CAINFO: path.join(dir, 'missing-git.pem'),
        },
        bundlePaths,
        caSource,
      ),
      /GIT_SSL_CAINFO bundle does not match/,
    )
  })
})

describe('createRuntimeTlsTrust, runtimeTlsTrustReady, and reuseRuntimeTlsTrust', () => {
  it('creates, validates readiness, reuses, and cleans up runtime TLS trust bundles', async t => {
    const rootDir = makeTempDir(t)
    const persistentCa = createTestCaPem('Persistent CA', 1)
    const proxyCa = createTestCaPem('Proxy CA', 2)
    const { bundlePaths } = createPersistentBundleFixture(
      rootDir,
      persistentCa.pem,
    )
    const caSource = path.join(rootDir, 'proxy-ca.pem')
    writeFileSync(caSource, `${proxyCa.pem}\n`, { mode: 0o600 })

    // Not ready when directory is absent and env misses bundle keys or sets runtime CA key.
    assert.equal(await runtimeTlsTrustReady({}, bundlePaths), false)
    assert.equal(
      await runtimeTlsTrustReady(
        { ...bundlePaths, [TLS_RUNTIME_CA_KEY]: caSource },
        bundlePaths,
      ),
      false,
    )
    assert.equal(await runtimeTlsTrustReady(bundlePaths, bundlePaths), true)
    assert.equal(await reuseRuntimeTlsTrust({}, bundlePaths), undefined)

    // Create with explicit directoryRoot.
    const runtimeEnv = await createRuntimeTlsTrust(
      { EXISTING_VAR: 'keep' },
      bundlePaths,
      caSource,
      { directoryRoot: rootDir },
    )
    assert.equal(runtimeEnv['EXISTING_VAR'], 'keep')
    assert.equal(runtimeEnv[TLS_RUNTIME_CA_KEY], caSource)
    const runtimeDir = runtimeEnv[TLS_RUNTIME_DIRECTORY_KEY]!
    assert.equal(path.dirname(runtimeDir), rootDir)

    const sslBundleContent = readFileSync(runtimeEnv['SSL_CERT_FILE']!, 'utf8')
    const filtered = filterTlsCertificates(sslBundleContent)
    assert.equal(filtered.certificates.length, 2)

    assert.equal(
      await runtimeTlsTrustReady(runtimeEnv, bundlePaths, {
        allowedDirectoryRoot: rootDir,
      }),
      true,
    )

    const reused = await reuseRuntimeTlsTrust(runtimeEnv, bundlePaths, {
      allowedDirectoryRoot: rootDir,
    })
    assert.ok(reused)
    assert.equal(reused['SSL_CERT_FILE'], runtimeEnv['SSL_CERT_FILE'])

    // Create with default directoryRoot (os.tmpdir()).
    const defaultRootEnv = await createRuntimeTlsTrust(
      {},
      bundlePaths,
      caSource,
    )
    t.after(() =>
      rmSync(defaultRootEnv[TLS_RUNTIME_DIRECTORY_KEY]!, {
        recursive: true,
        force: true,
      }),
    )
    assert.equal(await runtimeTlsTrustReady(defaultRootEnv, bundlePaths), true)
  })

  it('cleans up temporary runtime directory and rethrows on invalid caSource', async t => {
    const rootDir = makeTempDir(t)
    const persistentCa = createTestCaPem('Persistent CA', 1)
    const proxyCa1 = createTestCaPem('Proxy CA 1', 2)
    const proxyCa2 = createTestCaPem('Proxy CA 2', 3)
    const { bundlePaths } = createPersistentBundleFixture(
      rootDir,
      persistentCa.pem,
    )
    const multiCaSource = path.join(rootDir, 'multi-ca.pem')
    writeFileSync(multiCaSource, `${proxyCa1.pem}\n${proxyCa2.pem}\n`, {
      mode: 0o600,
    })

    await assert.rejects(
      createRuntimeTlsTrust({}, bundlePaths, multiCaSource, {
        directoryRoot: rootDir,
      }),
      /must contain one allowed CA certificate/,
    )
  })

  it('rejects reuse when directory, root, CA source, or bundles are unsafe or mismatched', async t => {
    const rootDir = makeTempDir(t)
    const otherRoot = makeTempDir(t)
    const persistentCa = createTestCaPem('Persistent CA', 1)
    const proxyCa = createTestCaPem('Proxy CA', 2)
    const { bundlePaths } = createPersistentBundleFixture(
      rootDir,
      persistentCa.pem,
    )
    const caSource = path.join(rootDir, 'proxy-ca.pem')
    writeFileSync(caSource, `${proxyCa.pem}\n`, { mode: 0o600 })

    const runtimeEnv = await createRuntimeTlsTrust({}, bundlePaths, caSource, {
      directoryRoot: rootDir,
    })
    const runtimeDir = runtimeEnv[TLS_RUNTIME_DIRECTORY_KEY]!

    // Missing runtime directory
    assert.equal(
      await reuseRuntimeTlsTrust(
        {
          ...runtimeEnv,
          [TLS_RUNTIME_DIRECTORY_KEY]: path.join(rootDir, 'nope'),
        },
        bundlePaths,
      ),
      undefined,
    )

    // Missing CA source key
    const noCaEnv = { ...runtimeEnv }
    delete noCaEnv[TLS_RUNTIME_CA_KEY]
    assert.equal(await reuseRuntimeTlsTrust(noCaEnv, bundlePaths), undefined)

    // Invalid CA source file
    assert.equal(
      await reuseRuntimeTlsTrust(
        {
          ...runtimeEnv,
          [TLS_RUNTIME_CA_KEY]: path.join(rootDir, 'missing.pem'),
        },
        bundlePaths,
      ),
      undefined,
    )

    // Symlink runtime directory
    const linkDir = path.join(rootDir, 'runtime-link')
    symlinkSync(runtimeDir, linkDir)
    assert.equal(
      await reuseRuntimeTlsTrust(
        { ...runtimeEnv, [TLS_RUNTIME_DIRECTORY_KEY]: linkDir },
        bundlePaths,
      ),
      undefined,
    )

    // Wrong allowedDirectoryRoot parent
    assert.equal(
      await reuseRuntimeTlsTrust(runtimeEnv, bundlePaths, {
        allowedDirectoryRoot: otherRoot,
      }),
      undefined,
    )

    // Non-private allowedDirectoryRoot
    chmodSync(rootDir, 0o755)
    assert.equal(
      await reuseRuntimeTlsTrust(runtimeEnv, bundlePaths, {
        allowedDirectoryRoot: rootDir,
      }),
      undefined,
    )
    chmodSync(rootDir, 0o700)

    // Non-private runtime directory
    chmodSync(runtimeDir, 0o755)
    assert.equal(await reuseRuntimeTlsTrust(runtimeEnv, bundlePaths), undefined)
    chmodSync(runtimeDir, 0o700)

    // Env bundle mismatch
    assert.equal(
      await reuseRuntimeTlsTrust(
        { ...runtimeEnv, GIT_SSL_CAINFO: bundlePaths['GIT_SSL_CAINFO'] },
        bundlePaths,
      ),
      undefined,
    )

    // Modified bundle file contents
    const savedCurl = readFileSync(runtimeEnv['CURL_CA_BUNDLE']!, 'utf8')
    writeFileSync(runtimeEnv['CURL_CA_BUNDLE']!, `${persistentCa.pem}\n`, {
      mode: 0o600,
    })
    assert.equal(await reuseRuntimeTlsTrust(runtimeEnv, bundlePaths), undefined)
    writeFileSync(runtimeEnv['CURL_CA_BUNDLE']!, savedCurl, { mode: 0o600 })

    // Non-private bundle file permissions
    chmodSync(runtimeEnv['CURL_CA_BUNDLE']!, 0o644)
    assert.equal(await reuseRuntimeTlsTrust(runtimeEnv, bundlePaths), undefined)
    chmodSync(runtimeEnv['CURL_CA_BUNDLE']!, 0o600)
  })

  it('validates and reuses PURL proxy overlay environments when allowPurlGuardOverlay is enabled', async t => {
    const rootDir = makeTempDir(t)
    const persistentCa = createTestCaPem('Persistent CA', 1)
    const proxyCa = createTestCaPem('Proxy CA', 2)
    const { bundlePaths } = createPersistentBundleFixture(
      rootDir,
      persistentCa.pem,
    )
    const caSource = path.join(rootDir, 'proxy-ca.pem')
    writeFileSync(caSource, `${proxyCa.pem}\n`, { mode: 0o600 })

    const runtimeEnv = await createRuntimeTlsTrust({}, bundlePaths, caSource, {
      directoryRoot: rootDir,
    })

    const proxyBundle = path.join(rootDir, 'proxy-overlay-bundle.pem')
    writeFileSync(proxyBundle, `${persistentCa.pem}\n${proxyCa.pem}\n`, {
      mode: 0o600,
    })

    const overlayEnv: NodeJS.ProcessEnv = {
      ...runtimeEnv,
      VOWEN_PURL_GUARD_ACTIVE_PNPM: '1',
      NODE_EXTRA_CA_CERTS: caSource,
      SSL_CERT_FILE: proxyBundle,
    }

    const reusedOverlay = await reuseRuntimeTlsTrust(overlayEnv, bundlePaths, {
      allowPurlGuardOverlay: true,
      allowedDirectoryRoot: rootDir,
    })
    assert.ok(reusedOverlay)
    assert.equal(reusedOverlay['SSL_CERT_FILE'], runtimeEnv['SSL_CERT_FILE'])

    // Disallowed when allowPurlGuardOverlay is false
    assert.equal(
      await reuseRuntimeTlsTrust(overlayEnv, bundlePaths, {
        allowPurlGuardOverlay: false,
      }),
      undefined,
    )

    // Invalid overlay bundle causes validatePurlGuardTlsInputBundles to throw -> returns undefined
    writeFileSync(proxyBundle, `${persistentCa.pem}\n`, { mode: 0o600 })
    assert.equal(
      await reuseRuntimeTlsTrust(overlayEnv, bundlePaths, {
        allowPurlGuardOverlay: true,
      }),
      undefined,
    )
  })
})
