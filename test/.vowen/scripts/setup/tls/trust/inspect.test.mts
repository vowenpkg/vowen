import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

import { readTlsPlatformRoots } from '../../../../../../.vowen/scripts/process/tls-platform-roots.mts'
import {
  DISTRUSTED_CA_SPKI_SHA256,
  filterTlsCertificates,
} from '../../../../../../.vowen/scripts/process/tls-policy.mts'
import { CA_SOURCE_KEYS } from '../../../../../../.vowen/scripts/setup/tls/trust/bundles.mts'
import type {
  TlsTrustSource,
  TlsTrustState,
} from '../../../../../../.vowen/scripts/setup/tls/trust/bundles.mts'
import { ensureTlsTrustDisabledCaDirectory } from '../../../../../../.vowen/scripts/setup/tls/trust/disabled-ca-directory.mts'
import { inspectTlsTrust } from '../../../../../../.vowen/scripts/setup/tls/trust/inspect.mts'
import { getTlsTrustPaths } from '../../../../../../.vowen/scripts/setup/tls/trust/paths.mts'
import {
  createRuntimeTlsTrust,
  TLS_RUNTIME_DIRECTORY_KEY,
} from '../../../../../../.vowen/scripts/setup/tls/trust/runtime-bundles.mts'
import {
  installShellBlock,
  managedShellBlock,
} from '../../../../../../.vowen/scripts/setup/tls/trust/shell.mts'
import { TLS_TRUST_STATE_VERSION } from '../../../../../../.vowen/scripts/setup/tls/trust/state.mts'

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

function sha256(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex')
}

function makeTempHome(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(
    path.join(realpathSync(os.tmpdir()), 'vowen-tls-inspect-'),
    { mode: 0o700 },
  )
  chmodSync(dir, 0o700)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function withShellEnv(
  t: { after: (fn: () => void) => void },
  shell: string | undefined,
): void {
  const hadShell = 'SHELL' in process.env
  const previousShell = process.env['SHELL']
  t.after(() => {
    if (hadShell) {
      process.env['SHELL'] = previousShell
    } else {
      delete process.env['SHELL']
    }
  })
  if (shell === undefined) {
    delete process.env['SHELL']
  } else {
    process.env['SHELL'] = shell
  }
}

async function setupHealthyTrustHome(
  homeDir: string,
  caPem: string,
  options: {
    installRc?: boolean
    sources?: TlsTrustSource[]
  } = {},
): Promise<{
  bundlePaths: Record<string, string>
  env: NodeJS.ProcessEnv
  paths: ReturnType<typeof getTlsTrustPaths>
  sourceFile: string
  state: TlsTrustState
}> {
  const paths = getTlsTrustPaths({ homeDir })
  mkdirSync(paths.trustDirectory, { recursive: true, mode: 0o700 })
  chmodSync(paths.trustDirectory, 0o700)

  await ensureTlsTrustDisabledCaDirectory(paths.emptyDirectoryPath)

  const sourceFile = path.join(homeDir, 'input-ca.pem')
  const sourceBody = `${caPem}\n`
  writeFileSync(sourceFile, sourceBody, { mode: 0o600 })

  const bundlePaths: Record<string, string> = {}
  for (const key of CA_SOURCE_KEYS) {
    const file = path.join(
      paths.trustDirectory,
      key === 'SSL_CERT_FILE'
        ? 'ca-bundle.pem'
        : `${key.toLowerCase().replaceAll('_', '-')}.pem`,
    )
    writeFileSync(file, sourceBody, { mode: 0o600 })
    bundlePaths[key] = file
  }

  const state: TlsTrustState = {
    version: TLS_TRUST_STATE_VERSION,
    bundlePaths,
    emptyDirectoryPath: paths.emptyDirectoryPath,
    sources: options.sources ?? [
      {
        kind: 'file',
        name: 'SSL_CERT_FILE',
        path: sourceFile,
        sha256: sha256(sourceBody),
      },
    ],
  }
  writeFileSync(paths.statePath, JSON.stringify(state, null, 2), {
    mode: 0o600,
  })

  if (options.installRc !== false && paths.rcPath) {
    const block = managedShellBlock(paths.emptyDirectoryPath, bundlePaths)
    await installShellBlock(paths.rcPath, block)
  }

  const env: NodeJS.ProcessEnv = {
    NODE_OPTIONS: '--use-openssl-ca',
    SSL_CERT_DIR: paths.emptyDirectoryPath,
    GIT_SSL_CAPATH: paths.emptyDirectoryPath,
    ...bundlePaths,
  }
  return { bundlePaths, env, paths, sourceFile, state }
}

describe('inspectTlsTrust', () => {
  it('reports missing state when persistent state file is absent', async t => {
    const homeDir = makeTempHome(t)
    const paths = getTlsTrustPaths({ homeDir })

    const result = await inspectTlsTrust({ homeDir, env: {} })
    assert.equal(result.state, undefined)
    assert.equal(result.findings.length, 1)
    assert.equal(
      result.findings[0]?.saw,
      'Persistent filtered CA state is missing or unreadable.',
    )
    assert.equal(result.findings[0]?.where, paths.statePath)
    assert.equal(result.findings[0]?.fixable, true)
  })

  it('passes with zero findings for a healthy managed setup and default options', async t => {
    const homeDir = makeTempHome(t)
    withShellEnv(t, '/bin/zsh')
    const ca = createTestCaPem('Healthy CA', 1)
    const { env, state } = await setupHealthyTrustHome(homeDir, ca.pem)

    const result = await inspectTlsTrust({ homeDir, env })
    assert.deepEqual(result.findings, [])
    assert.deepEqual(result.state, state)

    // Verify default options (os.homedir() and process.env)
    t.mock.method(os, 'homedir', () => homeDir)
    const savedEnv = { ...process.env }
    t.after(() => {
      for (const key of Object.keys(process.env)) {
        if (!(key in savedEnv)) {
          delete process.env[key]
        }
      }
      Object.assign(process.env, savedEnv)
    })
    Object.assign(process.env, env)
    const defaultResult = await inspectTlsTrust()
    assert.deepEqual(defaultResult.findings, [])
  })

  it('supports active runtime firewall trust and flags mismatched runtime trust', async t => {
    const homeDir = makeTempHome(t)
    withShellEnv(t, '/bin/zsh')
    const persistentCa = createTestCaPem('Persistent CA', 1)
    const proxyCa = createTestCaPem('Proxy CA', 2)
    const { bundlePaths, env, paths } = await setupHealthyTrustHome(
      homeDir,
      persistentCa.pem,
    )

    const proxyCaFile = path.join(homeDir, 'proxy-ca.pem')
    writeFileSync(proxyCaFile, `${proxyCa.pem}\n`, { mode: 0o600 })

    const runtimeEnv = await createRuntimeTlsTrust(
      {
        NODE_OPTIONS: '--use-openssl-ca',
        SSL_CERT_DIR: paths.emptyDirectoryPath,
        GIT_SSL_CAPATH: paths.emptyDirectoryPath,
      },
      bundlePaths,
      proxyCaFile,
      { directoryRoot: homeDir },
    )
    const okResult = await inspectTlsTrust({ homeDir, env: runtimeEnv })
    assert.deepEqual(okResult.findings, [])

    const badRuntimeDir = path.join(homeDir, 'bad-runtime-dir')
    mkdirSync(badRuntimeDir, { mode: 0o700 })
    const badResult = await inspectTlsTrust({
      homeDir,
      env: { ...env, [TLS_RUNTIME_DIRECTORY_KEY]: badRuntimeDir },
    })
    assert.ok(
      badResult.findings.some(
        finding =>
          finding.saw ===
            'Active firewall trust does not match the filtered persistent sources.' &&
          finding.where === badRuntimeDir &&
          !finding.fixable,
      ),
    )
  })

  it('detects blocked keys, bad permissions, mismatched env, missing bundles, and unsafe directory', async t => {
    const homeDir = makeTempHome(t)
    withShellEnv(t, '/bin/zsh')
    const ca1 = createTestCaPem('Bundle CA 1', 1)
    const ca2 = createTestCaPem('Bundle CA 2', 2)
    const { bundlePaths, env, paths } = await setupHealthyTrustHome(
      homeDir,
      ca1.pem,
    )

    // 1. Missing bundle, non-private permissions, and env mismatch
    chmodSync(bundlePaths['GIT_SSL_CAINFO']!, 0o644)
    rmSync(bundlePaths['CURL_CA_BUNDLE']!)
    const badEnv = {
      ...env,
      CARGO_HTTP_CAINFO: path.join(homeDir, 'other-ca.pem'),
    }
    writeFileSync(path.join(homeDir, 'other-ca.pem'), `${ca1.pem}\n`, {
      mode: 0o600,
    })

    // Add extra file in emptyDirectoryPath
    writeFileSync(path.join(paths.emptyDirectoryPath, 'rogue.pem'), 'rogue', {
      mode: 0o600,
    })

    const result1 = await inspectTlsTrust({ homeDir, env: badEnv })
    const saws1 = result1.findings.map(finding => finding.saw)
    assert.ok(saws1.includes('Managed CA bundle permissions are not private.'))
    assert.ok(
      saws1.includes('Managed CA bundle is missing, unsafe, or invalid.'),
    )
    assert.ok(
      saws1.includes(
        'CARGO_HTTP_CAINFO does not point to its managed filtered bundle.',
      ),
    )
    assert.ok(
      saws1.includes('CARGO_HTTP_CAINFO points to an unfiltered trust source.'),
    )
    assert.ok(
      saws1.includes(
        'Managed disabled CA directory is missing, unsafe, or contains unrecognized files.',
      ),
    )

    // 2. Blocked certificate key inside a managed bundle
    chmodSync(bundlePaths['GIT_SSL_CAINFO']!, 0o600)
    writeFileSync(bundlePaths['CURL_CA_BUNDLE']!, `${ca1.pem}\n`, {
      mode: 0o600,
    })
    writeFileSync(bundlePaths['SSL_CERT_FILE']!, `${ca1.pem}\n${ca2.pem}\n`, {
      mode: 0o600,
    })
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
              ca2.spkiSha256
          ) {
            return distrustedDigest
          }
          return actual
        },
      }
    })

    const result2 = await inspectTlsTrust({ homeDir, env })
    assert.ok(
      result2.findings.some(
        finding =>
          finding.saw ===
            'Managed CA bundle contains blocked certificate keys.' &&
          finding.where === bundlePaths['SSL_CERT_FILE'],
      ),
    )
  })

  it('detects changes across file, optional-missing, and node-ca sources', async t => {
    const homeDir = makeTempHome(t)
    withShellEnv(t, '/bin/zsh')
    const ca1 = createTestCaPem('Source CA 1', 1)
    const ca2 = createTestCaPem('Source CA 2', 2)

    const bundledRoots = filterTlsCertificates(
      await readTlsPlatformRoots('bundled'),
      { requireNonEmpty: false, skipNonCa: true },
    ).pem
    const systemEnvironment = {
      SSL_CERT_FILE: null,
      SSL_CERT_DIR: null,
    } as const
    const systemRoots = filterTlsCertificates(
      await readTlsPlatformRoots('system', { environment: systemEnvironment }),
      { requireNonEmpty: false, skipNonCa: true },
    ).pem

    const missingFile = path.join(homeDir, 'was-missing.pem')
    const changedFile = path.join(homeDir, 'changed.pem')
    const removedFile = path.join(homeDir, 'removed.pem')
    writeFileSync(changedFile, `${ca1.pem}\n`, { mode: 0o600 })
    writeFileSync(removedFile, `${ca1.pem}\n`, { mode: 0o600 })

    const sources: TlsTrustSource[] = [
      {
        kind: 'node-ca',
        name: 'bundled',
        sha256: sha256(bundledRoots),
      },
      {
        kind: 'node-ca',
        name: 'system',
        environment: systemEnvironment,
        sha256: sha256(systemRoots),
      },
      {
        kind: 'file',
        name: 'SSL_CERT_FILE',
        path: missingFile,
        sha256: 'missing',
      },
      {
        kind: 'file',
        name: 'GIT_SSL_CAINFO',
        path: changedFile,
        sha256: sha256(`${ca1.pem}\n`),
      },
      {
        kind: 'file',
        name: 'CURL_CA_BUNDLE',
        path: removedFile,
        sha256: sha256(`${ca1.pem}\n`),
      },
      {
        kind: 'file',
        name: 'NO_PATH_SKIPPED',
        sha256: 'ignored',
      },
    ]

    const { env, paths, state } = await setupHealthyTrustHome(
      homeDir,
      ca1.pem,
      { sources },
    )

    // Matching state -> zero findings
    const clean = await inspectTlsTrust({ homeDir, env })
    assert.deepEqual(clean.findings, [])

    // Mutate file sources and node-ca digest
    writeFileSync(missingFile, `${ca2.pem}\n`, { mode: 0o600 })
    writeFileSync(changedFile, `${ca2.pem}\n`, { mode: 0o600 })
    rmSync(removedFile)
    state.sources[0] = {
      kind: 'node-ca',
      name: 'bundled',
      sha256: '0'.repeat(64),
    }
    writeFileSync(paths.statePath, JSON.stringify(state, null, 2), {
      mode: 0o600,
    })

    const mutated = await inspectTlsTrust({ homeDir, env })
    const saws = mutated.findings.map(finding => finding.saw)
    assert.ok(
      saws.includes(
        'Node platform CA source changed since the bundle was built.',
      ),
    )
    assert.ok(saws.includes(`TLS source changed: ${missingFile}`))
    assert.ok(saws.includes(`TLS source changed: ${changedFile}`))
    assert.ok(saws.includes(`TLS source is no longer readable: ${removedFile}`))
  })

  it('reports environment conflicts, missing vars, shell rc issues, unsupported shells, and win32 notice', async t => {
    const homeDir = makeTempHome(t)
    withShellEnv(t, '/bin/zsh')
    const ca = createTestCaPem('Env CA', 1)
    const { bundlePaths, paths } = await setupHealthyTrustHome(
      homeDir,
      ca.pem,
      { installRc: false },
    )

    // 1. Missing rc file + missing NODE_OPTIONS --use-openssl-ca + conflict NODE_TLS_REJECT_UNAUTHORIZED=0 + bad GIT_SSL_CAPATH/SSL_CERT_FILE/SSL_CERT_DIR
    const savedExecArgv = [...process.execArgv]
    process.execArgv = process.execArgv.filter(
      arg => arg !== '--use-openssl-ca',
    )
    t.after(() => {
      process.execArgv = savedExecArgv
    })
    const envWithConflicts: NodeJS.ProcessEnv = {
      ...bundlePaths,
      NODE_OPTIONS: '',
      NODE_TLS_REJECT_UNAUTHORIZED: '0',
      GIT_SSL_CAPATH: path.join(homeDir, 'unmanaged-capath'),
      SSL_CERT_FILE: path.join(homeDir, 'wrong-cert.pem'),
      SSL_CERT_DIR: path.join(homeDir, 'wrong-cert-dir'),
    }
    const res1 = await inspectTlsTrust({ homeDir, env: envWithConflicts })
    assert.ok(
      res1.findings.some(
        finding =>
          finding.saw ===
            'Managed shell trust file is missing or unreadable.' &&
          finding.where === paths.rcPath,
      ),
    )
    assert.ok(
      res1.findings.some(
        finding =>
          finding.saw ===
            'Node startup options must include --use-openssl-ca.' &&
          finding.fixable,
      ),
    )
    assert.ok(
      res1.findings.some(
        finding =>
          finding.saw ===
            'NODE_TLS_REJECT_UNAUTHORIZED=0 disables TLS certificate checks.' &&
          finding.fixable,
      ),
    )
    assert.ok(
      res1.findings.some(
        finding =>
          finding.saw === 'GIT_SSL_CAPATH names an unmanaged CA directory.' &&
          !finding.fixable,
      ),
    )
    assert.ok(
      res1.findings.some(
        finding =>
          finding.saw ===
            'SSL_CERT_FILE does not point to the managed filtered replacement bundle.' &&
          finding.fixable,
      ),
    )
    assert.ok(
      res1.findings.some(
        finding =>
          finding.saw ===
            'SSL_CERT_DIR does not point to the managed disabled CA directory.' &&
          finding.fixable,
      ),
    )

    // 2. Modified rc file + missing GIT_SSL_CAPATH
    writeFileSync(paths.rcPath!, '# modified shell rc\n', { mode: 0o600 })
    const res2 = await inspectTlsTrust({
      homeDir,
      env: {
        ...bundlePaths,
        NODE_OPTIONS: '--use-openssl-ca',
        SSL_CERT_DIR: paths.emptyDirectoryPath,
      },
    })
    assert.ok(
      res2.findings.some(
        finding =>
          finding.saw ===
          'Managed shell trust block is missing or has changed.',
      ),
    )
    assert.ok(
      res2.findings.some(
        finding =>
          finding.saw ===
            'GIT_SSL_CAPATH does not point to the managed disabled CA directory.' &&
          finding.fixable,
      ),
    )

    // 3. Unsupported shell + win32 platform notice
    withShellEnv(t, '/bin/fish')
    const originalPlatform = Object.getOwnPropertyDescriptor(
      process,
      'platform',
    )
    Object.defineProperty(process, 'platform', {
      value: 'win32',
      configurable: true,
    })
    t.after(() => {
      if (originalPlatform) {
        Object.defineProperty(process, 'platform', originalPlatform)
      }
    })

    const res3 = await inspectTlsTrust({
      homeDir,
      env: {
        ...bundlePaths,
        NODE_OPTIONS: '--use-openssl-ca',
        SSL_CERT_DIR: paths.emptyDirectoryPath,
        GIT_SSL_CAPATH: paths.emptyDirectoryPath,
      },
    })
    assert.ok(
      res3.findings.some(
        finding =>
          finding.saw ===
            'Persistent shell trust is not supported for this shell.' &&
          !finding.fixable,
      ),
    )
    assert.ok(
      res3.findings.some(
        finding =>
          finding.saw ===
            'Windows shell persistence is not implemented; only this bootstrap process can use the filtered bundle.' &&
          !finding.fixable,
      ),
    )
  })

  it('flags NODE_EXTRA_CA_CERTS when state has empty NODE_EXTRA_CA_CERTS bundle path', async t => {
    const homeDir = makeTempHome(t)
    withShellEnv(t, '/bin/zsh')
    const ca = createTestCaPem('Extra CA', 1)
    const { bundlePaths, env, paths, state } = await setupHealthyTrustHome(
      homeDir,
      ca.pem,
    )

    const emptyExtraState: TlsTrustState = {
      ...state,
      bundlePaths: {
        ...bundlePaths,
        NODE_EXTRA_CA_CERTS: '',
      },
    }
    writeFileSync(paths.statePath, JSON.stringify(emptyExtraState, null, 2), {
      mode: 0o600,
    })

    const subDir = path.join(paths.trustDirectory, 'cwd-check')
    mkdirSync(subDir, { mode: 0o700 })
    const savedCwd = process.cwd()
    t.after(() => process.chdir(savedCwd))
    process.chdir(subDir)

    const res = await inspectTlsTrust({ homeDir, env })
    assert.ok(
      res.findings.some(
        finding =>
          finding.saw ===
            'NODE_EXTRA_CA_CERTS remains an unfiltered extra bundle.' &&
          finding.where === 'NODE_EXTRA_CA_CERTS',
      ),
    )
  })
})
