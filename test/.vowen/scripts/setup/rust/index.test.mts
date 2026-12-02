import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { CARGO_FIXIT_VERSION } from '../../../../../.vowen/scripts/eco/rust/tool-pins.mts'
import {
  findRustToolchainFile,
  parseRustToolchainPin,
  readRustToolchainChannel,
  runRustSetup,
  rustSkipReason,
  rustToolchainPath,
  rustupToolchainInstallArgs,
  setupRust,
} from '../../../../../.vowen/scripts/setup/rust/index.mts'

import type { Logger } from '../../../../../.vowen/scripts/logger/logger.mts'

const scriptPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/setup/rust/index.mts',
    import.meta.url,
  ),
)

function createMockLogger(): {
  readonly fails: string[]
  readonly logger: Logger
  readonly logs: string[]
  readonly skips: string[]
  readonly warns: string[]
} {
  const fails: string[] = []
  const logs: string[] = []
  const skips: string[] = []
  const warns: string[] = []
  const logger = {
    fail(message: string) {
      fails.push(message)
    },
    log(message: string) {
      logs.push(message)
    },
    skip(message: string) {
      skips.push(message)
    },
    warn(message: string) {
      warns.push(message)
    },
  } as unknown as Logger
  return { fails, logger, logs, skips, warns }
}

function writeEmptyToolsManifest(repoRoot: string): void {
  const dir = path.join(repoRoot, '.vowen', 'scripts', 'setup')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'external-tools.json'), '{"tools":{}}\n', 'utf8')
}

describe('rust.mts', () => {
  it('parses rust-toolchain.toml pins, bare channels, and install args', () => {
    assert.equal(
      parseRustToolchainPin(`
# comment
[other]
channel = "0.0.0"

[toolchain]
# inline
channel = "1.96.1" # trailing comment
profile = "minimal"

[extra]
channel = "9.9.9"
`),
      '1.96.1',
    )
    assert.equal(parseRustToolchainPin('  1.95.0  \n'), '1.95.0')
    assert.equal(
      parseRustToolchainPin('nightly-2026-01-01 extra'),
      'nightly-2026-01-01',
    )
    assert.equal(parseRustToolchainPin(''), undefined)
    assert.equal(
      parseRustToolchainPin('[toolchain]\ncomponents = ["clippy"]\n'),
      undefined,
    )

    assert.deepEqual(rustupToolchainInstallArgs(''), [])
    assert.deepEqual(
      rustupToolchainInstallArgs('[toolchain]\nchannel = "1.96.1"\n'),
      ['toolchain', 'install', '1.96.1'],
    )
    assert.deepEqual(
      rustupToolchainInstallArgs(`
[toolchain]
channel = "1.96.1"
profile = "minimal"
components = ["rustfmt", 'clippy']
targets = ["wasm32-unknown-unknown", "x86_64-unknown-linux-gnu"]
`),
      [
        'toolchain',
        'install',
        '1.96.1',
        '--profile',
        'minimal',
        '--component',
        'rustfmt',
        '--component',
        'clippy',
        '--target',
        'wasm32-unknown-unknown',
        '--target',
        'x86_64-unknown-linux-gnu',
      ],
    )
  })

  it('resolves toolchain files within repoRoot, reads channels, and computes skip reasons', t => {
    const outer = mkdtempSync(path.join(os.tmpdir(), 'vowen-rust-find-'))
    t.after(() => rmSync(outer, { recursive: true, force: true }))

    writeFileSync(
      rustToolchainPath(outer),
      '[toolchain]\nchannel = "0.1.0"\n',
      'utf8',
    )
    const repoRoot = path.join(outer, 'repo')
    const crateDir = path.join(repoRoot, 'crates', 'a')
    mkdirSync(crateDir, { recursive: true })
    const manifest = path.join(crateDir, 'Cargo.toml')
    writeFileSync(manifest, '[package]\nname="a"\nversion="0.1.0"\n', 'utf8')

    // Stops at repoRoot and does not walk up into outer.
    assert.equal(findRustToolchainFile(manifest, repoRoot), undefined)
    // Manifest outside repoRoot returns undefined.
    assert.equal(
      findRustToolchainFile(path.join(outer, 'Cargo.toml'), repoRoot),
      undefined,
    )
    assert.throws(
      () => readRustToolchainChannel(repoRoot),
      /Rust toolchain channel unavailable/u,
    )

    const rootPin = rustToolchainPath(repoRoot)
    writeFileSync(rootPin, '[toolchain]\nchannel = "1.96.1"\n', 'utf8')
    assert.equal(findRustToolchainFile(manifest, repoRoot), rootPin)
    assert.equal(readRustToolchainChannel(repoRoot), '1.96.1')

    const cratePin = rustToolchainPath(crateDir)
    writeFileSync(cratePin, '[toolchain]\nchannel = "1.97.0"\n', 'utf8')
    assert.equal(findRustToolchainFile(manifest, repoRoot), cratePin)

    assert.equal(
      rustSkipReason({ manifestCount: 0 }),
      'no first-party Cargo.toml (repo has no Rust crates)',
    )
    assert.equal(rustSkipReason({ manifestCount: 2 }), undefined)
  })

  it('skips when no manifests exist and handles rustup and toolchain pin failures', async t => {
    const emptyRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-rust-empty-'))
    t.after(() => rmSync(emptyRepo, { recursive: true, force: true }))

    const skipLogger = createMockLogger()
    assert.deepEqual(
      await setupRust({
        commandExists: () => true,
        logger: skipLogger.logger,
        repoRoot: emptyRepo,
      }),
      {
        ok: true,
        reason: 'no first-party Cargo.toml (repo has no Rust crates)',
        skipped: true,
      },
    )

    const repo = mkdtempSync(path.join(os.tmpdir(), 'vowen-rust-pins-'))
    t.after(() => rmSync(repo, { recursive: true, force: true }))
    writeFileSync(
      path.join(repo, 'Cargo.toml'),
      '[package]\nname="a"\nversion="0.1.0"\n',
      'utf8',
    )

    const noRustupLogger = createMockLogger()
    assert.deepEqual(
      await setupRust({
        commandExists: () => false,
        logger: noRustupLogger.logger,
        repoRoot: repo,
      }),
      { ok: false, reason: 'rustup not installed', skipped: false },
    )
    assert.equal(noRustupLogger.fails.length, 1)

    const missingPinLogger = createMockLogger()
    assert.deepEqual(
      await setupRust({
        commandExists: () => true,
        logger: missingPinLogger.logger,
        repoRoot: repo,
      }),
      { ok: false, reason: 'toolchain pin missing', skipped: false },
    )
    assert.match(missingPinLogger.fails[0] ?? '', /no rust-toolchain\.toml/u)

    writeFileSync(
      rustToolchainPath(repo),
      '[toolchain]\ncomponents = ["clippy"]\n',
      'utf8',
    )
    const noChannelLogger = createMockLogger()
    assert.deepEqual(
      await setupRust({
        commandExists: () => true,
        logger: noChannelLogger.logger,
        repoRoot: repo,
      }),
      { ok: false, reason: 'toolchain channel missing', skipped: false },
    )
    assert.match(noChannelLogger.fails[0] ?? '', /has no toolchain channel/u)

    writeFileSync(
      rustToolchainPath(repo),
      '[toolchain]\nchannel = "1.96.1"\n',
      'utf8',
    )
    const rustupFailLogger = createMockLogger()
    assert.deepEqual(
      await setupRust({
        commandExists: () => true,
        logger: rustupFailLogger.logger,
        repoRoot: repo,
        runCommand: async () => ({ exitCode: 3, stderr: 'net', stdout: '' }),
      }),
      { ok: false, reason: 'toolchain 1.96.1 install failed', skipped: false },
    )
    assert.match(rustupFailLogger.fails[0] ?? '', /exit 3/u)
  })

  it('runs toolchainOnly, cargo-fixit install/fallback, and cargo fetch paths', async t => {
    const repo = mkdtempSync(path.join(os.tmpdir(), 'vowen-rust-full-'))
    t.after(() => rmSync(repo, { recursive: true, force: true }))
    writeEmptyToolsManifest(repo)
    writeFileSync(
      rustToolchainPath(repo),
      '[toolchain]\nchannel = "1.96.1"\n',
      'utf8',
    )
    writeFileSync(
      path.join(repo, 'Cargo.toml'),
      '[package]\nname="root-crate"\nversion="0.1.0"\n',
      'utf8',
    )
    const subCrate = path.join(repo, 'crates', 'sub')
    mkdirSync(subCrate, { recursive: true })
    writeFileSync(
      path.join(subCrate, 'Cargo.toml'),
      '[package]\nname="sub-crate"\nversion="0.1.0"\n',
      'utf8',
    )

    // 1. toolchainOnly skips cargo fixit + cargo fetch
    const toolchainOnlyCalls: string[][] = []
    const toolchainOnlyLogger = createMockLogger()
    const toolchainOnlyRes = await setupRust({
      commandExists: () => true,
      logger: toolchainOnlyLogger.logger,
      repoRoot: repo,
      runCommand: async (cmd, args) => {
        toolchainOnlyCalls.push([cmd, ...args])
        return { exitCode: 0, stderr: '', stdout: '' }
      },
      toolchainOnly: true,
    })
    assert.deepEqual(toolchainOnlyRes, { ok: true, skipped: false })
    assert.deepEqual(toolchainOnlyCalls, [
      ['rustup', 'toolchain', 'install', '1.96.1'],
    ])

    // 2. fixit already present + fetch succeeds for both manifests
    const presentCalls: string[][] = []
    const presentLogger = createMockLogger()
    const presentRes = await setupRust({
      commandExists: () => true,
      logger: presentLogger.logger,
      repoRoot: repo,
      runCommand: async (cmd, args) => {
        presentCalls.push([cmd, ...args])
        if (cmd === 'cargo' && args[0] === 'fixit') {
          return {
            exitCode: 0,
            stderr: '',
            stdout: `cargo-fixit ${CARGO_FIXIT_VERSION}\n`,
          }
        }
        return { exitCode: 0, stderr: '', stdout: '' }
      },
    })
    assert.deepEqual(presentRes, { ok: true, skipped: false })
    assert.equal(
      presentCalls.some(c => c[0] === 'cargo' && c[1] === 'install'),
      false,
    )
    assert.ok(
      presentLogger.logs.some(l =>
        l.includes('fetched crates for 2 manifest(s).'),
      ),
    )

    // 3. fixit missing + fixit install fails (warns only) + cargo fetch fails
    const warnFailLogger = createMockLogger()
    const warnFailRes = await setupRust({
      commandExists: () => true,
      logger: warnFailLogger.logger,
      repoRoot: repo,
      runCommand: async (cmd, args) => {
        if (cmd === 'cargo' && args[0] === 'fixit') {
          return { exitCode: 1, stderr: '', stdout: '' }
        }
        if (cmd === 'cargo' && args[0] === 'install') {
          return { exitCode: 4, stderr: 'install err', stdout: '' }
        }
        if (cmd === 'cargo' && args[0] === 'fetch') {
          return { exitCode: 5, stderr: 'fetch err', stdout: '' }
        }
        return { exitCode: 0, stderr: '', stdout: '' }
      },
    })
    assert.deepEqual(warnFailRes, {
      ok: false,
      reason: 'cargo fetch failed',
      skipped: false,
    })
    assert.match(warnFailLogger.warns[0] ?? '', /did not install \(exit 4\)/u)
    assert.match(warnFailLogger.fails[0] ?? '', /cargo fetch --locked failed/u)
  })

  it('supports runRustSetup flags (--print-channel, --toolchain-only, default)', async t => {
    const repo = mkdtempSync(path.join(os.tmpdir(), 'vowen-rust-run-'))
    t.after(() => rmSync(repo, { recursive: true, force: true }))
    writeEmptyToolsManifest(repo)
    writeFileSync(
      rustToolchainPath(repo),
      '[toolchain]\nchannel = "1.96.1"\n',
      'utf8',
    )
    writeFileSync(
      path.join(repo, 'Cargo.toml'),
      '[package]\nname="root-crate"\nversion="0.1.0"\n',
      'utf8',
    )

    let written = ''
    const writeMock = mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array) => {
        written += String(chunk)
        return true
      },
    )
    t.after(() => writeMock.mock.restore())

    const printExit = await runRustSetup(['--print-channel'], {
      repoRoot: repo,
    })
    assert.equal(printExit, 0)
    assert.equal(written, '1.96.1\n')

    const logger = createMockLogger().logger
    assert.equal(
      await runRustSetup(['--toolchain-only'], {
        commandExists: () => true,
        logger,
        repoRoot: repo,
        runCommand: async () => ({ exitCode: 0, stderr: '', stdout: '' }),
      }),
      0,
    )
    assert.equal(
      await runRustSetup([], {
        commandExists: () => false,
        logger,
        repoRoot: repo,
      }),
      1,
    )
  })

  it('handles Blaze bundle failure reasons and CLI entrypoint via preload hooks', t => {
    const desc = spawnSync(process.execPath, [scriptPath, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(desc.status, 0, desc.stderr)
    assert.match(desc.stdout, /Rust toolchain/u)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rust-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const repoDir = path.join(dir, 'repo')
    mkdirSync(repoDir, { recursive: true })
    writeFileSync(
      rustToolchainPath(repoDir),
      '[toolchain]\nchannel = "1.96.1"\n',
      'utf8',
    )
    writeFileSync(
      path.join(repoDir, 'Cargo.toml'),
      '[package]\nname="cli-crate"\nversion="0.1.0"\n',
      'utf8',
    )

    const ecoMock = path.join(dir, 'mock-ecosystems.mjs')
    const blazeMock = path.join(dir, 'mock-blaze.mjs')
    const preload = path.join(dir, 'preload.mjs')

    writeFileSync(
      ecoMock,
      `import { skipResult } from ${JSON.stringify(
        pathToFileURL(
          fileURLToPath(
            new URL(
              '../../../../../.vowen/scripts/setup/ecosystems.mts',
              import.meta.url,
            ),
          ),
        ).href,
      )}
export { skipResult }
export function resolveEcosystemOptions() {
  return {
    commandExists: async () => true,
    logger: {
      fail(msg) { process.stderr.write(msg + '\\n') },
      log(msg) { process.stdout.write(msg + '\\n') },
      skip(msg) { process.stdout.write(msg + '\\n') },
      warn(msg) { process.stderr.write(msg + '\\n') },
    },
    platform: process.platform,
    repoRoot: ${JSON.stringify(repoDir)},
    runCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
  }
}
`,
      'utf8',
    )

    writeFileSync(
      blazeMock,
      `export async function setupBlazeBundle() {
  const mode = process.env.MOCK_BLAZE_MODE ?? 'ok'
  if (mode === 'fail-reason') {
    return { ok: false, skipped: false, reason: 'custom blaze failure' }
  }
  if (mode === 'fail-default') {
    return { ok: false, skipped: false }
  }
  return { ok: true, skipped: false }
}
`,
      'utf8',
    )

    writeFileSync(
      preload,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/rust/index.mts')) {
      if (specifier === '../ecosystems.mts') {
        return {
          shortCircuit: true,
          url: ${JSON.stringify(pathToFileURL(ecoMock).href)},
        }
      }
      if (specifier === './blaze.mts') {
        return {
          shortCircuit: true,
          url: ${JSON.stringify(pathToFileURL(blazeMock).href)},
        }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
      'utf8',
    )

    const printRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath, '--print-channel'],
      { encoding: 'utf8' },
    )
    assert.equal(printRun.status, 0, printRun.stderr)
    assert.equal(printRun.stdout, '1.96.1\n')

    const blazeFailReason = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath, '--json'],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_BLAZE_MODE: 'fail-reason' },
      },
    )
    assert.equal(blazeFailReason.status, 1)

    const blazeFailDefault = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_BLAZE_MODE: 'fail-default' },
      },
    )
    assert.equal(blazeFailDefault.status, 1)
  })
})
