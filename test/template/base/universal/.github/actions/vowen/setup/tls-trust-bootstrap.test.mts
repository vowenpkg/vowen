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
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  getTlsTrustBashEnvPath,
  getTlsTrustDisabledCaDirectoryPath,
  getTlsTrustHelperPath,
  getTlsTrustRootPath,
  getTlsTrustStatePath,
  TLS_CA_SOURCE_KEYS,
} from '../../../../../../../../.vowen/scripts/paths/tls-trust.mts'
import { DISTRUSTED_CA_SPKI_SHA256 } from '../../../../../../../../.vowen/scripts/process/tls-policy.mts'
import {
  TLS_RUNTIME_CA_KEY,
  TLS_RUNTIME_DIRECTORY_KEY,
} from '../../../../../../../../.vowen/scripts/setup/tls/trust/runtime-bundles.mts'

const BOOTSTRAP_PATH = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/setup/tls-trust-bootstrap.mts',
    import.meta.url,
  ),
)
const BOOTSTRAP_URL = pathToFileURL(BOOTSTRAP_PATH).href

const HOOK_KEY = Symbol.for('vowen.test.tlsTrustBootstrapInspectHook')
const hookState = { failOnInspectCall: 0, inspectCalls: 0 }
;(globalThis as Record<PropertyKey, unknown>)[HOOK_KEY] = hookState

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === BOOTSTRAP_URL &&
      specifier === '../../../../../../../.vowen/scripts/process/tls-policy.mts'
    ) {
      return { shortCircuit: true, url: 'mock:bootstrap-tls-policy' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:bootstrap-tls-policy') {
      const realPolicyUrl = pathToFileURL(
        fileURLToPath(
          new URL(
            '../../../../../../../../.vowen/scripts/process/tls-policy.mts',
            import.meta.url,
          ),
        ),
      ).href
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { filterTlsCertificates, inspectTlsEnvironment as realInspect } from ${JSON.stringify(realPolicyUrl)}
          export { filterTlsCertificates }
          const state = globalThis[Symbol.for('vowen.test.tlsTrustBootstrapInspectHook')]
          export function inspectTlsEnvironment(env, options) {
            state.inspectCalls += 1
            if (state.failOnInspectCall > 0 && state.inspectCalls === state.failOnInspectCall) {
              state.failOnInspectCall = 0
              return { ok: false, conflicts: ['MOCK_CONFLICT'], errors: ['mocked inspection failure'], warnings: [] }
            }
            return realInspect(env, options)
          }
        `,
      }
    }
    if (url === BOOTSTRAP_URL) {
      const loaded = nextLoad(url, context)
      const source = Buffer.isBuffer(loaded.source)
        ? loaded.source.toString('utf8')
        : String(loaded.source)
      return {
        ...loaded,
        shortCircuit: true,
        source: `${source}\nexport { main as __testMain, errorMessage as __testErrorMessage, installBashEnv as __testInstallBashEnv, validateState as __testValidateState, readState as __testReadState }\n`,
      }
    }
    return nextLoad(url, context)
  },
})

type BootstrapModule = {
  __testMain: (args: string[]) => Promise<void>
  __testErrorMessage: (error: unknown) => string
  __testInstallBashEnv: (sourceHelper: string) => Promise<void>
  __testValidateState: (
    state: unknown,
    env?: NodeJS.ProcessEnv,
  ) => Promise<void>
  __testReadState: () => Promise<unknown>
}

async function loadModuleAsEntrypoint(): Promise<{
  mod: BootstrapModule
  entryStderr: string
  entryExitCode: number | string | undefined
}> {
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  const prevStderrWrite = process.stderr.write
  let entryStderr = ''
  let resolveCatch!: () => void
  const catchDone = new Promise<void>(resolve => {
    resolveCatch = resolve
  })

  process.argv = [process.execPath, BOOTSTRAP_PATH, '--invalid-entrypoint-arg']
  process.exitCode = undefined
  process.stderr.write = ((
    chunk: string | Uint8Array,
    encodingOrCallback?: BufferEncoding | ((err?: Error | null) => void),
    callback?: (err?: Error | null) => void,
  ) => {
    if (typeof chunk !== 'string') {
      return prevStderrWrite.call(
        process.stderr,
        chunk,
        encodingOrCallback as BufferEncoding,
        callback,
      )
    }
    entryStderr += chunk
    queueMicrotask(resolveCatch)
    if (typeof encodingOrCallback === 'function') {
      encodingOrCallback()
    } else if (typeof callback === 'function') {
      callback()
    }
    return true
  }) as typeof process.stderr.write

  try {
    const mod = (await import(BOOTSTRAP_URL)) as BootstrapModule
    await catchDone
    return {
      mod,
      entryStderr,
      entryExitCode: process.exitCode,
    }
  } finally {
    process.argv = prevArgv
    process.exitCode = prevExitCode
    process.stderr.write = prevStderrWrite
  }
}

const {
  mod: bootstrapMod,
  entryStderr,
  entryExitCode,
} = await loadModuleAsEntrypoint()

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

function createTestCaPem(
  commonName: string,
  serial: number,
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
  const lines = der.toString('base64').match(/.{1,64}/g) ?? []
  return {
    pem: `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`,
    spkiSha256,
  }
}

const CA_ONE = createTestCaPem('VowenBootstrapOne', 1)
const CA_TWO = createTestCaPem('VowenBootstrapTwo', 2)
const CA_PROXY = createTestCaPem('VowenBootstrapProxy', 3)

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(
    path.join(realpathSync(os.tmpdir()), 'vowen-tls-bootstrap-'),
    {
      mode: 0o700,
    },
  )
  chmodSync(dir, 0o700)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function parseAssignmentLines(output: string): Record<string, string> {
  const parsed: Record<string, string> = {}
  for (const line of output.trim().split('\n')) {
    if (!line) {
      continue
    }
    const eq = line.indexOf('=')
    assert.ok(eq > 0, `expected assignment line: ${line}`)
    parsed[line.slice(0, eq)] = line.slice(eq + 1)
  }
  return parsed
}

function mockDistrustedSpki(
  t: test.TestContext,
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

async function runMain(
  args: string[],
  envOverrides: NodeJS.ProcessEnv,
): Promise<{ stdout: string; stderr: string }> {
  const prevEnv = process.env
  const prevArgv = process.argv
  const prevStdoutWrite = process.stdout.write
  const prevStderrWrite = process.stderr.write

  let stdout = ''
  let stderr = ''

  process.env = {
    ...(prevEnv['PATH'] ? { PATH: prevEnv['PATH'] } : {}),
    ...envOverrides,
  }
  process.argv = [process.execPath, BOOTSTRAP_PATH, ...args]

  process.stdout.write = ((
    chunk: string | Uint8Array,
    encodingOrCallback?: BufferEncoding | ((err?: Error | null) => void),
    callback?: (err?: Error | null) => void,
  ) => {
    if (typeof chunk !== 'string') {
      return prevStdoutWrite.call(
        process.stdout,
        chunk,
        encodingOrCallback as BufferEncoding,
        callback,
      )
    }
    stdout += chunk
    if (typeof encodingOrCallback === 'function') {
      encodingOrCallback()
    } else if (typeof callback === 'function') {
      callback()
    }
    return true
  }) as typeof process.stdout.write

  process.stderr.write = ((
    chunk: string | Uint8Array,
    encodingOrCallback?: BufferEncoding | ((err?: Error | null) => void),
    callback?: (err?: Error | null) => void,
  ) => {
    if (typeof chunk !== 'string') {
      return prevStderrWrite.call(
        process.stderr,
        chunk,
        encodingOrCallback as BufferEncoding,
        callback,
      )
    }
    stderr += chunk
    if (typeof encodingOrCallback === 'function') {
      encodingOrCallback()
    } else if (typeof callback === 'function') {
      callback()
    }
    return true
  }) as typeof process.stderr.write

  try {
    await bootstrapMod.__testMain(args)
    return { stdout, stderr }
  } finally {
    process.env = prevEnv
    process.argv = prevArgv
    process.stdout.write = prevStdoutWrite
    process.stderr.write = prevStderrWrite
  }
}

async function bootstrapWithFixture(t: test.TestContext): Promise<{
  dir: string
  runnerTemp: string
  trustRoot: string
  caPath: string
  proxyCaPath: string
  envMap: Record<string, string>
  shellEnv: NodeJS.ProcessEnv
}> {
  const dir = makeTempDir(t)
  const runnerTemp = path.join(dir, 'runner-temp')
  mkdirSync(runnerTemp, { mode: 0o700 })
  const caPath = path.join(dir, 'ca.pem')
  writeFileSync(caPath, CA_ONE.pem, { mode: 0o600 })
  const gitCaPath = path.join(dir, 'git-ca.pem')
  writeFileSync(gitCaPath, CA_TWO.pem, { mode: 0o600 })
  const proxyCaPath = path.join(dir, 'proxy-ca.pem')
  writeFileSync(proxyCaPath, CA_PROXY.pem, { mode: 0o600 })

  const result = await runMain(['--github-env'], {
    RUNNER_TEMP: runnerTemp,
    SSL_CERT_FILE: caPath,
    GIT_SSL_CAINFO: gitCaPath,
    VPG_CA_CERT_PATH: proxyCaPath,
    NODE_OPTIONS: '--max-old-space-size=512',
  })
  const envMap = parseAssignmentLines(result.stdout)
  const trustRoot = getTlsTrustRootPath(runnerTemp)
  const shellEnv: NodeJS.ProcessEnv = {
    RUNNER_TEMP: runnerTemp,
    ...envMap,
    NODE_OPTIONS: '--use-openssl-ca',
  }
  return {
    dir,
    runnerTemp,
    trustRoot,
    caPath,
    proxyCaPath,
    envMap,
    shellEnv,
  }
}

test('entrypoint executes main and writes usage error with exitCode 1 for invalid argv', () => {
  assert.equal(entryExitCode, 1)
  assert.match(entryStderr, /Usage: tls-trust-bootstrap\.generated\.mjs/)
})

test('CLI rejects invalid arguments with usage error', async () => {
  await assert.rejects(
    () => runMain([], {}),
    /Usage: tls-trust-bootstrap\.generated\.mjs/,
  )
  await assert.rejects(
    () => runMain(['--invalid'], {}),
    /Usage: tls-trust-bootstrap\.generated\.mjs/,
  )
  await assert.rejects(
    () => runMain(['--github-env', '--shell'], {}),
    /Usage: tls-trust-bootstrap\.generated\.mjs/,
  )
})

test('--github-env rejects active runtime markers, pre-existing BASH_ENV, and installBashEnv mismatch', async t => {
  const dir = makeTempDir(t)
  const runnerTemp = path.join(dir, 'runner-temp')
  mkdirSync(runnerTemp, { mode: 0o700 })

  await assert.rejects(
    () =>
      runMain(['--github-env'], {
        RUNNER_TEMP: runnerTemp,
        [TLS_RUNTIME_DIRECTORY_KEY]: '/tmp/runtime',
      }),
    /Cannot rebuild TLS trust while runtime trust markers are active/,
  )

  await assert.rejects(
    () =>
      runMain(['--github-env'], {
        RUNNER_TEMP: runnerTemp,
        [TLS_RUNTIME_CA_KEY]: '/tmp/ca.pem',
      }),
    /Cannot rebuild TLS trust while runtime trust markers are active/,
  )

  await assert.rejects(
    () =>
      runMain(['--github-env'], {
        RUNNER_TEMP: runnerTemp,
        BASH_ENV: path.join(dir, 'other-bash-env'),
      }),
    /BASH_ENV is already set/,
  )

  const prevEnv = process.env
  process.env = {
    RUNNER_TEMP: runnerTemp,
    BASH_ENV: path.join(dir, 'other-bash-env'),
  }
  try {
    await assert.rejects(
      () => bootstrapMod.__testInstallBashEnv(BOOTSTRAP_PATH),
      /BASH_ENV is already set/,
    )
  } finally {
    process.env = prevEnv
  }
})

test('--github-env builds bundles from platform roots using os.tmpdir fallback and rejects unmanaged CA dirs', async t => {
  const dir = makeTempDir(t)
  const tmpRoot = path.join(dir, 'tmp')
  mkdirSync(tmpRoot, { mode: 0o700 })
  t.mock.method(os, 'tmpdir', () => tmpRoot)

  await assert.rejects(
    () =>
      runMain(['--github-env'], {
        SSL_CERT_DIR: path.join(dir, 'unmanaged-certs'),
        NODE_OPTIONS: '--use-openssl-ca',
      }),
    /SSL_CERT_DIR points to an unmanaged CA directory/,
  )

  const built = await runMain(['--github-env'], {
    NODE_OPTIONS: '--use-openssl-ca',
  })
  const assigned = parseAssignmentLines(built.stdout)
  const trustRoot = getTlsTrustRootPath(tmpRoot)
  assert.equal(
    assigned['VOWEN_TLS_TRUST_STATE'],
    getTlsTrustStatePath(trustRoot),
  )
  assert.equal(assigned['BASH_ENV'], getTlsTrustBashEnvPath(trustRoot))
})

test('--github-env filters blocked CAs, rejects failing TLS inspection, and cleans up failed atomic writes', async t => {
  const dir = makeTempDir(t)
  const runnerTemp = path.join(dir, 'runner-temp')
  mkdirSync(runnerTemp, { mode: 0o700 })
  const combinedCa = path.join(dir, 'combined-ca.pem')
  writeFileSync(combinedCa, `${CA_ONE.pem}${CA_TWO.pem}`, { mode: 0o600 })

  await assert.rejects(
    () =>
      runMain(['--github-env'], {
        RUNNER_TEMP: runnerTemp,
        SSL_CERT_FILE: combinedCa,
        NODE_TLS_REJECT_UNAUTHORIZED: '0',
      }),
    /NODE_TLS_REJECT_UNAUTHORIZED=0/,
  )

  mockDistrustedSpki(t, CA_TWO.spkiSha256)
  const filteredRun = await runMain(['--github-env'], {
    RUNNER_TEMP: runnerTemp,
    SSL_CERT_FILE: combinedCa,
  })
  assert.match(filteredRun.stderr, /Filtered blocked CA keys:/)

  const dir2 = makeTempDir(t)
  const runnerTemp2 = path.join(dir2, 'runner-temp')
  const trustRoot2 = getTlsTrustRootPath(runnerTemp2)
  mkdirSync(getTlsTrustStatePath(trustRoot2), { recursive: true, mode: 0o700 })
  await assert.rejects(
    () =>
      runMain(['--github-env'], {
        RUNNER_TEMP: runnerTemp2,
        SSL_CERT_FILE: combinedCa,
      }),
    /EISDIR|illegal operation on a directory/i,
  )
})

test('--github-env validates existing state when BASH_ENV matches managed bash-env and --shell emits exports', async t => {
  const f = await bootstrapWithFixture(t)

  const shellResult = await runMain(['--shell'], f.shellEnv)
  assert.match(shellResult.stdout, /^export SSL_CERT_FILE='/m)
  assert.match(shellResult.stdout, /^export NODE_OPTIONS='--use-openssl-ca'/m)

  const proxyBundle = path.join(f.dir, 'proxy-bundle.pem')
  writeFileSync(proxyBundle, `${CA_ONE.pem}${CA_TWO.pem}${CA_PROXY.pem}`, {
    mode: 0o600,
  })
  const wrapperResult = await runMain(['--shell'], {
    ...f.shellEnv,
    VOWEN_PURL_GUARD_ACTIVE_PNPM: '1',
    NODE_EXTRA_CA_CERTS: f.proxyCaPath,
    SSL_CERT_FILE: proxyBundle,
    GIT_SSL_CAINFO: proxyBundle,
  })
  assert.match(wrapperResult.stdout, /VOWEN_TLS_TRUST_RUNTIME_DIRECTORY=/)

  const rerun = await runMain(['--github-env'], f.shellEnv)
  assert.ok(rerun.stdout.includes('VOWEN_TLS_TRUST_STATE='))
})

test('--shell rejects unsafe or malformed state.json variants', async t => {
  const f = await bootstrapWithFixture(t)
  const statePath = getTlsTrustStatePath(f.trustRoot)
  const validState = JSON.parse(readFileSync(statePath, 'utf8')) as {
    bundlePaths: Record<string, string>
    emptyDirectoryPath: string
    sources: unknown[]
    version: number
  }

  chmodSync(statePath, 0o644)
  await assert.rejects(
    () => runMain(['--shell'], f.shellEnv),
    /TLS trust state is missing or unsafe/,
  )
  chmodSync(statePath, 0o600)

  writeFileSync(statePath, JSON.stringify({ ...validState, version: 2 }), {
    mode: 0o600,
  })
  await assert.rejects(
    () => runMain(['--shell'], f.shellEnv),
    /TLS trust state is invalid/,
  )

  const missingKeyBundles = { ...validState.bundlePaths }
  delete missingKeyBundles['PIP_CERT']
  writeFileSync(
    statePath,
    JSON.stringify({ ...validState, bundlePaths: missingKeyBundles }),
    { mode: 0o600 },
  )
  await assert.rejects(
    () => runMain(['--shell'], f.shellEnv),
    /TLS trust state is incomplete/,
  )

  writeFileSync(
    statePath,
    JSON.stringify({
      ...validState,
      bundlePaths: {
        ...validState.bundlePaths,
        PIP_CERT: path.join(f.dir, 'outside-pip.pem'),
      },
    }),
    { mode: 0o600 },
  )
  await assert.rejects(
    () => runMain(['--shell'], f.shellEnv),
    /TLS trust state contains an unexpected bundle path/,
  )
})

test('--shell validates directory, runtime markers, bundles, disabled dir, and bash-env files', async t => {
  const f = await bootstrapWithFixture(t)

  await assert.rejects(
    () =>
      runMain(['--shell'], {
        ...f.shellEnv,
        SSL_CERT_DIR: f.dir,
      }),
    /TLS CA directories changed/,
  )

  await assert.rejects(
    () =>
      runMain(['--shell'], {
        ...f.shellEnv,
        NODE_TLS_REJECT_UNAUTHORIZED: '0',
      }),
    /NODE_TLS_REJECT_UNAUTHORIZED=0/,
  )

  chmodSync(f.trustRoot, 0o755)
  await assert.rejects(
    () => runMain(['--shell'], f.shellEnv),
    /TLS trust directory is not private/,
  )
  chmodSync(f.trustRoot, 0o700)

  await assert.rejects(
    () =>
      runMain(['--shell'], {
        ...f.shellEnv,
        [TLS_RUNTIME_DIRECTORY_KEY]: path.join(f.trustRoot, 'missing-rt'),
        [TLS_RUNTIME_CA_KEY]: f.proxyCaPath,
      }),
    /TLS runtime bundle changed/,
  )

  await assert.rejects(
    () =>
      runMain(['--shell'], {
        ...f.shellEnv,
        CURL_CA_BUNDLE: path.join(f.dir, 'other.pem'),
      }),
    /CURL_CA_BUNDLE changed after TLS trust/,
  )

  const sslBundlePath = f.envMap['SSL_CERT_FILE']!
  chmodSync(sslBundlePath, 0o644)
  await assert.rejects(
    () => runMain(['--shell'], f.shellEnv),
    /A managed TLS bundle is missing or unsafe/,
  )
  chmodSync(sslBundlePath, 0o600)

  mockDistrustedSpki(t, CA_ONE.spkiSha256)
  await assert.rejects(
    () => runMain(['--shell'], f.shellEnv),
    /A managed TLS bundle contains a blocked CA/,
  )
})

test('--shell detects tampered disabled-ca-dir, inspection failure, state path, BASH_ENV, and helper files', async t => {
  const f = await bootstrapWithFixture(t)

  const extraDisabledFile = path.join(
    getTlsTrustDisabledCaDirectoryPath(f.trustRoot),
    'extra.pem',
  )
  writeFileSync(extraDisabledFile, 'unexpected', { mode: 0o600 })
  await assert.rejects(
    () => runMain(['--shell'], f.shellEnv),
    /Managed disabled CA directory is missing, unsafe, or contains unrecognized files/,
  )
  rmSync(extraDisabledFile)

  const prevEnv = process.env
  process.env = { ...f.shellEnv }
  try {
    const state = await bootstrapMod.__testReadState()
    hookState.inspectCalls = 0
    hookState.failOnInspectCall = 2
    await assert.rejects(
      () =>
        bootstrapMod.__testValidateState(state, {
          ...f.shellEnv,
          NODE_OPTIONS: '--use-openssl-ca',
        }),
      /mocked inspection failure/,
    )
  } finally {
    hookState.failOnInspectCall = 0
    process.env = prevEnv
  }

  await assert.rejects(
    () =>
      runMain(['--shell'], {
        ...f.shellEnv,
        VOWEN_TLS_TRUST_STATE: path.join(f.dir, 'other-state.json'),
      }),
    /TLS trust state path changed/,
  )

  await assert.rejects(
    () =>
      runMain(['--shell'], {
        ...f.shellEnv,
        BASH_ENV: path.join(f.dir, 'other-bash-env'),
      }),
    /BASH_ENV changed after TLS trust/,
  )

  const bashEnvFile = getTlsTrustBashEnvPath(f.trustRoot)
  chmodSync(bashEnvFile, 0o644)
  await assert.rejects(
    () => runMain(['--shell'], f.shellEnv),
    /BASH_ENV is missing or unsafe/,
  )
  chmodSync(bashEnvFile, 0o600)

  const helperFile = getTlsTrustHelperPath(f.trustRoot)
  chmodSync(helperFile, 0o644)
  await assert.rejects(
    () => runMain(['--shell'], f.shellEnv),
    /TLS bootstrap helper is missing or unsafe/,
  )
  chmodSync(helperFile, 0o600)

  const statePath = getTlsTrustStatePath(f.trustRoot)
  rmSync(statePath)
  symlinkSync(bashEnvFile, statePath)
  await assert.rejects(
    () => runMain(['--shell'], f.shellEnv),
    /TLS trust state is missing or unsafe/,
  )

  assert.ok(TLS_CA_SOURCE_KEYS.length > 0)
})

test('errorMessage formats Error, nullish, object, empty, and string values', () => {
  assert.equal(bootstrapMod.__testErrorMessage(new Error('boom')), 'boom')
  assert.equal(bootstrapMod.__testErrorMessage(new Error('')), 'Unknown error')
  assert.equal(bootstrapMod.__testErrorMessage(null), 'Unknown error')
  assert.equal(bootstrapMod.__testErrorMessage(undefined), 'Unknown error')
  assert.equal(bootstrapMod.__testErrorMessage({}), 'Unknown error')
  assert.equal(bootstrapMod.__testErrorMessage(''), 'Unknown error')
  assert.equal(
    bootstrapMod.__testErrorMessage('custom failure'),
    'custom failure',
  )
})
