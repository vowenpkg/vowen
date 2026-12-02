import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { verifyInstalledAgentShield } from '../../../../../../../../template/base/universal/.github/actions/vowen/install/verify-agentshield-install.mts'

const moduleUrl = new URL(
  '../../../../../../../../template/base/universal/.github/actions/vowen/install/verify-agentshield-install.mts',
  import.meta.url,
)
const modulePath = fileURLToPath(moduleUrl)

function setupInstallFixture(
  rootDir: string,
  options: {
    binSubdir?: string
    binaryName?: string
    executable?: boolean
    version?: string
  } = {},
): { binDir: string; binaryPath: string; envFile: string; globalRoot: string } {
  const binDir = path.join(rootDir, options.binSubdir ?? 'bin')
  const globalRoot = path.join(rootDir, 'global-root')
  const pkgDir = path.join(globalRoot, 'ecc-agentshield')
  mkdirSync(binDir, { recursive: true })
  mkdirSync(pkgDir, { recursive: true })
  writeFileSync(
    path.join(pkgDir, 'package.json'),
    JSON.stringify({ version: options.version ?? '1.4.0' }),
  )
  const binaryPath = path.join(binDir, options.binaryName ?? 'agentshield')
  writeFileSync(binaryPath, '#!/bin/sh\nexit 0\n')
  if (options.executable !== false) {
    chmodSync(binaryPath, 0o755)
  } else {
    chmodSync(binaryPath, 0o644)
  }
  const envFile = path.join(rootDir, 'github-env.txt')
  writeFileSync(envFile, '')
  return { binDir, binaryPath, envFile, globalRoot }
}

describe('verifyInstalledAgentShield', () => {
  it('returns true when installedVersion matches expectedVersion and binaryPath is set', () => {
    assert.equal(
      verifyInstalledAgentShield({
        binaryPath: '/tmp/bin/agentshield',
        expectedVersion: '1.4.0',
        installedVersion: '1.4.0',
      }),
      true,
    )
  })

  it('throws when required fields are missing or versions mismatch', () => {
    assert.throws(
      () =>
        verifyInstalledAgentShield({
          binaryPath: '/tmp/bin/agentshield',
          expectedVersion: '',
          installedVersion: '1.4.0',
        }),
      /requires its pinned version and pnpm global paths/,
    )
    assert.throws(
      () =>
        verifyInstalledAgentShield({
          binaryPath: '/tmp/bin/agentshield',
          expectedVersion: '1.4.0',
          installedVersion: '',
        }),
      /requires its pinned version and pnpm global paths/,
    )
    assert.throws(
      () =>
        verifyInstalledAgentShield({
          binaryPath: '',
          expectedVersion: '1.4.0',
          installedVersion: '1.4.0',
        }),
      /requires its pinned version and pnpm global paths/,
    )
    assert.throws(
      () =>
        verifyInstalledAgentShield({
          binaryPath: '/tmp/bin/agentshield',
          expectedVersion: '1.4.0',
          installedVersion: '1.4.1',
        }),
      /AgentShield version mismatch: saw 1\.4\.1, wanted 1\.4\.0/,
    )
  })
})

describe('verify-agentshield-install CLI entrypoint', () => {
  it('skips main when argv[1] is empty or missing on disk', () => {
    const emptyArgv = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `process.argv[1] = ''; await import(${JSON.stringify(moduleUrl.href)});`,
      ],
      { encoding: 'utf8' },
    )
    assert.equal(emptyArgv.status, 0)
    assert.equal(emptyArgv.stdout, '')

    const missingArgv = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `process.argv[1] = '/nonexistent/path/to/verify.mjs'; await import(${JSON.stringify(moduleUrl.href)});`,
      ],
      { encoding: 'utf8' },
    )
    assert.equal(missingArgv.status, 0)
    assert.equal(missingArgv.stdout, '')
  })

  it('verifies POSIX installation and writes VOWEN_TOOL_AGENTSHIELD_BIN to GITHUB_ENV', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'verify-agentshield-ok-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const { binDir, binaryPath, envFile, globalRoot } = setupInstallFixture(dir)
    const res = spawnSync(process.execPath, [modulePath], {
      encoding: 'utf8',
      env: {
        GITHUB_ENV: envFile,
        PATH: process.env['PATH'] ?? '',
        PNPM_GLOBAL_BIN: binDir,
        PNPM_GLOBAL_ROOT: globalRoot,
        VOWEN_TOOL_AGENTSHIELD_VERSION: '1.4.0',
      },
    })
    assert.equal(res.status, 0)
    assert.match(res.stdout, /AgentShield ready: .*agentshield \(v1\.4\.0\)/)
    assert.equal(
      readFileSync(envFile, 'utf8'),
      `VOWEN_TOOL_AGENTSHIELD_BIN=${binaryPath}\n`,
    )
  })

  it('verifies win32 installation using agentshield.cmd without POSIX X_OK check', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'verify-agentshield-win-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const { binDir, binaryPath, envFile, globalRoot } = setupInstallFixture(
      dir,
      {
        binaryName: 'agentshield.cmd',
        executable: false,
      },
    )
    const res = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        [
          "Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });",
          `process.argv[1] = ${JSON.stringify(modulePath)};`,
          `await import(${JSON.stringify(pathToFileURL(modulePath).href)});`,
        ].join(' '),
      ],
      {
        encoding: 'utf8',
        env: {
          GITHUB_ENV: envFile,
          PATH: process.env['PATH'] ?? '',
          PNPM_GLOBAL_BIN: binDir,
          PNPM_GLOBAL_ROOT: globalRoot,
          VOWEN_TOOL_AGENTSHIELD_VERSION: '1.4.0',
        },
      },
    )
    assert.equal(res.status, 0)
    assert.match(
      res.stdout,
      /AgentShield ready: .*agentshield\.cmd \(v1\.4\.0\)/,
    )
    assert.equal(
      readFileSync(envFile, 'utf8'),
      `VOWEN_TOOL_AGENTSHIELD_BIN=${binaryPath}\n`,
    )
  })

  it('fails with exit code 1 on missing env vars, missing GITHUB_ENV, non-executable binary, line break path, and non-Error throws', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'verify-agentshield-err-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const missingEnv = spawnSync(process.execPath, [modulePath], {
      encoding: 'utf8',
      env: { PATH: process.env['PATH'] ?? '' },
    })
    assert.equal(missingEnv.status, 1)
    assert.match(
      missingEnv.stderr,
      /requires its pinned version and pnpm global paths/,
    )

    const { binDir, globalRoot } = setupInstallFixture(dir, {
      executable: false,
    })
    const nonExec = spawnSync(process.execPath, [modulePath], {
      encoding: 'utf8',
      env: {
        PATH: process.env['PATH'] ?? '',
        PNPM_GLOBAL_BIN: binDir,
        PNPM_GLOBAL_ROOT: globalRoot,
        VOWEN_TOOL_AGENTSHIELD_VERSION: '1.4.0',
      },
    })
    assert.equal(nonExec.status, 1)
    assert.match(nonExec.stderr, /EACCES|permission denied/i)

    const execDir = path.join(dir, 'exec-case')
    const execFixture = setupInstallFixture(execDir)
    const missingGithubEnv = spawnSync(process.execPath, [modulePath], {
      encoding: 'utf8',
      env: {
        PATH: process.env['PATH'] ?? '',
        PNPM_GLOBAL_BIN: execFixture.binDir,
        PNPM_GLOBAL_ROOT: execFixture.globalRoot,
        VOWEN_TOOL_AGENTSHIELD_VERSION: '1.4.0',
      },
    })
    assert.equal(missingGithubEnv.status, 1)
    assert.match(missingGithubEnv.stderr, /GITHUB_ENV is not set/)

    const lineBreakDir = path.join(dir, 'lb-case')
    const lbFixture = setupInstallFixture(lineBreakDir, {
      binSubdir: 'bin\nnewline',
    })
    const lineBreakRes = spawnSync(process.execPath, [modulePath], {
      encoding: 'utf8',
      env: {
        GITHUB_ENV: lbFixture.envFile,
        PATH: process.env['PATH'] ?? '',
        PNPM_GLOBAL_BIN: lbFixture.binDir,
        PNPM_GLOBAL_ROOT: lbFixture.globalRoot,
        VOWEN_TOOL_AGENTSHIELD_VERSION: '1.4.0',
      },
    })
    assert.equal(lineBreakRes.status, 1)
    assert.match(
      lineBreakRes.stderr,
      /AgentShield binary path contains a line break/,
    )

    const hookSource = `
      import { registerHooks } from 'node:module'
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === 'node:fs' && context.parentURL?.endsWith('/verify-agentshield-install.mjs')) {
            return { shortCircuit: true, url: 'mock:verify-fs-throw' }
          }
          return nextResolve(specifier, context)
        },
        load(url, context, nextLoad) {
          if (url === 'mock:verify-fs-throw') {
            return {
              format: 'module',
              shortCircuit: true,
              source: \`
                export { accessSync, appendFileSync, constants, realpathSync } from 'node:fs'
                export function readFileSync() { throw 'non-error-fs-failure' }
              \`,
            }
          }
          return nextLoad(url, context)
        },
      })
    `
    const hookDataUrl = `data:text/javascript;base64,${Buffer.from(hookSource, 'utf8').toString('base64')}`
    const nonErrorThrow = spawnSync(
      process.execPath,
      ['--import', hookDataUrl, modulePath],
      {
        encoding: 'utf8',
        env: {
          GITHUB_ENV: execFixture.envFile,
          PATH: process.env['PATH'] ?? '',
          PNPM_GLOBAL_BIN: execFixture.binDir,
          PNPM_GLOBAL_ROOT: execFixture.globalRoot,
          VOWEN_TOOL_AGENTSHIELD_VERSION: '1.4.0',
        },
      },
    )
    assert.equal(nonErrorThrow.status, 1)
    assert.match(nonErrorThrow.stderr, /non-error-fs-failure/)
  })
})
