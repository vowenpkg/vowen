import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, mock } from 'node:test'

import {
  TLS_CA_SOURCE_KEYS,
  getTlsTrustBundlePath,
  getTlsTrustDisabledCaDirectoryPath,
  getTlsTrustStatePath,
} from '../../../../../../.vowen/scripts/paths/tls-trust.mts'
import { isTlsTrustBootstrapReady } from '../../../../../../.vowen/scripts/setup/tls/trust/bootstrap.mts'
import { buildTlsBundles } from '../../../../../../.vowen/scripts/setup/tls/trust/bundles.mts'
import { ensureTlsTrustDisabledCaDirectory } from '../../../../../../.vowen/scripts/setup/tls/trust/disabled-ca-directory.mts'
import { TLS_TRUST_STATE_VERSION } from '../../../../../../.vowen/scripts/setup/tls/trust/state.mts'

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
      derTlv(0x0c, Buffer.from('BootstrapTestCA', 'utf8')),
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

const TEST_CA_PEM = createSelfSignedCaPem()

async function setupValidBootstrapFixture(homeDir: string): Promise<{
  env: NodeJS.ProcessEnv
  statePath: string
  trustDirectory: string
}> {
  const trustDirectory = path.join(homeDir, '.vowen', 'tls-trust')
  mkdirSync(trustDirectory, { recursive: true, mode: 0o700 })
  chmodSync(trustDirectory, 0o700)

  const disabledDir = getTlsTrustDisabledCaDirectoryPath(trustDirectory)
  await ensureTlsTrustDisabledCaDirectory(disabledDir)

  const caInputPath = path.join(homeDir, 'input-ca.pem')
  writeFileSync(caInputPath, TEST_CA_PEM, { mode: 0o600 })

  const built = await buildTlsBundles({
    env: { SSL_CERT_FILE: caInputPath },
    homeDir,
    state: undefined,
    trustDirectory,
  })
  for (const [name, bundlePath] of Object.entries(built.bundlePaths)) {
    writeFileSync(bundlePath, built.bundles[name]!, { mode: 0o600 })
  }

  const statePath = getTlsTrustStatePath(trustDirectory)
  const state = {
    version: TLS_TRUST_STATE_VERSION,
    bundlePaths: built.bundlePaths,
    emptyDirectoryPath: disabledDir,
    sources: built.sources,
  }
  writeFileSync(statePath, JSON.stringify(state), { mode: 0o600 })

  const env: NodeJS.ProcessEnv = {
    VOWEN_TLS_TRUST_BOOTSTRAPPED: '1',
    SSL_CERT_DIR: disabledDir,
    GIT_SSL_CAPATH: disabledDir,
    NODE_OPTIONS: '--use-openssl-ca',
    ...built.bundlePaths,
  }
  return { env, statePath, trustDirectory }
}

describe('tls-trust-bootstrap', () => {
  it('returns false with default options when home directory has no trust state', async t => {
    const emptyHome = mkdtempSync(path.join(os.tmpdir(), 'vowen-tls-default-'))
    t.after(() => rmSync(emptyHome, { recursive: true, force: true }))
    mock.method(os, 'homedir', () => emptyHome)
    t.after(() => mock.restoreAll())

    assert.equal(await isTlsTrustBootstrapReady(), false)
  })

  it('returns true for a complete, valid bootstrap environment and files', async t => {
    const homeDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tls-boot-ok-'))
    t.after(() => rmSync(homeDir, { recursive: true, force: true }))

    const { env } = await setupValidBootstrapFixture(homeDir)
    assert.equal(await isTlsTrustBootstrapReady({ env, homeDir }), true)
  })

  it('returns false when bootstrap marker or environment checks fail', async t => {
    const homeDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tls-boot-env-'))
    t.after(() => rmSync(homeDir, { recursive: true, force: true }))

    const { env } = await setupValidBootstrapFixture(homeDir)

    assert.equal(
      await isTlsTrustBootstrapReady({
        env: { ...env, VOWEN_TLS_TRUST_BOOTSTRAPPED: '0' },
        homeDir,
      }),
      false,
    )
    assert.equal(
      await isTlsTrustBootstrapReady({
        env: { ...env, SSL_CERT_DIR: '/wrong/dir' },
        homeDir,
      }),
      false,
    )
    assert.equal(
      await isTlsTrustBootstrapReady({
        env: { ...env, GIT_SSL_CAPATH: '/wrong/dir' },
        homeDir,
      }),
      false,
    )
    assert.equal(
      await isTlsTrustBootstrapReady({
        env: { ...env, NODE_TLS_REJECT_UNAUTHORIZED: '0' },
        homeDir,
      }),
      false,
    )
    assert.equal(
      await isTlsTrustBootstrapReady({
        env: { ...env, GIT_SSL_CAINFO: '/wrong/bundle.pem' },
        homeDir,
      }),
      false,
    )
  })

  it('returns false when trust directory, disabled CA dir, or bundle files fail validation', async t => {
    const homeDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tls-boot-fs-'))
    t.after(() => rmSync(homeDir, { recursive: true, force: true }))

    const { env, statePath, trustDirectory } =
      await setupValidBootstrapFixture(homeDir)

    // Permissive trust directory mode.
    chmodSync(trustDirectory, 0o755)
    assert.equal(await isTlsTrustBootstrapReady({ env, homeDir }), false)
    chmodSync(trustDirectory, 0o700)

    // Tampered disabled CA directory.
    const disabledReadme = path.join(
      getTlsTrustDisabledCaDirectoryPath(trustDirectory),
      'README.md',
    )
    writeFileSync(disabledReadme, 'tampered', 'utf8')
    assert.equal(await isTlsTrustBootstrapReady({ env, homeDir }), false)
    rmSync(disabledReadme)
    await ensureTlsTrustDisabledCaDirectory(
      getTlsTrustDisabledCaDirectoryPath(trustDirectory),
    )

    // Bundle file content mismatch.
    const sslBundlePath = getTlsTrustBundlePath(trustDirectory, 'SSL_CERT_FILE')
    writeFileSync(sslBundlePath, 'stale-bundle', { mode: 0o600 })
    assert.equal(await isTlsTrustBootstrapReady({ env, homeDir }), false)

    // Bundle file has permissive mode.
    chmodSync(sslBundlePath, 0o644)
    assert.equal(await isTlsTrustBootstrapReady({ env, homeDir }), false)

    // Missing bundle file triggers catch -> false.
    rmSync(sslBundlePath)
    assert.equal(await isTlsTrustBootstrapReady({ env, homeDir }), false)

    // Mismatched bundlePaths key order/values in state.json.
    const {
      env: env2,
      statePath: statePath2,
      trustDirectory: trustDir2,
    } = await setupValidBootstrapFixture(
      mkdtempSync(path.join(os.tmpdir(), 'vowen-tls-boot-paths-')),
    )
    t.after(() =>
      rmSync(path.resolve(trustDir2, '..', '..'), {
        recursive: true,
        force: true,
      }),
    )
    const home2 = path.resolve(trustDir2, '..', '..')
    const reversedBundlePaths = Object.fromEntries(
      [...TLS_CA_SOURCE_KEYS]
        .toReversed()
        .map(key => [key, getTlsTrustBundlePath(trustDir2, key)]),
    )
    writeFileSync(
      statePath2,
      JSON.stringify({
        version: TLS_TRUST_STATE_VERSION,
        bundlePaths: reversedBundlePaths,
        emptyDirectoryPath: getTlsTrustDisabledCaDirectoryPath(trustDir2),
        sources: [
          {
            kind: 'file',
            name: 'SSL_CERT_FILE',
            path: path.join(home2, 'input-ca.pem'),
            sha256: 'x',
          },
        ],
      }),
      { mode: 0o600 },
    )
    assert.equal(
      await isTlsTrustBootstrapReady({ env: env2, homeDir: home2 }),
      false,
    )

    // Trust directory as symlink -> lstat(paths.trustDirectory).isSymbolicLink() -> false.
    const symHome = mkdtempSync(path.join(os.tmpdir(), 'vowen-tls-boot-sym-'))
    t.after(() => rmSync(symHome, { recursive: true, force: true }))
    const { env: symEnv, trustDirectory: realTrustDir } =
      await setupValidBootstrapFixture(symHome)
    const movedReal = path.join(symHome, 'real-trust')
    mkdirSync(path.join(symHome, '.vowen'), { recursive: true })
    rmSync(movedReal, { recursive: true, force: true })
    const { renameSync } = await import('node:fs')
    renameSync(realTrustDir, movedReal)
    symlinkSync(movedReal, realTrustDir)
    assert.equal(
      await isTlsTrustBootstrapReady({ env: symEnv, homeDir: symHome }),
      false,
    )
    assert.ok(statePath)
  })
})
