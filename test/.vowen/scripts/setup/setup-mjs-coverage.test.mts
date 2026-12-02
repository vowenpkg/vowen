import assert from 'node:assert/strict'
import * as realChildProcess from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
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
import test, { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface MockSpawnResult {
  status: number | null
  stdout?: string
  stderr?: string
  error?: Error
}

type SpawnHandler = (
  command: string,
  args?: readonly string[],
  options?: realChildProcess.SpawnSyncOptions,
) => MockSpawnResult

const tempHome = mkdtempSync(path.join(os.tmpdir(), 'vowen-setup-mjs-home-'))

const MOCK_KEY = Symbol.for('vowen.test.setupMjsMocks')
const mockState: {
  homedir: string
  readToolsOverride?: string
  spawnSync?: SpawnHandler
} = {
  homedir: tempHome,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:setup-mjs-os') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realOs from 'node:os'
          const state = globalThis[Symbol.for('vowen.test.setupMjsMocks')]
          const homedir = () => state.homedir
          export * from 'node:os'
          export { homedir }
          export default { ...realOs, homedir }
        `,
      }
    }
    if (url === 'mock:setup-mjs-cp') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realCp from 'node:child_process'
          const state = globalThis[Symbol.for('vowen.test.setupMjsMocks')]
          export * from 'node:child_process'
          export function spawnSync(command, args = [], options) {
            if (state.spawnSync) {
              return state.spawnSync(command, args, options)
            }
            return realCp.spawnSync(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:setup-mjs-pnpm-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.setupMjsMocks')]
          export * from 'node:fs'
          export function readFileSync(filePath, options) {
            if (
              state.readToolsOverride !== undefined &&
              typeof filePath === 'string' &&
              filePath.endsWith('external-tools.json')
            ) {
              return state.readToolsOverride
            }
            return realFs.readFileSync(filePath, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.includes('/.vowen/scripts/setup/')) {
      if (specifier === 'node:os') {
        return { shortCircuit: true, url: 'mock:setup-mjs-os' }
      }
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:setup-mjs-cp' }
      }
      if (
        specifier === 'node:fs' &&
        context.parentURL.endsWith('/.vowen/scripts/setup/lib/install-pnpm.mts')
      ) {
        return { shortCircuit: true, url: 'mock:setup-mjs-pnpm-fs' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  BIN_DIR,
  PNPM_DIR,
  RACK_DIR,
  TOOLS_FILE,
  compareVersions,
  detectPlatform,
  findRepoRoot,
  installTool,
  isPurlGuardShim,
  nodeOut,
  rackedBinFor,
  resolveReal,
  rustupProxyFor,
} = await import('../../../../.vowen/scripts/setup/lib/bootstrap-common.mts')
const { errorMessage } =
  await import('../../../../.vowen/scripts/setup/lib/error-message.mts')
const { installFff } =
  await import('../../../../.vowen/scripts/setup/lib/install-fff.mts')
const {
  installMise,
  miseInstallPlan,
  misePolicyEnvironment,
  vowenMinimumReleaseAgeMinutes,
} = await import('../../../../.vowen/scripts/setup/lib/install-mise.mts')
const { installNpm } =
  await import('../../../../.vowen/scripts/setup/lib/install-npm.mts')
const { installPgbot, pgbotExecutableName, pgbotReleaseUrl } =
  await import('../../../../.vowen/scripts/setup/lib/install-pgbot.mts')
const { installPnpm } =
  await import('../../../../.vowen/scripts/setup/lib/install-pnpm.mts')
const { installCachedPnpm, pnpmArchivePath, pnpmExtractionCommand } =
  await import('../../../../.vowen/scripts/setup/lib/pnpm/cache.mts')
const { verifyManagedPnpm } =
  await import('../../../../.vowen/scripts/setup/lib/pnpm-path.mts')
const { readPnpmLockIntegrity } =
  await import('../../../../.vowen/scripts/setup/lib/read-package-integrity.mts')
const {
  bootstrapZeroDepPackages,
  isDeclaredDependency,
  validateZeroDepManifest,
} =
  await import('../../../../.vowen/scripts/setup/bootstrap/zero-dep-packages.mts')
const { installPurlGuardRuntimeSync, pnpmProxyShimLines } =
  await import('../../../../.vowen/scripts/setup/vpg/tools.mts')

class ExitSignal extends Error {
  code: number | undefined
  constructor(code: number | undefined) {
    super(`process.exit(${String(code)})`)
    this.code = code
  }
}

test.after(() => {
  rmSync(tempHome, { recursive: true, force: true })
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function sriSha512(bytes: Buffer | string): string {
  return `sha512-${createHash('sha512').update(bytes).digest('base64')}`
}

function withSilencedConsole(t: test.TestContext): void {
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
}

describe('error-message.mjs', () => {
  it('extracts messages from Errors, primitives, and empty/object fallbacks', () => {
    assert.equal(errorMessage(new Error('boom')), 'boom')
    assert.equal(errorMessage(new Error('')), 'Unknown error')
    assert.equal(errorMessage(null), 'Unknown error')
    assert.equal(errorMessage(undefined), 'Unknown error')
    assert.equal(errorMessage(''), 'Unknown error')
    assert.equal(errorMessage({}), 'Unknown error')
    assert.equal(errorMessage('plain text'), 'plain text')
    assert.equal(errorMessage(42), '42')
    assert.equal(errorMessage({ toString: () => 'custom' }), 'custom')
  })
})

describe('jq.mjs CLI', () => {
  const jqPath = fileURLToPath(
    new URL('../../../../.vowen/scripts/setup/lib/jq.mts', import.meta.url),
  )

  it('reads stdin, formats non-strings as JSON, and exits 1 on missing/empty/non-object keys', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-jq-test-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const jsonFile = path.join(dir, 'data.json')
    writeFileSync(
      jsonFile,
      JSON.stringify({ empty: '', str: 'hello', nested: { n: 7 } }),
    )

    const emptyRes = realChildProcess.spawnSync(
      process.execPath,
      [jqPath, jsonFile, 'empty'],
      { encoding: 'utf8' },
    )
    assert.equal(emptyRes.status, 1)

    const nonObjRes = realChildProcess.spawnSync(
      process.execPath,
      [jqPath, jsonFile, 'str', 'bad'],
      { encoding: 'utf8' },
    )
    assert.equal(nonObjRes.status, 1)

    const stdinRes = realChildProcess.spawnSync(
      process.execPath,
      [jqPath, '-', 'nested', 'n'],
      { encoding: 'utf8', input: '{"nested":{"n":42}}' },
    )
    assert.equal(stdinRes.status, 0, stdinRes.stderr)
    assert.equal(stdinRes.stdout.trim(), '42')
  })
})

describe('read-package-integrity.mjs', () => {
  const rpiPath = fileURLToPath(
    new URL(
      '../../../../.vowen/scripts/setup/lib/read-package-integrity.mts',
      import.meta.url,
    ),
  )

  it('parses quoted and bare keys and resets state on top-level YAML sections', () => {
    const lock = [
      'lockfileVersion: "9.0"',
      'packages:',
      '  pkg-a@1.0.0:',
      '    resolution: {integrity: sha512-aaa}',
      'snapshots:',
      '  pkg-b@2.0.0:',
      '    resolution: {integrity: sha512-wrong}',
      'packages:',
      "  '@scope/pkg-c@3.0.0':",
      '    resolution: {integrity: "sha512-ccc"}',
      '  "pkg-d@4.0.0":',
      "    resolution: {integrity: 'sha512-ddd'}",
    ].join('\n')

    assert.equal(readPnpmLockIntegrity(lock, 'pkg-a', '1.0.0'), 'sha512-aaa')
    assert.equal(readPnpmLockIntegrity(lock, 'pkg-b', '2.0.0'), undefined)
    assert.equal(
      readPnpmLockIntegrity(lock, '@scope/pkg-c', '3.0.0'),
      'sha512-ccc',
    )
    assert.equal(readPnpmLockIntegrity(lock, 'pkg-d', '4.0.0'), 'sha512-ddd')
    assert.equal(readPnpmLockIntegrity(lock, 'missing', '1.0.0'), undefined)
  })

  it('runs CLI main for usage errors, missing lockfile, matching entry, and absent entry', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rpi-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const usage = realChildProcess.spawnSync(process.execPath, [rpiPath], {
      cwd: dir,
      encoding: 'utf8',
    })
    assert.equal(usage.status, 2)
    assert.match(usage.stderr, /Usage: node read-package-integrity\.mjs/u)

    const noLock = realChildProcess.spawnSync(
      process.execPath,
      [rpiPath, 'foo', '1.0.0'],
      { cwd: dir, encoding: 'utf8' },
    )
    assert.equal(noLock.status, 0)
    assert.equal(noLock.stdout, '')

    writeFileSync(
      path.join(dir, 'pnpm-lock.yaml'),
      "packages:\n  'foo@1.0.0':\n    resolution: {integrity: sha512-xyz}\n",
    )

    const found = realChildProcess.spawnSync(
      process.execPath,
      [rpiPath, 'foo', '1.0.0'],
      { cwd: dir, encoding: 'utf8' },
    )
    assert.equal(found.status, 0)
    assert.equal(found.stdout, 'sha512-xyz')

    const missing = realChildProcess.spawnSync(
      process.execPath,
      [rpiPath, 'bar', '1.0.0'],
      { cwd: dir, encoding: 'utf8' },
    )
    assert.equal(missing.status, 0)
    assert.equal(missing.stdout, '')
  })
})

describe('tools-purl-guard.mjs and pnpm-path.mjs uncovered branches', () => {
  it('installPurlGuardRuntimeSync throws on spawn error or non-zero exit and supports windows', t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-tpp-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))

    assert.throws(
      () =>
        installPurlGuardRuntimeSync(root, root, false, {
          spawnSync: () => ({ status: 1 }),
        }),
      /Could not download the current Vowen PURL Guard platform asset/u,
    )
    assert.throws(
      () =>
        installPurlGuardRuntimeSync(root, root, false, {
          spawnSync: () => ({ error: new Error('enoent'), status: null }),
        }),
      /Could not download the current Vowen PURL Guard platform asset/u,
    )

    const winProxy = installPurlGuardRuntimeSync(root, root, true, {
      spawnSync: () => ({ status: 0 }),
    })
    assert.equal(winProxy, path.join(root, 'bin', 'vowen-purl-guard.exe'))

    const defaultPlatformLines = pnpmProxyShimLines({
      real: '/tools/pnpm',
      proxy: '/runtime/bin/vowen-purl-guard',
      version: '12.23.0',
    })
    assert.ok(defaultPlatformLines.length > 0)
  })

  it('verifyManagedPnpm throws recoverable error when managed rack binary fails', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-rack-err-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const manifest = path.join(dir, 'tools.json')
    writeFileSync(manifest, '{"tools":{"pnpm":{"version":"12.23.0"}}}')
    const rackDir = path.join(dir, 'rack')
    const binDir = path.join(dir, 'bin')
    mkdirSync(rackDir, { recursive: true })
    mkdirSync(binDir, { recursive: true })

    assert.throws(
      () => verifyManagedPnpm({ manifest, rackDir }, 'linux', {}, binDir),
      (err: NodeJS.ErrnoException) =>
        err.code === 'ERR_MANAGED_PNPM_SETUP_REQUIRED' &&
        /missing or unreadable/u.test(err.message),
    )

    const rackPnpm = path.join(rackDir, 'pnpm')
    writeFileSync(rackPnpm, '#!/bin/sh\necho 12.0.0\n')
    chmodSync(rackPnpm, 0o755)
    assert.throws(
      () => verifyManagedPnpm({ manifest, rackDir }, 'linux', {}, binDir),
      (err: NodeJS.ErrnoException) =>
        err.code === 'ERR_MANAGED_PNPM_SETUP_REQUIRED' &&
        /Saw: 12\.0\.0; wanted: 12\.23\.0/u.test(err.message),
    )
  })
})

describe('bootstrap-common.mjs', () => {
  it('covers findRepoRoot, nodeOut, detectPlatform, installTool, compareVersions, rackedBinFor, rustupProxyFor, resolveReal, and isPurlGuardShim', t => {
    withSilencedConsole(t)
    t.after(() => {
      mockState.spawnSync = undefined
    })

    const fsRoot = path.parse(process.cwd()).root
    assert.equal(findRepoRoot(fsRoot), fsRoot)

    assert.equal(compareVersions('1.2', '1.2.0'), 0)
    assert.equal(compareVersions('1.2.3', '1.2.4'), -1)
    assert.equal(compareVersions('2.0.0', '1.9.9'), 1)
    assert.equal(compareVersions('1.0.0-alpha', '1.0.0'), 0)

    mockState.spawnSync = () => ({ status: 0, stdout: ' darwin-arm64 \n' })
    assert.equal(detectPlatform(), 'darwin-arm64')

    mockState.spawnSync = () => ({ status: 0, stdout: undefined })
    assert.equal(nodeOut('dummy.mjs', []), undefined)

    t.mock.method(process, 'exit', (code?: number) => {
      throw new ExitSignal(code)
    })
    mockState.spawnSync = () => ({ status: 1, stdout: '' })
    assert.throws(
      () => detectPlatform(),
      err => err instanceof ExitSignal && err.code === 1,
    )

    mockState.spawnSync = (_cmd, args) => {
      assert.ok(args?.includes('my-bin'))
      return { status: 0 }
    }
    assert.equal(installTool('https://x', 'sha512-x', '/tmp/d', 'my-bin'), true)

    mockState.spawnSync = (_cmd, args) => {
      assert.equal(args?.length, 4)
      return { status: 1 }
    }
    assert.equal(installTool('https://x', 'sha512-x', '/tmp/d'), false)

    // rackedBinFor
    assert.equal(rackedBinFor('other'), '')
    assert.equal(rackedBinFor('pnpm'), '')
    mkdirSync(PNPM_DIR, { recursive: true })
    const pnpmBin = path.join(PNPM_DIR, 'pnpm')
    writeFileSync(pnpmBin, '#!/bin/sh\n')
    assert.equal(rackedBinFor('pnpm'), pnpmBin)
    assert.equal(resolveReal('pnpm'), pnpmBin)

    // npm missing pin vs present binary
    mockState.spawnSync = () => ({ status: 1 })
    assert.equal(rackedBinFor('npm'), '')
    mockState.spawnSync = () => ({ status: 0, stdout: '12.2.2\n' })
    assert.equal(rackedBinFor('npm'), '')
    const npmCli = path.join(
      RACK_DIR,
      'npm',
      '12.2.2',
      'package',
      'bin',
      'npm-cli.js',
    )
    mkdirSync(path.dirname(npmCli), { recursive: true })
    writeFileSync(npmCli, '#!/usr/bin/env node\n')
    assert.equal(rackedBinFor('npm'), npmCli)
    assert.equal(resolveReal('npm'), npmCli)

    // uv missing pin, missing dir, file-instead-of-dir (readdir throws), direct, subdir, empty dir
    mockState.spawnSync = () => ({ status: 1 })
    assert.equal(rackedBinFor('uv'), '')
    mockState.spawnSync = () => ({ status: 0, stdout: '0.9.0\n' })
    assert.equal(rackedBinFor('uv'), '')

    const uvBase = path.join(RACK_DIR, 'uv')
    mkdirSync(uvBase, { recursive: true })
    const uvVer = path.join(uvBase, '0.9.0')
    writeFileSync(uvVer, 'not-a-dir')
    assert.equal(rackedBinFor('uv'), '')
    rmSync(uvVer)

    mkdirSync(uvVer, { recursive: true })
    assert.equal(rackedBinFor('uv'), '')

    const uvNested = path.join(uvVer, 'uv-aarch64', 'uv')
    mkdirSync(path.dirname(uvNested), { recursive: true })
    writeFileSync(uvNested, 'bin')
    assert.equal(rackedBinFor('uv'), uvNested)

    const uvDirect = path.join(uvVer, 'uv')
    writeFileSync(uvDirect, 'bin')
    assert.equal(rackedBinFor('uv'), uvDirect)

    // rustupProxyFor + isPurlGuardShim + resolveReal PATH walk
    const prevCargoHome = process.env.CARGO_HOME
    const prevPath = process.env.PATH
    t.after(() => {
      if (prevCargoHome === undefined) {
        delete process.env.CARGO_HOME
      } else {
        process.env.CARGO_HOME = prevCargoHome
      }
      process.env.PATH = prevPath
    })

    assert.equal(rustupProxyFor('git'), '')
    const cargoHome = path.join(tempHome, 'cargo-home')
    const cargoProxy = path.join(cargoHome, 'bin', 'cargo')
    mkdirSync(path.dirname(cargoProxy), { recursive: true })
    process.env.CARGO_HOME = cargoHome
    assert.equal(rustupProxyFor('cargo'), '')

    writeFileSync(cargoProxy, '#!/bin/sh\necho cargo\n')
    chmodSync(cargoProxy, 0o644)
    assert.equal(rustupProxyFor('cargo'), '')
    chmodSync(cargoProxy, 0o755)
    assert.equal(rustupProxyFor('cargo'), cargoProxy)
    assert.equal(resolveReal('cargo'), cargoProxy)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-bc-path-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const hugeFile = path.join(dir, 'huge')
    writeFileSync(hugeFile, Buffer.alloc(9000, 'a'))
    assert.equal(isPurlGuardShim(hugeFile), false)
    assert.equal(isPurlGuardShim(path.join(dir, 'nope')), false)

    const shimDir = path.join(dir, 'shims')
    const realDir = path.join(dir, 'real')
    mkdirSync(BIN_DIR, { recursive: true })
    mkdirSync(shimDir, { recursive: true })
    mkdirSync(realDir, { recursive: true })

    const binDirTool = path.join(BIN_DIR, 'sample-tool')
    writeFileSync(binDirTool, '#!/bin/sh\n')
    chmodSync(binDirTool, 0o755)

    const purlShimTool = path.join(shimDir, 'sample-tool')
    writeFileSync(purlShimTool, '#!/bin/sh\nVOWEN_PURL_GUARD_ACTIVE_SAMPLE=1\n')
    chmodSync(purlShimTool, 0o755)

    const realTool = path.join(realDir, 'sample-tool')
    writeFileSync(realTool, '#!/bin/sh\n')
    chmodSync(realTool, 0o755)

    process.env.PATH = [BIN_DIR, shimDir, realDir].join(path.delimiter)
    assert.equal(resolveReal('sample-tool'), realTool)
    assert.equal(resolveReal('definitely-missing-tool'), '')
  })
})

describe('install-fff.mjs, install-npm.mjs, install-pgbot.mjs, install-mise.mjs', () => {
  it('installFff covers missing pin, install failure, fresh install, and already installed', t => {
    withSilencedConsole(t)
    t.after(() => {
      mockState.spawnSync = undefined
    })

    assert.equal(installFff('unknown-platform'), undefined)

    const fffBin = path.join(RACK_DIR, 'fff', '0.11.0', 'fff-mcp')
    rmSync(path.dirname(fffBin), { recursive: true, force: true })

    mockState.spawnSync = (cmd, args) => {
      if (args?.[0]?.endsWith('jq.mjs')) {
        return realChildProcess.spawnSync(cmd, args, { encoding: 'utf8' })
      }
      return { status: 1 }
    }
    assert.equal(installFff('darwin-arm64'), undefined)

    mockState.spawnSync = (cmd, args) => {
      if (args?.[0]?.endsWith('jq.mjs')) {
        return realChildProcess.spawnSync(cmd, args, { encoding: 'utf8' })
      }
      mkdirSync(path.dirname(fffBin), { recursive: true })
      writeFileSync(fffBin, '#!/bin/sh\n')
      return { status: 0 }
    }
    assert.equal(installFff('darwin-arm64'), fffBin)
    assert.ok(existsSync(path.join(BIN_DIR, 'fff-mcp')))

    // Second call hits existsSync(fffBin) === true
    assert.equal(installFff('darwin-arm64'), fffBin)
  })

  it('installNpm covers missing pin, download fail, missing npm-cli.js, self-install fail, and success', t => {
    withSilencedConsole(t)
    t.after(() => {
      mockState.spawnSync = undefined
    })

    mockState.spawnSync = () => ({ status: 1 })
    installNpm()

    const npmCli = path.join(
      RACK_DIR,
      'npm',
      '12.2.2',
      'package',
      'bin',
      'npm-cli.js',
    )
    rmSync(path.join(RACK_DIR, 'npm'), { recursive: true, force: true })

    mockState.spawnSync = (cmd, args) => {
      if (args?.[0]?.endsWith('jq.mjs')) {
        return realChildProcess.spawnSync(cmd, args, { encoding: 'utf8' })
      }
      return { status: 1 }
    }
    installNpm()

    // installTool succeeds without creating npm-cli.js
    mockState.spawnSync = (cmd, args) => {
      if (args?.[0]?.endsWith('jq.mjs')) {
        return realChildProcess.spawnSync(cmd, args, { encoding: 'utf8' })
      }
      return { status: 0 }
    }
    installNpm()

    // npm-cli.js present, self-install fails then succeeds
    mkdirSync(path.dirname(npmCli), { recursive: true })
    writeFileSync(npmCli, '#!/usr/bin/env node\n')
    let selfInstallStatus = 1
    mockState.spawnSync = (cmd, args) => {
      if (args?.[0]?.endsWith('jq.mjs')) {
        return realChildProcess.spawnSync(cmd, args, { encoding: 'utf8' })
      }
      if (args?.[0] === npmCli) {
        return { status: selfInstallStatus }
      }
      return { status: 0 }
    }
    installNpm()
    selfInstallStatus = 0
    installNpm()
  })

  it('installPgbot covers helpers, missing pin, install failure, missing binary, fresh install, and existing binary', t => {
    withSilencedConsole(t)
    t.after(() => {
      mockState.spawnSync = undefined
    })

    assert.equal(pgbotExecutableName('win32-x64'), 'pgbot.exe')
    assert.equal(pgbotExecutableName('linux-x64', 'custom'), 'custom')
    assert.equal(
      pgbotReleaseUrl('github:owner/repo', '1.0.0', 'asset.tgz'),
      'https://github.com/owner/repo/releases/download/v1.0.0/asset.tgz',
    )

    assert.equal(installPgbot('unknown-platform'), undefined)

    const pgbotBin = path.join(RACK_DIR, 'pgbot', '0.8.1', 'pgbot')
    rmSync(path.join(RACK_DIR, 'pgbot'), { recursive: true, force: true })

    mockState.spawnSync = (cmd, args) => {
      if (args?.[0]?.endsWith('jq.mjs')) {
        return realChildProcess.spawnSync(cmd, args, { encoding: 'utf8' })
      }
      return { status: 1 }
    }
    assert.equal(installPgbot('darwin-arm64'), undefined)

    mockState.spawnSync = (cmd, args) => {
      if (args?.[0]?.endsWith('jq.mjs')) {
        return realChildProcess.spawnSync(cmd, args, { encoding: 'utf8' })
      }
      return { status: 0 }
    }
    assert.equal(installPgbot('darwin-arm64'), undefined)

    mockState.spawnSync = (cmd, args) => {
      if (args?.[0]?.endsWith('jq.mjs')) {
        return realChildProcess.spawnSync(cmd, args, { encoding: 'utf8' })
      }
      mkdirSync(path.dirname(pgbotBin), { recursive: true })
      writeFileSync(pgbotBin, '#!/bin/sh\n')
      return { status: 0 }
    }
    assert.equal(installPgbot('darwin-arm64'), pgbotBin)
    assert.equal(installPgbot('darwin-arm64'), pgbotBin)
  })

  it('installMise covers validation errors, install success/failure, existing binary, and CLI entrypoint', t => {
    withSilencedConsole(t)
    t.after(() => {
      mockState.spawnSync = undefined
    })

    assert.throws(
      () => vowenMinimumReleaseAgeMinutes(() => 'minimumReleaseAge: 0'),
      /soak policy is missing/u,
    )
    assert.equal(
      vowenMinimumReleaseAgeMinutes(() => 'minimumReleaseAge: 10080\n'),
      10_080,
    )

    assert.throws(
      () => misePolicyEnvironment(() => 'wrong'),
      /mise policy is incomplete/u,
    )
    assert.throws(
      () =>
        misePolicyEnvironment((...keys) => {
          const field = keys[2]
          if (field === 'idiomaticVersionFileEnableTools') {
            return '["node"]'
          }
          const map: Record<string, string> = {
            autoInstall: 'false',
            autoUpdate: 'false',
            execAutoInstall: 'false',
            locked: 'true',
            notFoundAutoInstall: 'false',
            notFoundSystemFallback: 'false',
            paranoid: 'true',
            registryFloating: 'false',
            safe: 'true',
            useVersionsHost: 'false',
            useVersionsHostTrack: 'false',
          }
          return map[field!]
        }),
      /mise pin discovery is incomplete/u,
    )

    assert.throws(
      () => miseInstallPlan('darwin-arm64', () => undefined),
      /mise has no complete platform pin/u,
    )

    const plan = miseInstallPlan('darwin-arm64')
    rmSync(plan.destination, { recursive: true, force: true })

    mockState.spawnSync = (cmd, args) => {
      if (args?.[0]?.endsWith('jq.mjs')) {
        return realChildProcess.spawnSync(cmd, args, { encoding: 'utf8' })
      }
      return { status: 1 }
    }
    assert.throws(
      () => installMise('darwin-arm64'),
      /mise installation failed/u,
    )

    mockState.spawnSync = (cmd, args) => {
      if (args?.[0]?.endsWith('jq.mjs')) {
        return realChildProcess.spawnSync(cmd, args, { encoding: 'utf8' })
      }
      mkdirSync(path.dirname(plan.binary), { recursive: true })
      writeFileSync(plan.binary, '#!/bin/sh\n')
      return { status: 0 }
    }
    assert.equal(installMise('darwin-arm64'), plan.binary)
    assert.equal(installMise('darwin-arm64'), plan.binary)

    // CLI entrypoint
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-install-mise-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const osMock = path.join(dir, 'os.mjs')
    const cpMock = path.join(dir, 'cp.mjs')
    const preload = path.join(dir, 'preload.mjs')

    writeFileSync(
      osMock,
      `import * as realOs from 'node:os'
export * from 'node:os'
export const homedir = () => ${JSON.stringify(tempHome)}
export default { ...realOs, homedir }
`,
    )
    writeFileSync(
      cpMock,
      `import * as realCp from 'node:child_process'
export * from 'node:child_process'
export function spawnSync(cmd, args = [], opts) {
  if (args[0]?.endsWith('platform.mjs')) {
    return { status: 0, stdout: 'darwin-arm64\\n' }
  }
  return realCp.spawnSync(cmd, args, opts)
}
`,
    )
    writeFileSync(
      preload,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.includes('/.vowen/scripts/setup/')) {
      if (specifier === 'node:os') return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(osMock).href)} }
      if (specifier === 'node:child_process') return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(cpMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    )
    const miseCliPath = fileURLToPath(
      new URL(
        '../../../../.vowen/scripts/setup/lib/install-mise.mts',
        import.meta.url,
      ),
    )
    const cli = realChildProcess.spawnSync(
      process.execPath,
      ['--import', preload, miseCliPath],
      { encoding: 'utf8' },
    )
    assert.equal(cli.status, 0, cli.stderr)
  })
})

describe('pnpm/cache.mjs and install-pnpm.mjs', () => {
  it('pnpmArchivePath and pnpmExtractionCommand validate inputs and build commands', () => {
    assert.throws(
      () => pnpmArchivePath('/cache', '../bad.tar.gz', 'sha512-x'),
      /Invalid pnpm archive name/u,
    )
    assert.throws(
      () => pnpmArchivePath('/cache', 'pnpm-bad.txt', 'sha512-x'),
      /Invalid pnpm archive name/u,
    )
    const archivePath = pnpmArchivePath(
      '/cache',
      'pnpm-linux-x64.tar.gz',
      'sha512-x',
    )
    assert.match(
      archivePath,
      /\/cache\/[0-9a-f]{128}-pnpm-linux-x64\.tar\.gz$/u,
    )

    const winZip = pnpmExtractionCommand('pnpm-win32-x64.zip', {
      directory: '/tmp/dir',
      platform: 'win32',
    })
    assert.equal(winZip.command, 'powershell')
    assert.equal(
      winZip.env?.VOWEN_PNPM_ARCHIVE,
      path.join('/tmp/dir', 'pnpm-win32-x64.zip'),
    )

    const unixZip = pnpmExtractionCommand('pnpm-win32-x64.zip', {
      directory: '/tmp/dir',
      platform: 'linux',
    })
    assert.equal(unixZip.command, 'unzip')

    const tarCmd = pnpmExtractionCommand('pnpm-linux-x64.tar.gz', {
      directory: '/tmp/dir',
      platform: 'linux',
    })
    assert.equal(tarCmd.command, 'tar')
  })

  it('installCachedPnpm covers offline errors, verification, extraction errors, activation, and exit cleanup', t => {
    t.after(() => {
      mockState.spawnSync = undefined
    })

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-cache-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const payload = Buffer.from('mock-archive-bytes')
    const integrity = sriSha512(payload)
    const asset = 'pnpm-linux-x64.tar.gz'

    // Offline cache miss
    const emptyCache = path.join(dir, 'empty-cache')
    assert.throws(
      () =>
        installCachedPnpm({
          asset,
          cacheDir: emptyCache,
          integrity,
          installer: 'install-tool.mjs',
          offline: true,
          url: 'https://example/pnpm.tar.gz',
        }),
      /offline mode cannot download it/u,
    )

    // Non-regular file at archivePath
    const dirCache = path.join(dir, 'dir-cache')
    const archiveAsDir = pnpmArchivePath(dirCache, asset, integrity)
    mkdirSync(archiveAsDir, { recursive: true })
    assert.throws(
      () =>
        installCachedPnpm({
          asset,
          cacheDir: dirCache,
          integrity,
          installer: 'install-tool.mjs',
          offline: true,
          url: 'https://example/pnpm.tar.gz',
        }),
      /expected a regular file/u,
    )

    // Non-ENOENT lstatSync error (ENOTDIR via file as cacheDir)
    const fileAsCacheDir = path.join(dir, 'file-cache')
    writeFileSync(fileAsCacheDir, 'not-a-dir')
    assert.throws(() =>
      installCachedPnpm({
        asset,
        cacheDir: fileAsCacheDir,
        integrity,
        installer: 'install-tool.mjs',
        offline: true,
        url: 'https://example/pnpm.tar.gz',
      }),
    )

    // Invalid SRI and corrupt bytes
    const corruptCache = path.join(dir, 'corrupt-cache')
    mkdirSync(corruptCache, { recursive: true })
    const badSriPath = pnpmArchivePath(corruptCache, asset, 'bad-sri')
    writeFileSync(badSriPath, payload)
    assert.throws(
      () =>
        installCachedPnpm({
          asset,
          cacheDir: corruptCache,
          integrity: 'bad-sri',
          installer: 'install-tool.mjs',
          offline: true,
          url: 'https://example/pnpm.tar.gz',
        }),
      /Invalid pnpm archive integrity/u,
    )

    const corruptPath = pnpmArchivePath(corruptCache, asset, integrity)
    writeFileSync(corruptPath, 'corrupted')
    assert.throws(
      () =>
        installCachedPnpm({
          asset,
          cacheDir: corruptCache,
          integrity,
          installer: 'install-tool.mjs',
          offline: true,
          url: 'https://example/pnpm.tar.gz',
        }),
      /Corrupt pnpm archive cache/u,
    )

    // Online download failure
    const liveCache = path.join(dir, 'live-cache')
    mockState.spawnSync = () => ({ status: 1 })
    assert.throws(
      () =>
        installCachedPnpm({
          asset,
          cacheDir: liveCache,
          integrity,
          installer: 'install-tool.mjs',
          offline: false,
          url: 'https://example/pnpm.tar.gz',
        }),
      /pnpm archive download failed/u,
    )

    // Installer exited 0 without writing archive
    mockState.spawnSync = () => ({ status: 0 })
    assert.throws(
      () =>
        installCachedPnpm({
          asset,
          cacheDir: liveCache,
          integrity,
          installer: 'install-tool.mjs',
          offline: false,
          url: 'https://example/pnpm.tar.gz',
        }),
      /did not retain its verified archive/u,
    )

    // Extraction failure
    mockState.spawnSync = (cmd, args, _opts) => {
      if (cmd === process.execPath && args?.includes('--archive-only')) {
        const destDir = args[3]!
        writeFileSync(path.join(destDir, asset), payload)
        return { status: 0 }
      }
      if (cmd === 'tar') {
        return { status: 1 }
      }
      return { status: 0 }
    }
    assert.throws(
      () =>
        installCachedPnpm({
          asset,
          cacheDir: liveCache,
          integrity,
          installer: 'install-tool.mjs',
          offline: false,
          url: 'https://example/pnpm.tar.gz',
        }),
      /pnpm archive extraction failed/u,
    )

    // Extracted pnpm is a directory rather than file (now hits cache!)
    mockState.spawnSync = (cmd, _args, opts) => {
      if (cmd === 'tar') {
        mkdirSync(path.join(String(opts?.cwd), 'pnpm'), { recursive: true })
        return { status: 0 }
      }
      return { status: 0 }
    }
    assert.throws(
      () =>
        installCachedPnpm({
          asset,
          cacheDir: liveCache,
          integrity,
          installer: 'install-tool.mjs',
          offline: true,
          url: 'https://example/pnpm.tar.gz',
        }),
      /Invalid pnpm executable in verified archive/u,
    )

    // Activation version mismatch
    const activationDir = path.join(dir, 'rack')
    mockState.spawnSync = (cmd, _args, opts) => {
      if (cmd === 'tar') {
        writeFileSync(path.join(String(opts?.cwd), 'pnpm'), 'bin')
        return { status: 0 }
      }
      return { status: 0, stdout: '0.0.0\n' }
    }
    assert.throws(
      () =>
        installCachedPnpm({
          activation: { directory: activationDir, version: '12.23.0' },
          asset,
          cacheDir: liveCache,
          integrity,
          installer: 'install-tool.mjs',
          offline: true,
          url: 'https://example/pnpm.tar.gz',
        }),
      /Managed pnpm activation failed its version check/u,
    )

    // Activation success
    mockState.spawnSync = (cmd, _args, opts) => {
      if (cmd === 'tar') {
        writeFileSync(path.join(String(opts?.cwd), 'pnpm'), 'bin')
        return { status: 0 }
      }
      return { status: 0, stdout: '12.23.0\n' }
    }
    const activated = installCachedPnpm({
      activation: { directory: activationDir, version: '12.23.0' },
      asset,
      cacheDir: liveCache,
      integrity,
      installer: 'install-tool.mjs',
      offline: true,
      url: 'https://example/pnpm.tar.gz',
    })
    assert.equal(activated, path.join(activationDir, 'pnpm'))

    // Non-activated extraction registers exit cleanup; verify via short child process
    const zipBytes = Buffer.from('zip-bytes')
    const zipSri = sriSha512(zipBytes)
    const zipAsset = 'pnpm-win32-x64.zip'
    writeFileSync(pnpmArchivePath(liveCache, zipAsset, zipSri), zipBytes)
    const runner = path.join(dir, 'run-cache-exit.mjs')
    const cacheUrl = pathToFileURL(
      fileURLToPath(
        new URL(
          '../../../../.vowen/scripts/setup/lib/pnpm/cache.mts',
          import.meta.url,
        ),
      ),
    ).href
    const cpMock = path.join(dir, 'cache-cp-mock.mjs')
    const preload = path.join(dir, 'cache-preload.mjs')
    writeFileSync(
      cpMock,
      `import { writeFileSync } from 'node:fs'
import path from 'node:path'
export function spawnSync(cmd, _args, opts) {
  if (cmd === 'unzip') {
    writeFileSync(path.join(String(opts.cwd), 'pnpm.exe'), 'exe')
  }
  return { status: 0 }
}
`,
    )
    writeFileSync(
      preload,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/pnpm/cache.mjs') && specifier === 'node:child_process') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(cpMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    )
    writeFileSync(
      runner,
      `import { installCachedPnpm } from ${JSON.stringify(cacheUrl)}
const bin = installCachedPnpm({
  asset: ${JSON.stringify(zipAsset)},
  cacheDir: ${JSON.stringify(liveCache)},
  integrity: ${JSON.stringify(zipSri)},
  installer: 'install-tool.mjs',
  offline: true,
  url: 'https://example/pnpm.zip',
})
console.log(bin)
`,
    )
    const child = realChildProcess.spawnSync(
      process.execPath,
      ['--import', preload, runner],
      { encoding: 'utf8' },
    )
    assert.equal(child.status, 0, child.stderr)
    const extractedBin = child.stdout.trim()
    assert.equal(existsSync(path.dirname(extractedBin)), false)
  })

  it('installPnpm covers input errors, cached+activate path, and rack native/npm-registry paths', t => {
    withSilencedConsole(t)
    t.after(() => {
      mockState.spawnSync = undefined
      mockState.readToolsOverride = undefined
    })

    t.mock.method(process, 'exit', (code?: number) => {
      throw new ExitSignal(code)
    })

    assert.throws(
      () => installPnpm('darwin-arm64', { tool: { platforms: {} } }),
      err => err instanceof ExitSignal && err.code === 1,
    )
    assert.throws(
      () =>
        installPnpm('darwin-arm64', {
          tool: { version: '12.23.0', platforms: {} },
        }),
      err => err instanceof ExitSignal && err.code === 1,
    )
    assert.throws(
      () =>
        installPnpm('darwin-arm64', {
          tool: {
            version: '12.23.0',
            platforms: {
              'darwin-arm64': {
                asset: 'pnpm-12.23.0.tgz',
                integrity: { value: 'sha512-x' },
                source: 'npm-registry',
              },
            },
          },
        }),
      /Verified pnpm updates require a native release archive/u,
    )

    // Activate path (uses installCachedPnpm + refreshPnpmShim)
    const toolsData = JSON.parse(readFileSync(TOOLS_FILE, 'utf8')).tools.pnpm
    const platformEntry = toolsData.platforms['darwin-arm64']
    const cacheDir = path.join(PNPM_DIR, 'archives')
    const archiveBytes = Buffer.from('cached-pnpm-tarball')
    const archiveIntegrity = sriSha512(archiveBytes)
    mkdirSync(cacheDir, { recursive: true })
    writeFileSync(
      pnpmArchivePath(cacheDir, platformEntry.asset, archiveIntegrity),
      archiveBytes,
    )

    mockState.spawnSync = (cmd, args, opts) => {
      if (cmd === 'tar') {
        writeFileSync(path.join(String(opts?.cwd), 'pnpm'), '#!/bin/sh\n')
        return { status: 0 }
      }
      if (args?.[0] === '--version') {
        return { status: 0, stdout: `${toolsData.version}\n` }
      }
      if (args?.[0] === '--experimental-strip-types') {
        const runtimeRoot = args[args.indexOf('--runtime-root') + 1]!
        const proxyBin = path.join(runtimeRoot, 'bin', 'vowen-purl-guard')
        mkdirSync(path.dirname(proxyBin), { recursive: true })
        writeFileSync(proxyBin, 'proxy')
        return { status: 0 }
      }
      if (args?.[0]?.endsWith('jq.mjs')) {
        return realChildProcess.spawnSync(cmd, args, { encoding: 'utf8' })
      }
      return { status: 0 }
    }
    const activated = installPnpm('darwin-arm64', {
      activate: true,
      tool: {
        ...toolsData,
        platforms: {
          'darwin-arm64': {
            ...platformEntry,
            integrity: archiveIntegrity,
          },
        },
      },
    })
    assert.equal(activated, path.join(PNPM_DIR, 'pnpm'))
    assert.ok(existsSync(path.join(BIN_DIR, 'pnpm')))

    // Rack path with real external-tools.json: existing binary matches version
    rmSync(PNPM_DIR, { recursive: true, force: true })
    const rackPnpm = path.join(PNPM_DIR, 'pnpm')
    mkdirSync(PNPM_DIR, { recursive: true })
    writeFileSync(rackPnpm, 'bin')
    mockState.spawnSync = (_cmd, args) => {
      if (args?.[0] === '--version') {
        return { status: 0, stdout: `${toolsData.version}\n` }
      }
      return { status: 0 }
    }
    assert.equal(installPnpm('darwin-arm64'), rackPnpm)

    // Rack path: existing binary mismatches version, installTool fails -> exit(1)
    mockState.spawnSync = (_cmd, args) => {
      if (args?.[0] === '--version') {
        return { status: 0, stdout: '0.0.1\n' }
      }
      return { status: 1 }
    }
    assert.throws(
      () => installPnpm('darwin-arm64'),
      err => err instanceof ExitSignal && err.code === 1,
    )

    // Rack path: fresh install succeeds
    rmSync(PNPM_DIR, { recursive: true, force: true })
    mockState.spawnSync = () => ({ status: 0 })
    assert.equal(installPnpm('darwin-arm64'), rackPnpm)

    // Rack path with npm-registry override: missing binaryRel -> exit(1), then valid binaryRel -> wrapper
    mockState.readToolsOverride = JSON.stringify({
      tools: {
        pnpm: {
          version: '12.23.0',
          platforms: {
            'darwin-arm64': {
              asset: 'pnpm-12.23.0.tgz',
              integrity: 'sha512-abc',
              source: 'npm-registry',
              binary: 'package/bin/pnpm.cjs',
            },
          },
        },
      },
    })
    rmSync(PNPM_DIR, { recursive: true, force: true })
    mockState.spawnSync = () => ({ status: 0 })
    assert.throws(
      () => installPnpm('darwin-arm64'),
      err => err instanceof ExitSignal && err.code === 1,
    )

    const pkgEntry = path.join(PNPM_DIR, 'package', 'bin', 'pnpm.cjs')
    mkdirSync(path.dirname(pkgEntry), { recursive: true })
    writeFileSync(pkgEntry, 'console.log("pnpm")\n')
    assert.equal(installPnpm('darwin-arm64'), rackPnpm)
    assert.match(readFileSync(rackPnpm, 'utf8'), /exec node/u)
  })
})

describe('bootstrap/zero-dep-packages.mjs', () => {
  const zdpPath = fileURLToPath(
    new URL(
      '../../../../.vowen/scripts/setup/bootstrap/zero-dep-packages.mts',
      import.meta.url,
    ),
  )

  it('covers dependency checks, manifest validation, failure branches, and installation', t => {
    withSilencedConsole(t)
    t.after(() => {
      mockState.spawnSync = undefined
    })

    assert.equal(
      isDeclaredDependency(
        { devDependencies: { '@sinclair/typebox': '0.34.52' } },
        '@sinclair/typebox',
      ),
      true,
    )
    assert.equal(isDeclaredDependency({}, '@sinclair/typebox'), false)

    assert.match(
      validateZeroDepManifest(
        { name: 'other', version: '1.0.0' },
        'pkg',
        '1.0.0',
      ) ?? '',
      /tarball package name/u,
    )
    assert.match(
      validateZeroDepManifest(
        { name: 'pkg', version: '2.0.0' },
        'pkg',
        '1.0.0',
      ) ?? '',
      /tarball package version/u,
    )
    assert.match(
      validateZeroDepManifest(
        { name: 'pkg', version: '1.0.0', dependencies: { a: '1.0.0' } },
        'pkg',
        '1.0.0',
      ) ?? '',
      /no longer zero-dependency/u,
    )
    assert.equal(
      validateZeroDepManifest(
        { name: 'pkg', version: '1.0.0' },
        'pkg',
        '1.0.0',
      ),
      undefined,
    )

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-zdp-test-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    // Repo with bootstrap-from-registry.mts skips
    const ownBootstrapRepo = path.join(dir, 'own')
    mkdirSync(path.join(ownBootstrapRepo, 'scripts'), { recursive: true })
    writeFileSync(
      path.join(ownBootstrapRepo, 'scripts', 'bootstrap-from-registry.mts'),
      '',
    )
    assert.equal(bootstrapZeroDepPackages(ownBootstrapRepo), true)

    // Missing package.json fails
    const emptyRepo = path.join(dir, 'empty')
    mkdirSync(emptyRepo, { recursive: true })
    assert.equal(bootstrapZeroDepPackages(emptyRepo), false)

    // Package not declared -> true
    const repo = path.join(dir, 'repo')
    mkdirSync(repo, { recursive: true })
    writeFileSync(path.join(repo, 'package.json'), '{"name":"r"}')
    assert.equal(bootstrapZeroDepPackages(repo), true)

    // Package already installed -> true
    const installedPkg = path.join(
      repo,
      'node_modules',
      '@sinclair',
      'typebox',
      'package.json',
    )
    mkdirSync(path.dirname(installedPkg), { recursive: true })
    writeFileSync(installedPkg, '{}')
    writeFileSync(
      path.join(repo, 'package.json'),
      '{"devDependencies":{"@sinclair/typebox":"0.34.52"}}',
    )
    assert.equal(bootstrapZeroDepPackages(repo), true)
    rmSync(path.join(repo, 'node_modules'), { recursive: true, force: true })

    // Missing pin
    mockState.spawnSync = () => ({ status: 1 })
    assert.equal(bootstrapZeroDepPackages(repo), false)

    // Missing integrity
    mockState.spawnSync = (_cmd, args) => {
      if (args?.[0]?.endsWith('read-pinned-version.mjs')) {
        return { status: 0, stdout: '0.34.52\n' }
      }
      return { status: 1 }
    }
    assert.equal(bootstrapZeroDepPackages(repo), false)

    // Malware check fails
    mockState.spawnSync = (_cmd, args) => {
      if (args?.[0]?.endsWith('read-pinned-version.mjs')) {
        return { status: 0, stdout: '@sinclair/typebox\t0.34.52\n' }
      }
      if (args?.[0]?.endsWith('read-package-integrity.mjs')) {
        return { status: 0, stdout: 'sha512-abc\n' }
      }
      return { status: 1 }
    }
    assert.equal(bootstrapZeroDepPackages(repo), false)

    // install-tool fails
    mockState.spawnSync = (_cmd, args) => {
      if (args?.[0]?.endsWith('read-pinned-version.mjs')) {
        return { status: 0, stdout: '@sinclair/typebox\t0.34.52\n' }
      }
      if (args?.[0]?.endsWith('read-package-integrity.mjs')) {
        return { status: 0, stdout: 'sha512-abc\n' }
      }
      if (args?.[1]?.endsWith('malware.mts')) {
        return { status: 0 }
      }
      return { status: 1 }
    }
    assert.equal(bootstrapZeroDepPackages(repo), false)

    // Extracted tarball missing package/package.json
    mockState.spawnSync = (_cmd, args) => {
      if (args?.[0]?.endsWith('read-pinned-version.mjs')) {
        return { status: 0, stdout: '@sinclair/typebox\t0.34.52\n' }
      }
      if (args?.[0]?.endsWith('read-package-integrity.mjs')) {
        return { status: 0, stdout: 'sha512-abc\n' }
      }
      return { status: 0 }
    }
    assert.equal(bootstrapZeroDepPackages(repo), false)

    // Extracted tarball invalid JSON, then invalid manifest, then valid manifest
    let extractedJson = '{bad-json'
    mockState.spawnSync = (_cmd, args) => {
      if (args?.[0]?.endsWith('read-pinned-version.mjs')) {
        return { status: 0, stdout: '@sinclair/typebox\t0.34.52\n' }
      }
      if (args?.[0]?.endsWith('read-package-integrity.mjs')) {
        return { status: 0, stdout: 'sha512-abc\n' }
      }
      if (args?.[0]?.endsWith('install-tool.mjs')) {
        const stageDir = args[3]!
        const pkgDir = path.join(stageDir, 'package')
        mkdirSync(pkgDir, { recursive: true })
        writeFileSync(path.join(pkgDir, 'package.json'), extractedJson)
        return { status: 0 }
      }
      return { status: 0 }
    }
    assert.equal(bootstrapZeroDepPackages(repo), false)

    extractedJson = JSON.stringify({
      name: '@sinclair/typebox',
      version: '0.99.0',
    })
    assert.equal(bootstrapZeroDepPackages(repo), false)

    extractedJson = JSON.stringify({
      name: '@sinclair/typebox',
      version: '0.34.52',
    })
    assert.equal(bootstrapZeroDepPackages(repo), true)
    assert.ok(existsSync(installedPkg))
  })

  it('runs CLI main for missing --repo-root value, empty dir failure, and default repo-root walk', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-zdp-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const missingVal = realChildProcess.spawnSync(
      process.execPath,
      [zdpPath, '--repo-root'],
      { encoding: 'utf8' },
    )
    assert.equal(missingVal.status, 1)
    assert.match(missingVal.stderr, /--repo-root requires a path/u)

    const emptyRun = realChildProcess.spawnSync(
      process.execPath,
      [zdpPath, '--repo-root', dir],
      { encoding: 'utf8' },
    )
    assert.equal(emptyRun.status, 1)
    assert.match(emptyRun.stderr, /no package\.json found/u)

    const defaultRun = realChildProcess.spawnSync(process.execPath, [zdpPath], {
      encoding: 'utf8',
    })
    assert.equal(defaultRun.status, 0, defaultRun.stderr)

    const fsMock = path.join(dir, 'zdp-fs-mock.mjs')
    const zdpPreload = path.join(dir, 'zdp-preload.mjs')
    writeFileSync(
      fsMock,
      `export * from 'node:fs'\nexport function existsSync() { return false }\n`,
    )
    writeFileSync(
      zdpPreload,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/zero-dep-packages.mjs') && specifier === 'node:fs') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(fsMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    )
    const noPkgRoot = realChildProcess.spawnSync(
      process.execPath,
      ['--import', zdpPreload, zdpPath],
      { encoding: 'utf8' },
    )
    assert.equal(noPkgRoot.status, 1)
    assert.match(noPkgRoot.stderr, /no package\.json ancestor was found/u)
  })
})
