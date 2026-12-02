import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { DISTRUSTED_CA_SPKI_SHA256 } from '../../../../../.vowen/scripts/process/tls-policy.mts'
import { getTlsTrustPaths } from '../../../../../.vowen/scripts/setup/tls/trust/paths.mts'
import {
  TLS_RUNTIME_CA_KEY,
  TLS_RUNTIME_DIRECTORY_KEY,
} from '../../../../../.vowen/scripts/setup/tls/trust/runtime.mts'
import type * as TlsRunModule from '../../../../../.vowen/scripts/setup/tls/run.mts'

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TLS_RUN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'setup/tls/run.mts'),
).href
const REAL_MAIN_RUN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

interface HookState {
  isMain: boolean
  lastRunPromise: Promise<void> | undefined
}

const HOOK_KEY = Symbol.for('vowen.test.tlsRunHooks')
const hookState: HookState = {
  isMain: true,
  lastRunPromise: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[HOOK_KEY] = hookState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:tls-run-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.tlsRunHooks')]
          export function isMainModule() { return state.isMain }
        `,
      }
    }
    if (url === 'mock:tls-run-main-runner') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { runMainAsync } from ${JSON.stringify(REAL_MAIN_RUN_URL)}
          const state = globalThis[Symbol.for('vowen.test.tlsRunHooks')]
          export function runMain(fn, meta) {
            state.lastRunPromise = runMainAsync(fn, meta)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.split('?')[0] === TLS_RUN_URL) {
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:tls-run-is-main' }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:tls-run-main-runner' }
      }
    }
    return nextResolve(specifier, context)
  },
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
    pem: `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`,
    spkiSha256,
  }
}

function makeTempDir(
  t: { after: (fn: () => void) => void },
  prefix = 'vowen-tls-run-',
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

// Import module once with isMain=true and --json in an isolated temp home so entrypoint + () => main() run safely
const entryHome = mkdtempSync(
  path.join(realpathSync(os.tmpdir()), 'vowen-tls-entry-'),
)
const entryCa = createTestCaPem('EntryCA', 99)
const entryCaPath = path.join(entryHome, 'entry-ca.pem')
writeFileSync(entryCaPath, entryCa.pem, { mode: 0o600 })
const prevArgvAtLoad = process.argv
const prevEnvAtLoad = process.env
const prevExitCodeAtLoad = process.exitCode
const origHomedirAtLoad = os.homedir
os.homedir = () => entryHome
process.argv = [process.execPath, 'run.mts', '--json']
process.env = {
  ...prevEnvAtLoad,
  HOME: entryHome,
  SHELL: '/bin/fish',
  SSL_CERT_FILE: entryCaPath,
}
process.exitCode = undefined
let entryStdout = ''
const origWriteAtLoad = process.stdout.write.bind(process.stdout)
process.stdout.write = ((chunk: string | Uint8Array) => {
  if (typeof chunk !== 'string') {
    return origWriteAtLoad(chunk)
  }
  entryStdout += chunk
  return true
}) as typeof process.stdout.write
const mod = (await import(TLS_RUN_URL)) as typeof TlsRunModule
await hookState.lastRunPromise
const entrypointExitCode = process.exitCode
process.stdout.write = origWriteAtLoad
os.homedir = origHomedirAtLoad
process.argv = prevArgvAtLoad
process.env = prevEnvAtLoad
process.exitCode = prevExitCodeAtLoad
rmSync(entryHome, { recursive: true, force: true })
hookState.isMain = false

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[HOOK_KEY]
  hooks.deregister()
})

async function runWithProcessState(
  t: test.TestContext,
  options: {
    argv?: string[]
    env?: NodeJS.ProcessEnv
    homeDir?: string
  },
  fn: (helpers: { stdout: () => string }) => Promise<void>,
): Promise<void> {
  const prevArgv = process.argv
  const prevEnv = process.env
  const prevExitCode = process.exitCode
  let output = ''
  const origWrite = process.stdout.write.bind(process.stdout)
  const stdoutMock = t.mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      if (typeof chunk !== 'string') {
        return origWrite(chunk)
      }
      output += chunk
      return true
    },
  )
  const homedirMock = options.homeDir
    ? t.mock.method(os, 'homedir', () => options.homeDir!)
    : undefined
  if (options.argv) {
    process.argv = [process.execPath, 'run.mts', ...options.argv]
  }
  if (options.env) {
    process.env = options.env
  }
  process.exitCode = undefined
  try {
    await fn({ stdout: () => output })
  } finally {
    homedirMock?.mock.restore()
    stdoutMock.mock.restore()
    process.argv = prevArgv
    process.env = prevEnv
    process.exitCode = prevExitCode
  }
}

test('entrypoint guard executed runMain', () => {
  assert.equal(entrypointExitCode, 0)
  const parsed = JSON.parse(entryStdout) as { conflicts: string[] }
  assert.deepEqual(parsed.conflicts, [])
})

test('installTlsTrust installs, reuses, cleans stale bundles, and updates shell block', async t => {
  const homeDir = makeTempDir(t)
  const ca = createTestCaPem('SetupTestCA', 1)
  const caPath = path.join(homeDir, 'ca.pem')
  writeFileSync(caPath, ca.pem, { mode: 0o600 })

  const env: NodeJS.ProcessEnv = {
    SHELL: '/bin/zsh',
    SSL_CERT_FILE: caPath,
  }

  await runWithProcessState(t, { env, homeDir }, async () => {
    const first = await mod.installTlsTrust({ env, homeDir })
    assert.deepEqual(first.conflicts, [])
    assert.equal(first.shellOutcome, 'inserted')
    assert.equal(first.rcPath, path.join(homeDir, '.zshenv'))
    assert.equal(existsSync(first.statePath), true)
    assert.equal(existsSync(first.bundlePath), true)

    const second = await mod.installTlsTrust({ env, homeDir })
    assert.equal(second.shellOutcome, 'unchanged')

    // Seed an outdated shell block and stale bundle path inside trustDirectory
    writeFileSync(
      first.rcPath!,
      '# BEGIN vowen-security TLS trust (managed)\nold\n# END vowen-security TLS trust\n',
      { mode: 0o600 },
    )
    const paths = getTlsTrustPaths({ homeDir })
    const staleBundle = path.join(paths.trustDirectory, 'stale-bundle.pem')
    writeFileSync(staleBundle, ca.pem, { mode: 0o600 })
    const savedState = JSON.parse(readFileSync(first.statePath, 'utf8')) as {
      version: number
      bundlePaths: Record<string, string>
      emptyDirectoryPath: string
      sources: unknown[]
    }
    savedState.bundlePaths['NODE_EXTRA_CA_CERTS'] = staleBundle
    writeFileSync(first.statePath, JSON.stringify(savedState), { mode: 0o600 })

    const third = await mod.installTlsTrust({ env, homeDir })
    assert.equal(third.shellOutcome, 'updated')
    assert.equal(existsSync(staleBundle), false)
  })
})

test('installTlsTrust handles PURL proxy guard, unmanaged dir conflicts, unsupported shell, and atomic cleanup', async t => {
  const homeDir = makeTempDir(t)
  const ca = createTestCaPem('ConflictCA', 2)
  const caPath = path.join(homeDir, 'ca.pem')
  writeFileSync(caPath, ca.pem, { mode: 0o600 })

  await assert.rejects(
    () =>
      mod.installTlsTrust({
        env: { VOWEN_PURL_GUARD_ACTIVE_PNPM: '1' },
        homeDir,
      }),
    /cannot identify pre-PURL Guard CA inputs/u,
  )

  const conflictRes = await mod.installTlsTrust({
    env: {
      SSL_CERT_FILE: caPath,
      SSL_CERT_DIR: '/tmp/unmanaged-ssl-dir',
      GIT_SSL_CAPATH: '/tmp/unmanaged-git-dir',
    },
    homeDir,
  })
  assert.equal(conflictRes.conflicts.length, 2)
  assert.deepEqual(conflictRes.bundlePaths, {})

  // Unsupported shell -> rcPath undefined, shellOutcome undefined (uses process.env.SHELL)
  await runWithProcessState(
    t,
    { env: { SHELL: '/bin/fish', SSL_CERT_FILE: caPath }, homeDir },
    async () => {
      const fishRes = await mod.installTlsTrust({
        env: { SHELL: '/bin/fish', SSL_CERT_FILE: caPath },
        homeDir,
      })
      assert.equal(fishRes.rcPath, undefined)
      assert.equal(fishRes.shellOutcome, undefined)
    },
  )

  // With existing state and unmanaged conflict, returns oldState.bundlePaths
  const conflictWithState = await mod.installTlsTrust({
    env: {
      SSL_CERT_FILE: caPath,
      SSL_CERT_DIR: '/tmp/other-unmanaged',
    },
    homeDir,
  })
  assert.equal(conflictWithState.conflicts.length, 1)
  assert.ok(conflictWithState.bundlePaths['SSL_CERT_FILE'])

  // Trigger writePrivateAtomic catch path (rename fails when statePath is an existing directory)
  const paths = getTlsTrustPaths({ homeDir })
  rmSync(paths.statePath, { force: true })
  mkdirSync(paths.statePath, { mode: 0o700 })
  await assert.rejects(() =>
    mod.installTlsTrust({
      env: { SHELL: '/bin/zsh', SSL_CERT_FILE: caPath },
      homeDir,
    }),
  )
  const leftovers = readdirSync(paths.trustDirectory).filter(name =>
    name.startsWith('.tls-trust-'),
  )
  assert.deepEqual(leftovers, [])
})

test('applyTlsTrust returns runtime env or throws on conflicts', async t => {
  const homeDir = makeTempDir(t)
  const ca = createTestCaPem('ApplyCA', 3)
  const caPath = path.join(homeDir, 'ca.pem')
  writeFileSync(caPath, ca.pem, { mode: 0o600 })

  await runWithProcessState(
    t,
    { env: { SHELL: '/bin/zsh', SSL_CERT_FILE: caPath }, homeDir },
    async () => {
      await assert.rejects(
        () =>
          mod.applyTlsTrust({
            SSL_CERT_FILE: caPath,
            NODE_TLS_REJECT_UNAUTHORIZED: '0',
          }),
        /NODE_TLS_REJECT_UNAUTHORIZED=0/u,
      )

      const applied = await mod.applyTlsTrust({
        SHELL: '/bin/zsh',
        SSL_CERT_FILE: caPath,
      })
      assert.equal(applied[TLS_RUNTIME_DIRECTORY_KEY], '')
      assert.equal(applied[TLS_RUNTIME_CA_KEY], '')
      assert.match(applied['NODE_OPTIONS'] ?? '', /--use-openssl-ca/u)
    },
  )
})

test('main supports --json, text setup, rejected keys, conflicts, --ci, --bootstrap, and --check-bootstrap', async t => {
  const homeDir = makeTempDir(t)
  const trustedCa = createTestCaPem('TrustedCA', 4)
  const blockedCa = createTestCaPem('BlockedCA', 5)
  const caPath = path.join(homeDir, 'ca.pem')
  writeFileSync(caPath, trustedCa.pem, { mode: 0o600 })

  // 1. Unsupported arg
  await runWithProcessState(
    t,
    { argv: ['--unknown'], homeDir, env: {} },
    async () => {
      await assert.rejects(
        () => mod.main(),
        /Unsupported TLS setup argument: --unknown/u,
      )
    },
  )

  // 2. --ci combined with --json
  await runWithProcessState(
    t,
    { argv: ['--ci', '--json'], homeDir, env: {} },
    async () => {
      await assert.rejects(
        () => mod.main(),
        /--json cannot be combined with --ci or --bootstrap/u,
      )
    },
  )

  // 3. --json success
  await runWithProcessState(
    t,
    {
      argv: ['--json'],
      homeDir,
      env: { SHELL: '/bin/zsh', SSL_CERT_FILE: caPath },
    },
    async ({ stdout }) => {
      await mod.main()
      assert.equal(process.exitCode, undefined)
      const parsedOk = JSON.parse(stdout()) as {
        conflicts: string[]
        shellOutcome: string
      }
      assert.deepEqual(parsedOk.conflicts, [])
      assert.equal(parsedOk.shellOutcome, 'inserted')
    },
  )

  // 4. --json with conflicts sets process.exitCode = 1
  await runWithProcessState(
    t,
    {
      argv: ['--json'],
      homeDir,
      env: {
        SHELL: '/bin/zsh',
        SSL_CERT_FILE: caPath,
        SSL_CERT_DIR: '/tmp/unmanaged',
      },
    },
    async ({ stdout }) => {
      await mod.main()
      assert.equal(process.exitCode, 1)
      const parsedConflict = JSON.parse(stdout()) as {
        conflicts: string[]
      }
      assert.equal(parsedConflict.conflicts.length, 1)
    },
  )

  // 5. Text mode with rejected keys + shellOutcome
  const combinedPath = path.join(homeDir, 'combined.pem')
  writeFileSync(combinedPath, `${trustedCa.pem}${blockedCa.pem}`, {
    mode: 0o600,
  })
  mockDistrustedSpki(t, blockedCa.spkiSha256)
  await runWithProcessState(
    t,
    {
      argv: [],
      homeDir,
      env: { SHELL: '/bin/zsh', SSL_CERT_FILE: combinedPath },
    },
    async ({ stdout }) => {
      await mod.main()
      assert.match(stdout(), /TLS trust bundle:/u)
      assert.match(stdout(), /TLS trust state:/u)
      assert.match(stdout(), /Filtered blocked CA keys:/u)
      assert.match(stdout(), /Managed shell file/u)
    },
  )

  // 6. Text mode without supported shell
  await runWithProcessState(
    t,
    {
      argv: [],
      homeDir,
      env: { SHELL: '/bin/fish', SSL_CERT_FILE: caPath },
    },
    async ({ stdout }) => {
      await mod.main()
      assert.match(
        stdout(),
        /Persistent shell trust is unavailable for this shell/u,
      )
    },
  )

  // 7. Text mode with conflicts throws
  await runWithProcessState(
    t,
    {
      argv: [],
      homeDir,
      env: { SSL_CERT_FILE: caPath, SSL_CERT_DIR: '/tmp/bad' },
    },
    async () => {
      await assert.rejects(() => mod.main(), /unmanaged CA directory/u)
    },
  )

  // 8. --ci mode writes managed env keys
  await runWithProcessState(
    t,
    {
      argv: ['--ci'],
      homeDir,
      env: { SHELL: '/bin/zsh', SSL_CERT_FILE: caPath },
    },
    async ({ stdout }) => {
      await mod.main()
      assert.match(stdout(), /SSL_CERT_FILE=/u)
      assert.match(stdout(), /VOWEN_TLS_TRUST_RUNTIME_DIRECTORY=/u)
      assert.doesNotMatch(stdout(), /NODE_OPTIONS=/u)
    },
  )

  // 9. --bootstrap mode includes NODE_OPTIONS
  await runWithProcessState(
    t,
    {
      argv: ['--bootstrap'],
      homeDir,
      env: { SHELL: '/bin/zsh', SSL_CERT_FILE: caPath },
    },
    async ({ stdout }) => {
      await mod.main()
      assert.match(stdout(), /NODE_OPTIONS=.*--use-openssl-ca/u)
    },
  )

  // 10. --check-bootstrap fails when not ready, succeeds when bootstrapped env is present
  await runWithProcessState(
    t,
    {
      argv: ['--check-bootstrap'],
      homeDir,
      env: { SSL_CERT_FILE: caPath },
    },
    async () => {
      await assert.rejects(
        () => mod.main(),
        /TLS trust bootstrap is not ready/u,
      )
    },
  )

  let appliedEnv: NodeJS.ProcessEnv = {}
  await runWithProcessState(
    t,
    { env: { SHELL: '/bin/zsh', SSL_CERT_FILE: caPath }, homeDir },
    async () => {
      appliedEnv = await mod.applyTlsTrust()
    },
  )
  await runWithProcessState(
    t,
    {
      argv: ['--check-bootstrap'],
      homeDir,
      env: {
        ...appliedEnv,
        VOWEN_TLS_TRUST_BOOTSTRAPPED: '1',
        [TLS_RUNTIME_DIRECTORY_KEY]: '',
        [TLS_RUNTIME_CA_KEY]: '',
      },
    },
    async () => {
      await mod.main()
    },
  )
})
