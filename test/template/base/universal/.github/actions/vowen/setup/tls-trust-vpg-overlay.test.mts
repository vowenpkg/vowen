import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { TLS_CA_SOURCE_KEYS } from '../../../../../../../../.vowen/scripts/paths/tls-trust.mts'
import {
  TLS_RUNTIME_CA_KEY,
  TLS_RUNTIME_DIRECTORY_KEY,
} from '../../../../../../../../.vowen/scripts/setup/tls/trust/runtime-bundles.mts'

const OVERLAY_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../template/base/universal/.github/actions/vowen/setup/tls-trust-vpg-overlay.mts',
      import.meta.url,
    ),
  ),
).href

const HOOK_KEY = Symbol.for('vowen.test.purlGuardOverlayHooks')
const hookState = { extraBundleKey: false }
;(globalThis as Record<PropertyKey, unknown>)[HOOK_KEY] = hookState

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.startsWith(OVERLAY_URL) &&
      specifier ===
        '../../../../../../../.vowen/scripts/setup/tls/trust/bundles.mts'
    ) {
      return { shortCircuit: true, url: 'mock:purl-guard-overlay-ca-keys' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:purl-guard-overlay-ca-keys') {
      const realBundlesUrl = pathToFileURL(
        fileURLToPath(
          new URL(
            '../../../../../../../../.vowen/scripts/setup/tls/trust/bundles.mts',
            import.meta.url,
          ),
        ),
      ).href
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { CA_SOURCE_KEYS as REAL_KEYS } from ${JSON.stringify(realBundlesUrl)}
          const state = globalThis[Symbol.for('vowen.test.purlGuardOverlayHooks')]
          export const CA_SOURCE_KEYS = new Proxy(REAL_KEYS, {
            get(target, prop, receiver) {
              if (state.extraBundleKey && prop === Symbol.iterator) {
                return function* () {
                  yield* target
                  yield 'CUSTOM_UNOVERLAYED_CA_KEY'
                }
              }
              return Reflect.get(target, prop, receiver)
            },
          })
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  purlGuardTlsBashEnvContents,
  purlGuardTlsEnvironmentLines,
  purlGuardTlsRuntimeDirectoryRoot,
  resolvePurlGuardTlsOverlay,
  validatePurlGuardTlsRuntimeMarkerPair,
} =
  await import('../../../../../../../../template/base/universal/.github/actions/vowen/setup/tls-trust-vpg-overlay.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[HOOK_KEY]
})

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

function createTestCaPem(commonName: string, serial: number): string {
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
  const lines = der.toString('base64').match(/.{1,64}/g) ?? []
  return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`
}

const CA_A = createTestCaPem('VowenOverlayA', 1)
const CA_B = createTestCaPem('VowenOverlayB', 2)

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(
    path.join(realpathSync(os.tmpdir()), 'vowen-tls-overlay-'),
    {
      mode: 0o700,
    },
  )
  chmodSync(dir, 0o700)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function setupOverlayFixture(t: test.TestContext) {
  const dir = makeTempDir(t)
  const runnerTemp = path.join(dir, 'runner-temp')
  mkdirSync(runnerTemp, { mode: 0o700 })
  const trustRoot = path.join(runnerTemp, 'vowen-tls-trust')
  mkdirSync(trustRoot, { mode: 0o700 })
  chmodSync(trustRoot, 0o700)
  const emptyDirectoryPath = path.join(trustRoot, 'disabled-ca-dir')
  mkdirSync(emptyDirectoryPath, { mode: 0o700 })

  const bundlePaths: Record<string, string> = {}
  for (const key of TLS_CA_SOURCE_KEYS) {
    const file = path.join(
      trustRoot,
      `${key.toLowerCase().replaceAll('_', '-')}.pem`,
    )
    writeFileSync(file, CA_A, { mode: 0o600 })
    bundlePaths[key] = file
  }

  const proxyCaSource = path.join(dir, 'proxy-ca.pem')
  writeFileSync(proxyCaSource, CA_B, { mode: 0o600 })

  const proxyBundle = path.join(dir, 'proxy-bundle.pem')
  writeFileSync(proxyBundle, `${CA_A}${CA_B}`, { mode: 0o600 })

  const baseEnv: NodeJS.ProcessEnv = {
    RUNNER_TEMP: runnerTemp,
    SSL_CERT_DIR: emptyDirectoryPath,
    GIT_SSL_CAPATH: emptyDirectoryPath,
    NODE_OPTIONS: '--use-openssl-ca',
    ...bundlePaths,
  }

  return {
    dir,
    runnerTemp,
    trustRoot,
    emptyDirectoryPath,
    bundlePaths,
    proxyCaSource,
    proxyBundle,
    baseEnv,
  }
}

test('purlGuardTlsBashEnvContents quotes paths containing single quotes', () => {
  const contents = purlGuardTlsBashEnvContents("/tmp/it's/helper.mjs")
  assert.match(contents, /\/tmp\/it'\\''s\/helper\.mjs/)
  assert.match(contents, /eval "\$VOWEN_TLS_TRUST_EXPORTS"/)
})

test('purlGuardTlsRuntimeDirectoryRoot validates RUNNER_TEMP and trust root directory', async t => {
  const f = setupOverlayFixture(t)

  assert.equal(await purlGuardTlsRuntimeDirectoryRoot(f.baseEnv), f.trustRoot)

  await assert.rejects(
    () => purlGuardTlsRuntimeDirectoryRoot({}),
    /requires an absolute RUNNER_TEMP path/,
  )
  await assert.rejects(
    () => purlGuardTlsRuntimeDirectoryRoot({ RUNNER_TEMP: 'relative/path' }),
    /requires an absolute RUNNER_TEMP path/,
  )

  const linkRunner = path.join(f.dir, 'runner-link')
  symlinkSync(f.runnerTemp, linkRunner)
  await assert.rejects(
    () => purlGuardTlsRuntimeDirectoryRoot({ RUNNER_TEMP: linkRunner }),
    /RUNNER_TEMP is not a real directory/,
  )

  const fileRunner = path.join(f.dir, 'runner-file')
  writeFileSync(fileRunner, 'x', { mode: 0o600 })
  await assert.rejects(
    () => purlGuardTlsRuntimeDirectoryRoot({ RUNNER_TEMP: fileRunner }),
    /RUNNER_TEMP is not a real directory/,
  )

  chmodSync(f.trustRoot, 0o755)
  await assert.rejects(
    () => purlGuardTlsRuntimeDirectoryRoot(f.baseEnv),
    /TLS state directory is not private/,
  )
  chmodSync(f.trustRoot, 0o700)
})

test('validatePurlGuardTlsRuntimeMarkerPair checks paired runtime markers', () => {
  assert.doesNotThrow(() => validatePurlGuardTlsRuntimeMarkerPair({}))
  assert.doesNotThrow(() =>
    validatePurlGuardTlsRuntimeMarkerPair({
      [TLS_RUNTIME_DIRECTORY_KEY]: '/tmp/runtime',
      [TLS_RUNTIME_CA_KEY]: '/tmp/ca.pem',
    }),
  )
  assert.throws(
    () =>
      validatePurlGuardTlsRuntimeMarkerPair({
        [TLS_RUNTIME_DIRECTORY_KEY]: '/tmp/runtime',
      }),
    /TLS runtime trust markers are incomplete/,
  )
  assert.throws(
    () =>
      validatePurlGuardTlsRuntimeMarkerPair({
        [TLS_RUNTIME_CA_KEY]: '/tmp/ca.pem',
      }),
    /TLS runtime trust markers are incomplete/,
  )
})

test('purlGuardTlsEnvironmentLines formats github-env and bash export assignments', () => {
  const bundlePaths = Object.fromEntries(
    TLS_CA_SOURCE_KEYS.map(key => [key, `/bundles/${key}.pem`]),
  )

  const githubLines = purlGuardTlsEnvironmentLines({
    bundlePaths,
    emptyDirectoryPath: '/bundles/disabled-ca-dir',
    bash: false,
    bashEnvPath: '/bundles/bash-env',
    statePath: '/bundles/state.json',
    env: { SSL_CERT_FILE: '/override.pem' },
  })
  assert.ok(githubLines.includes('SSL_CERT_FILE=/bundles/SSL_CERT_FILE.pem'))
  assert.ok(githubLines.includes(`${TLS_RUNTIME_DIRECTORY_KEY}=`))
  assert.ok(!githubLines.some(line => line.startsWith('NODE_OPTIONS=')))

  const bashLines = purlGuardTlsEnvironmentLines({
    bundlePaths,
    emptyDirectoryPath: '/bundles/disabled-ca-dir',
    bash: true,
    bashEnvPath: "/bundles/it's-bash-env",
    statePath: '/bundles/state.json',
    env: {
      SSL_CERT_FILE: '/runtime/ssl.pem',
      [TLS_RUNTIME_DIRECTORY_KEY]: '/runtime/dir',
    },
    nodeOptions: '--use-openssl-ca',
  })
  assert.ok(bashLines.includes("export SSL_CERT_FILE='/runtime/ssl.pem'"))
  assert.ok(
    bashLines.includes(
      "export NODE_EXTRA_CA_CERTS='/bundles/NODE_EXTRA_CA_CERTS.pem'",
    ),
  )
  assert.ok(bashLines.includes("export NODE_OPTIONS='--use-openssl-ca'"))
  assert.ok(
    bashLines.includes(`export ${TLS_RUNTIME_DIRECTORY_KEY}='/runtime/dir'`),
  )
  assert.ok(bashLines.includes(`export ${TLS_RUNTIME_CA_KEY}=''`))
  assert.ok(bashLines.includes("export BASH_ENV='/bundles/it'\\''s-bash-env'"))
})

test('resolvePurlGuardTlsOverlay passes through non-wrapper and un-overlaid wrapper envs', async t => {
  const f = setupOverlayFixture(t)

  assert.equal(
    await resolvePurlGuardTlsOverlay(
      f.baseEnv,
      f.bundlePaths,
      f.emptyDirectoryPath,
      f.trustRoot,
    ),
    f.baseEnv,
  )

  const unoverlaidWrapperEnv: NodeJS.ProcessEnv = {
    ...f.baseEnv,
    VOWEN_PURL_GUARD_ACTIVE_PNPM: '1',
  }
  assert.equal(
    await resolvePurlGuardTlsOverlay(
      unoverlaidWrapperEnv,
      f.bundlePaths,
      f.emptyDirectoryPath,
      f.trustRoot,
    ),
    unoverlaidWrapperEnv,
  )
})

test('resolvePurlGuardTlsOverlay creates, reuses, and validates runtime trust overlays', async t => {
  const f = setupOverlayFixture(t)

  const wrappedEnv: NodeJS.ProcessEnv = {
    ...f.baseEnv,
    VOWEN_PURL_GUARD_ACTIVE_CARGO: '1',
    NODE_EXTRA_CA_CERTS: f.proxyCaSource,
    SSL_CERT_FILE: f.proxyBundle,
    CARGO_HTTP_CAINFO: f.proxyBundle,
  }

  const normalized = await resolvePurlGuardTlsOverlay(
    wrappedEnv,
    f.bundlePaths,
    f.emptyDirectoryPath,
    f.trustRoot,
  )
  assert.ok(normalized[TLS_RUNTIME_DIRECTORY_KEY])
  assert.equal(normalized[TLS_RUNTIME_CA_KEY], f.proxyCaSource)
  assert.notEqual(normalized['SSL_CERT_FILE'], f.bundlePaths['SSL_CERT_FILE'])

  const reusedNormalized = await resolvePurlGuardTlsOverlay(
    normalized,
    f.bundlePaths,
    f.emptyDirectoryPath,
    f.trustRoot,
  )
  assert.equal(
    reusedNormalized['NODE_EXTRA_CA_CERTS'],
    normalized['NODE_EXTRA_CA_CERTS'],
  )

  const rewrappedWithRuntimeMarkers: NodeJS.ProcessEnv = {
    ...f.baseEnv,
    VOWEN_PURL_GUARD_ACTIVE_PNPM: '1',
    [TLS_RUNTIME_DIRECTORY_KEY]: normalized[TLS_RUNTIME_DIRECTORY_KEY],
    [TLS_RUNTIME_CA_KEY]: f.proxyCaSource,
    NODE_EXTRA_CA_CERTS: f.proxyCaSource,
    SSL_CERT_FILE: f.proxyBundle,
  }
  const reusedOverlay = await resolvePurlGuardTlsOverlay(
    rewrappedWithRuntimeMarkers,
    f.bundlePaths,
    f.emptyDirectoryPath,
    f.trustRoot,
  )
  assert.equal(
    reusedOverlay['NODE_EXTRA_CA_CERTS'],
    normalized['NODE_EXTRA_CA_CERTS'],
  )
})

test('resolvePurlGuardTlsOverlay rejects invalid marker, source, bundle, and inspection states', async t => {
  const f = setupOverlayFixture(t)

  await assert.rejects(
    () =>
      resolvePurlGuardTlsOverlay(
        {
          ...f.baseEnv,
          VOWEN_PURL_GUARD_ACTIVE_PNPM: '1',
          [TLS_RUNTIME_CA_KEY]: f.proxyCaSource,
        },
        f.bundlePaths,
        f.emptyDirectoryPath,
        f.trustRoot,
      ),
    /runtime trust markers are incomplete/,
  )

  await assert.rejects(
    () =>
      resolvePurlGuardTlsOverlay(
        {
          ...f.baseEnv,
          VOWEN_PURL_GUARD_ACTIVE_PNPM: '1',
          [TLS_RUNTIME_DIRECTORY_KEY]: path.join(f.trustRoot, 'missing-rt'),
          [TLS_RUNTIME_CA_KEY]: f.proxyCaSource,
        },
        f.bundlePaths,
        f.emptyDirectoryPath,
        f.trustRoot,
      ),
    /runtime trust changed/,
  )

  const missingSourceEnv: NodeJS.ProcessEnv = {
    ...f.baseEnv,
    VOWEN_PURL_GUARD_ACTIVE_PNPM: '1',
    SSL_CERT_FILE: f.proxyBundle,
  }
  delete missingSourceEnv['NODE_EXTRA_CA_CERTS']
  await assert.rejects(
    () =>
      resolvePurlGuardTlsOverlay(
        missingSourceEnv,
        f.bundlePaths,
        f.emptyDirectoryPath,
        f.trustRoot,
      ),
    /CA source is missing/,
  )

  await assert.rejects(
    () =>
      resolvePurlGuardTlsOverlay(
        {
          ...f.baseEnv,
          VOWEN_PURL_GUARD_ACTIVE_PNPM: '1',
          NODE_EXTRA_CA_CERTS: f.bundlePaths['NODE_EXTRA_CA_CERTS'],
          SSL_CERT_FILE: f.proxyBundle,
        },
        f.bundlePaths,
        f.emptyDirectoryPath,
        f.trustRoot,
      ),
    /CA source changed after runtime trust setup/,
  )

  await assert.rejects(
    () =>
      resolvePurlGuardTlsOverlay(
        {
          ...f.baseEnv,
          VOWEN_PURL_GUARD_ACTIVE_PNPM: '1',
          NODE_EXTRA_CA_CERTS: f.proxyCaSource,
          SSL_CERT_FILE: f.proxyCaSource,
        },
        f.bundlePaths,
        f.emptyDirectoryPath,
        f.trustRoot,
      ),
    /CA bundle does not match its filtered source/,
  )

  const incompleteBundlePaths = { ...f.bundlePaths }
  delete incompleteBundlePaths['PIP_CERT']
  await assert.rejects(
    () =>
      resolvePurlGuardTlsOverlay(
        {
          ...f.baseEnv,
          VOWEN_PURL_GUARD_ACTIVE_PNPM: '1',
          NODE_EXTRA_CA_CERTS: f.proxyCaSource,
          SSL_CERT_FILE: f.proxyBundle,
        },
        incompleteBundlePaths,
        f.emptyDirectoryPath,
        f.trustRoot,
      ),
    /TLS state is missing PIP_CERT/,
  )

  await assert.rejects(
    () =>
      resolvePurlGuardTlsOverlay(
        {
          ...f.baseEnv,
          VOWEN_PURL_GUARD_ACTIVE_PNPM: '1',
          NODE_EXTRA_CA_CERTS: f.proxyCaSource,
          SSL_CERT_FILE: f.proxyBundle,
          SSL_CERT_DIR: f.dir,
        },
        f.bundlePaths,
        f.emptyDirectoryPath,
        f.trustRoot,
      ),
    /TLS CA directories changed during Vowen PURL Guard wrapping/,
  )

  await assert.rejects(
    () =>
      resolvePurlGuardTlsOverlay(
        {
          ...f.baseEnv,
          VOWEN_PURL_GUARD_ACTIVE_PNPM: '1',
          NODE_EXTRA_CA_CERTS: f.proxyCaSource,
          SSL_CERT_FILE: f.proxyBundle,
          NODE_TLS_REJECT_UNAUTHORIZED: '0',
        },
        f.bundlePaths,
        f.emptyDirectoryPath,
        f.trustRoot,
      ),
    /NODE_TLS_REJECT_UNAUTHORIZED=0/,
  )

  hookState.extraBundleKey = true
  t.after(() => {
    hookState.extraBundleKey = false
  })
  await assert.rejects(
    () =>
      resolvePurlGuardTlsOverlay(
        {
          ...f.baseEnv,
          VOWEN_PURL_GUARD_ACTIVE_PNPM: '1',
          NODE_EXTRA_CA_CERTS: f.proxyCaSource,
          SSL_CERT_FILE: f.proxyBundle,
          CUSTOM_UNOVERLAYED_CA_KEY: '/tmp/tampered.pem',
        },
        {
          ...f.bundlePaths,
          CUSTOM_UNOVERLAYED_CA_KEY: '/tmp/expected.pem',
        },
        f.emptyDirectoryPath,
        f.trustRoot,
      ),
    /CUSTOM_UNOVERLAYED_CA_KEY changed during Vowen PURL Guard wrapping/,
  )
})
