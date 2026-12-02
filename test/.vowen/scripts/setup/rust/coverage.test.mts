import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { CARGO_LLVM_COV_VERSION } from '../../../../../.vowen/scripts/eco/rust/tool-pins.mts'
import {
  cargoLlvmCovVersionMatches,
  rustCoverageSkipReason,
  setupRustCoverage,
} from '../../../../../.vowen/scripts/setup/rust/coverage.mts'

import type { Logger } from '../../../../../.vowen/scripts/logger/logger.mts'

const scriptPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/setup/rust/coverage.mts',
    import.meta.url,
  ),
)

function createMockLogger(): {
  readonly fails: string[]
  readonly logger: Logger
  readonly logs: string[]
  readonly skips: string[]
} {
  const fails: string[] = []
  const logs: string[] = []
  const skips: string[] = []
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
  } as unknown as Logger
  return { fails, logger, logs, skips }
}

describe('rust-coverage.mts', () => {
  it('matches pinned cargo-llvm-cov version and computes skip reason', () => {
    assert.equal(
      cargoLlvmCovVersionMatches(`cargo-llvm-cov ${CARGO_LLVM_COV_VERSION}\n`),
      true,
    )
    assert.equal(cargoLlvmCovVersionMatches('cargo-llvm-cov 0.0.1\n'), false)
    assert.equal(cargoLlvmCovVersionMatches(''), false)

    assert.equal(
      rustCoverageSkipReason(0),
      'no first-party Cargo.toml (repo has no Rust coverage lane)',
    )
    assert.equal(rustCoverageSkipReason(1), undefined)
  })

  it('skips without Cargo.toml and fails when cargo is missing', async t => {
    const emptyRepo = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-rust-cov-empty-'),
    )
    t.after(() => rmSync(emptyRepo, { recursive: true, force: true }))

    const skipLogger = createMockLogger()
    const skipRes = await setupRustCoverage({
      commandExists: () => true,
      logger: skipLogger.logger,
      repoRoot: emptyRepo,
    })
    assert.deepEqual(skipRes, {
      ok: true,
      reason: 'no first-party Cargo.toml (repo has no Rust coverage lane)',
      skipped: true,
    })

    const rustRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-rust-cov-repo-'))
    t.after(() => rmSync(rustRepo, { recursive: true, force: true }))
    writeFileSync(
      path.join(rustRepo, 'Cargo.toml'),
      '[package]\nname = "demo"\nversion = "0.1.0"\n',
      'utf8',
    )

    const noCargoLogger = createMockLogger()
    const noCargoRes = await setupRustCoverage({
      commandExists: () => false,
      logger: noCargoLogger.logger,
      repoRoot: rustRepo,
    })
    assert.deepEqual(noCargoRes, {
      ok: false,
      reason: 'cargo not installed',
      skipped: false,
    })
    assert.equal(noCargoLogger.fails.length, 1)
  })

  it('handles already-installed, successful install, and failed install', async t => {
    const rustRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-rust-cov-run-'))
    t.after(() => rmSync(rustRepo, { recursive: true, force: true }))
    writeFileSync(
      path.join(rustRepo, 'Cargo.toml'),
      '[package]\nname = "demo"\nversion = "0.1.0"\n',
      'utf8',
    )

    const presentCalls: string[][] = []
    const presentLogger = createMockLogger()
    const presentRes = await setupRustCoverage({
      commandExists: () => true,
      logger: presentLogger.logger,
      repoRoot: rustRepo,
      runCommand: async (_cmd, args) => {
        presentCalls.push([...args])
        return {
          exitCode: 0,
          stderr: '',
          stdout: `cargo-llvm-cov ${CARGO_LLVM_COV_VERSION}\n`,
        }
      },
    })
    assert.deepEqual(presentRes, { ok: true, skipped: false })
    assert.deepEqual(presentCalls, [['llvm-cov', '--version']])
    assert.match(
      presentLogger.logs[0] ?? '',
      new RegExp(`cargo-llvm-cov ${CARGO_LLVM_COV_VERSION} already present`),
    )

    const installCalls: string[][] = []
    const installLogger = createMockLogger()
    const installRes = await setupRustCoverage({
      commandExists: () => true,
      logger: installLogger.logger,
      repoRoot: rustRepo,
      runCommand: async (_cmd, args) => {
        installCalls.push([...args])
        if (args[0] === 'llvm-cov') {
          return { exitCode: 0, stderr: '', stdout: 'cargo-llvm-cov 0.1.0\n' }
        }
        return { exitCode: 0, stderr: '', stdout: '' }
      },
    })
    assert.deepEqual(installRes, { ok: true, skipped: false })
    assert.deepEqual(installCalls, [
      ['llvm-cov', '--version'],
      [
        'install',
        `cargo-llvm-cov@${CARGO_LLVM_COV_VERSION}`,
        '--locked',
        '--force',
      ],
    ])

    const failLogger = createMockLogger()
    const failRes = await setupRustCoverage({
      commandExists: () => true,
      logger: failLogger.logger,
      repoRoot: rustRepo,
      runCommand: async (_cmd, args) => {
        if (args[0] === 'llvm-cov') {
          return { exitCode: 1, stderr: 'not found', stdout: '' }
        }
        return { exitCode: 2, stderr: 'install failed', stdout: '' }
      },
    })
    assert.deepEqual(failRes, {
      ok: false,
      reason: 'cargo-llvm-cov install failed',
      skipped: false,
    })
    assert.match(failLogger.fails[0] ?? '', /cargo install exited 2/u)
  })

  it('executes CLI entrypoint for --describe, ok exit 0, and failure exit 1', t => {
    const desc = spawnSync(process.execPath, [scriptPath, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(desc.status, 0, desc.stderr)
    assert.match(desc.stdout, /cargo-llvm-cov/u)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rust-cov-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const repoDir = path.join(dir, 'repo')
    const ecoMock = path.join(dir, 'mock-ecosystems.mjs')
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
    commandExists: async () => process.env.MOCK_HAS_CARGO !== '0',
    logger: {
      fail(msg) { process.stderr.write(msg + '\\n') },
      log(msg) { process.stdout.write(msg + '\\n') },
      skip(msg) { process.stdout.write(msg + '\\n') },
    },
    platform: process.platform,
    repoRoot: ${JSON.stringify(repoDir)},
    runCommand: async () => ({
      exitCode: 0,
      stdout: 'cargo-llvm-cov ${CARGO_LLVM_COV_VERSION}\\n',
      stderr: '',
    }),
  }
}
`,
      'utf8',
    )
    writeFileSync(
      preload,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/rust/coverage.mts') && specifier === '../ecosystems.mts') {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(ecoMock).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
      'utf8',
    )

    const okRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_HAS_CARGO: '1' },
      },
    )
    assert.equal(okRun.status, 0, okRun.stderr)

    mkdirSync(repoDir, { recursive: true })
    writeFileSync(
      path.join(repoDir, 'Cargo.toml'),
      '[package]\nname="a"\nversion="0.1.0"\n',
      'utf8',
    )

    const failRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_HAS_CARGO: '0' },
      },
    )
    assert.equal(failRun.status, 1)
    assert.match(failRun.stderr, /no executable on PATH/u)
  })
})
