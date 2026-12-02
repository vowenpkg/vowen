import assert from 'node:assert/strict'
import {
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
import { after, afterEach, describe, it, mock } from 'node:test'

import type {
  CurrentConfig,
  DetectedSigner,
  SigningInstallIo,
} from '../../../../../.vowen/scripts/setup/signing/install.mts'
import type { ScriptMeta } from '../../../../../.vowen/scripts/process/main/run.mts'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown> | undefined
}

interface SpawnMockResult {
  status: number | null
  stdout?: string | undefined
}

interface SigningMockState {
  logs: string[]
  runMainCalls: Array<{
    fn: () => number | { data: unknown; exitCode: number }
    meta: ScriptMeta
  }>
  safeEnv: Record<string, string | undefined> | undefined
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown> | undefined,
  ) => SpawnMockResult
}

const MOCK_KEY = Symbol.for('vowen.test.signingInstallMocks')
const mockState: SigningMockState = {
  logs: [],
  runMainCalls: [],
  safeEnv: {},
  spawnCalls: [],
  spawnHandler: () => ({ status: 1, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const realRunUrl = new URL(
  '../../../../../.vowen/scripts/process/main/run.mts',
  import.meta.url,
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:signing-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.signingInstallMocks')]
          export function getDefaultLogger() {
            return {
              log(...args) {
                state.logs.push(args.map(String).join(' '))
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:signing-safe-env') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.signingInstallMocks')]
          export function safeProcessEnv() {
            return state.safeEnv
          }
        `,
      }
    }
    if (url === 'mock:signing-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.signingInstallMocks')]
          export function spawnSync(command, args = [], options) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:signing-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:signing-main-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { isJsonRequested } from ${JSON.stringify(realRunUrl)}
          const state = globalThis[Symbol.for('vowen.test.signingInstallMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/setup/signing/install.mts')
    ) {
      if (specifier === '../../logger/default.mts') {
        return { shortCircuit: true, url: 'mock:signing-logger' }
      }
      if (specifier === '../../process/safe-env.mts') {
        return { shortCircuit: true, url: 'mock:signing-safe-env' }
      }
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:signing-child-process' }
      }
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:signing-is-main' }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:signing-main-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  configure,
  detectGpgKey,
  detectSigner,
  detectSshAgentSigner,
  detectSshKeyOnDisk,
  parseArgs,
  readCurrentConfig,
  reportConfigTo,
  reportManualStepsTo,
  resolveSigningInstallIo,
  runSigningInstall,
} = await import('../../../../../.vowen/scripts/setup/signing/install.mts')

afterEach(() => {
  mock.restoreAll()
  mockState.logs.length = 0
  mockState.safeEnv = {}
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => ({ status: 1, stdout: '' })
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('setup/signing/install', () => {
  it('registers entrypoint with runMain and executes main with and without --json', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    assert.match(entry.meta.describe, /signing key/u)
    assert.equal(entry.meta.json, 'result')

    const origArgv = process.argv
    try {
      mockState.spawnHandler = () => ({ status: 1, stdout: '' })
      process.argv = ['node', 'install.mts', '--check']
      assert.equal(entry.fn(), 1)
      assert.ok(mockState.logs.some(line => line.includes('NOT configured')))

      mockState.logs.length = 0
      process.argv = ['node', 'install.mts', '--check', '--json']
      assert.deepEqual(entry.fn(), {
        exitCode: 1,
        data: { configured: false },
      })
      assert.equal(mockState.logs.length, 0)

      mockState.spawnHandler = (_cmd, args) => {
        if (args[3] === 'commit.gpgsign') {
          return { status: 0, stdout: 'true\n' }
        }
        if (args[3] === 'user.signingkey') {
          return { status: 0, stdout: 'ssh-ed25519 AAAA\n' }
        }
        return { status: 0, stdout: 'ssh\n' }
      }
      assert.deepEqual(entry.fn(), {
        exitCode: 0,
        data: { configured: true },
      })
    } finally {
      process.argv = origArgv
    }
  })

  it('parseArgs parses --check and --force flags', () => {
    assert.deepEqual(parseArgs([]), { check: false, force: false })
    assert.deepEqual(parseArgs(['--check']), { check: true, force: false })
    assert.deepEqual(parseArgs(['--force']), { check: false, force: true })
    assert.deepEqual(parseArgs(['--check', '--force']), {
      check: true,
      force: true,
    })
  })

  it('readCurrentConfig reads global git config and defaults format to openpgp', () => {
    mockState.spawnHandler = (_cmd, args) => {
      if (args[3] === 'commit.gpgsign') {
        return { status: 0, stdout: 'true\n' }
      }
      if (args[3] === 'user.signingkey') {
        return { status: 0, stdout: 'KEY123\n' }
      }
      if (args[3] === 'gpg.format') {
        return { status: 0, stdout: 'ssh\n' }
      }
      return { status: 1, stdout: '' }
    }
    assert.deepEqual(readCurrentConfig(), {
      gpgsign: 'true',
      signingkey: 'KEY123',
      format: 'ssh',
    })

    mockState.spawnHandler = (_cmd, args) =>
      args[3] === 'commit.gpgsign'
        ? { status: 0, stdout: undefined }
        : { status: 1, stdout: '' }
    assert.deepEqual(readCurrentConfig(), {
      gpgsign: '',
      signingkey: '',
      format: 'openpgp',
    })
  })

  it('detectSshAgentSigner probes SSH_AUTH_SOCK and ssh-add -L', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-signing-agent-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    mockState.safeEnv = undefined
    assert.equal(detectSshAgentSigner(), undefined)

    mockState.safeEnv = { SSH_AUTH_SOCK: path.join(dir, 'missing.sock') }
    assert.equal(detectSshAgentSigner(), undefined)

    const sockFile = path.join(dir, 'agent.sock')
    writeFileSync(sockFile, '', 'utf8')
    mockState.safeEnv = { SSH_AUTH_SOCK: sockFile }

    mockState.spawnHandler = () => ({ status: 1, stdout: '' })
    assert.equal(detectSshAgentSigner(), undefined)

    mockState.spawnHandler = () => ({ status: 0, stdout: undefined })
    assert.equal(detectSshAgentSigner(), undefined)

    mockState.spawnHandler = () => ({
      status: 0,
      stdout: 'no-keys-header\nssh-ed25519 AAAAC3NzaC1lZDI1NTE5 user@host\n',
    })
    assert.deepEqual(detectSshAgentSigner(), {
      format: 'ssh',
      key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5 user@host',
      source: 'SSH agent',
    })

    mockState.spawnHandler = () => ({
      status: 0,
      stdout: 'ecdsa-sha2-nistp256 AAAAE2VjZHNh user@host\n',
    })
    assert.deepEqual(detectSshAgentSigner(), {
      format: 'ssh',
      key: 'ecdsa-sha2-nistp256 AAAAE2VjZHNh user@host',
      source: 'SSH agent',
    })
  })

  it('detectSshKeyOnDisk prefers ed25519, then ecdsa, then rsa', t => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-signing-home-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    mock.method(os, 'homedir', () => home)

    assert.equal(detectSshKeyOnDisk(), undefined)

    const sshDir = path.join(home, '.ssh')
    mkdirSync(sshDir, { recursive: true })
    const rsa = path.join(sshDir, 'id_rsa.pub')
    writeFileSync(rsa, 'ssh-rsa AAAAB3 rsa@host\n', 'utf8')
    assert.deepEqual(detectSshKeyOnDisk(), {
      format: 'ssh',
      key: rsa,
      source: '~/.ssh/id_rsa.pub',
    })

    const ecdsa = path.join(sshDir, 'id_ecdsa.pub')
    writeFileSync(ecdsa, 'ecdsa-sha2-nistp256 AAAA ecdsa@host\n', 'utf8')
    assert.deepEqual(detectSshKeyOnDisk(), {
      format: 'ssh',
      key: ecdsa,
      source: '~/.ssh/id_ecdsa.pub',
    })

    const ed25519 = path.join(sshDir, 'id_ed25519.pub')
    writeFileSync(ed25519, 'ssh-ed25519 AAAA ed25519@host\n', 'utf8')
    assert.deepEqual(detectSshKeyOnDisk(), {
      format: 'ssh',
      key: ed25519,
      source: '~/.ssh/id_ed25519.pub',
    })
  })

  it('detectGpgKey parses gpg --with-colons secret key output', () => {
    mockState.spawnHandler = () => ({ status: 1, stdout: '' })
    assert.equal(detectGpgKey(), undefined)

    mockState.spawnHandler = () => ({ status: 0, stdout: undefined })
    assert.equal(detectGpgKey(), undefined)

    mockState.spawnHandler = () => ({
      status: 0,
      stdout: 'sec:u:255:22::2024-01-01::\n',
    })
    assert.equal(detectGpgKey(), undefined)

    mockState.spawnHandler = () => ({
      status: 0,
      stdout: 'fpr:::::::::1234:\nsec:u:255:22:DEADBEEF12345678:2024-01-01::\n',
    })
    assert.deepEqual(detectGpgKey(), {
      format: 'openpgp',
      key: 'DEADBEEF12345678',
      source: 'gpg secret key',
    })
  })

  it('detectSigner follows agent -> disk -> gpg priority order', t => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-signing-order-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    mock.method(os, 'homedir', () => home)

    mockState.safeEnv = {}
    mockState.spawnHandler = () => ({ status: 1, stdout: '' })
    assert.equal(detectSigner(), undefined)

    // Falls back to gpg when no SSH agent or disk keys exist.
    mockState.spawnHandler = cmd =>
      cmd === 'gpg'
        ? { status: 0, stdout: 'sec:u:255:22:GPGKEY1:2024-01-01::\n' }
        : { status: 1, stdout: '' }
    assert.equal(detectSigner()?.format, 'openpgp')

    // Disk SSH key takes priority over gpg.
    mkdirSync(path.join(home, '.ssh'), { recursive: true })
    writeFileSync(
      path.join(home, '.ssh', 'id_ed25519.pub'),
      'ssh-ed25519 AAAA disk\n',
      'utf8',
    )
    assert.equal(detectSigner()?.source, '~/.ssh/id_ed25519.pub')

    // Active SSH agent takes priority over disk key.
    const sock = path.join(home, 'agent.sock')
    writeFileSync(sock, '', 'utf8')
    mockState.safeEnv = { SSH_AUTH_SOCK: sock }
    mockState.spawnHandler = cmd =>
      cmd === 'ssh-add'
        ? { status: 0, stdout: 'ssh-ed25519 BBBB agent\n' }
        : { status: 1, stdout: '' }
    assert.equal(detectSigner()?.source, 'SSH agent')
  })

  it('configure writes git config for openpgp and ssh signers and manages allowed_signers', t => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-signing-cfg-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    mock.method(os, 'homedir', () => home)

    // OpenPGP signer sets only the three base git config keys.
    configure({ format: 'openpgp', key: 'PGPKEY', source: 'gpg secret key' })
    assert.deepEqual(
      mockState.spawnCalls.map(call => call.args),
      [
        ['config', '--global', 'commit.gpgsign', 'true'],
        ['config', '--global', 'user.signingkey', 'PGPKEY'],
        ['config', '--global', 'gpg.format', 'openpgp'],
      ],
    )

    // SSH signer without user.email throws.
    mockState.spawnHandler = () => ({ status: 1, stdout: '' })
    assert.throws(
      () =>
        configure({
          format: 'ssh',
          key: 'ssh-ed25519 AAAA test',
          source: 'SSH agent',
        }),
      /needs a Git email/u,
    )

    // SSH signer with status 0 and undefined stdout throws.
    mockState.spawnHandler = () => ({ status: 0, stdout: undefined })
    assert.throws(
      () =>
        configure({
          format: 'ssh',
          key: 'ssh-ed25519 AAAA test',
          source: 'SSH agent',
        }),
      /needs a Git email/u,
    )

    // SSH signer with invalid key throws.
    mockState.spawnHandler = () => ({ status: 0, stdout: 'dev@example.com\n' })
    assert.throws(
      () =>
        configure({
          format: 'ssh',
          key: 'not-a-valid-key',
          source: 'SSH agent',
        }),
      /SSH signing key is invalid/u,
    )

    // SSH signer using a .pub file creates allowed_signers.
    const pubFile = path.join(home, 'id_ed25519.pub')
    writeFileSync(pubFile, 'ssh-ed25519 AAAAC3KEY user@host\n', 'utf8')
    mockState.spawnCalls.length = 0
    configure({ format: 'ssh', key: pubFile, source: '~/.ssh/id_ed25519.pub' })

    const allowedSignersFile = path.join(home, '.ssh', 'allowed_signers')
    assert.equal(existsSync(allowedSignersFile), true)
    assert.equal(
      readFileSync(allowedSignersFile, 'utf8'),
      'dev@example.com ssh-ed25519 AAAAC3KEY\n',
    )
    assert.deepEqual(mockState.spawnCalls.at(-1)?.args, [
      'config',
      '--global',
      'gpg.ssh.allowedSignersFile',
      allowedSignersFile,
    ])

    // Re-running with the same key does not duplicate the entry.
    configure({ format: 'ssh', key: pubFile, source: '~/.ssh/id_ed25519.pub' })
    assert.equal(
      readFileSync(allowedSignersFile, 'utf8'),
      'dev@example.com ssh-ed25519 AAAAC3KEY\n',
    )

    // Appending a second key when file lacks a trailing newline inserts a newline separator.
    writeFileSync(
      allowedSignersFile,
      'other@example.com ssh-ed25519 OTHER',
      'utf8',
    )
    configure({
      format: 'ssh',
      key: 'ecdsa-sha2-nistp256 AAAAE2ECDSA',
      source: 'SSH agent',
    })
    assert.equal(
      readFileSync(allowedSignersFile, 'utf8'),
      'other@example.com ssh-ed25519 OTHER\ndev@example.com ecdsa-sha2-nistp256 AAAAE2ECDSA\n',
    )
  })

  it('reportConfigTo, reportManualStepsTo, and resolveSigningInstallIo work as expected', () => {
    const lines: string[] = []
    const sink = {
      log: (...args: unknown[]) => {
        lines.push(args.map(String).join(' '))
      },
    }
    reportConfigTo(sink, { gpgsign: '', signingkey: '', format: 'openpgp' })
    assert.ok(lines[0]!.includes('(unset)'))
    assert.ok(lines[1]!.includes('(unset)'))
    assert.ok(lines[2]!.includes('openpgp'))

    lines.length = 0
    reportManualStepsTo(sink)
    assert.ok(lines.some(line => line.includes('Option A')))
    assert.ok(lines.some(line => line.includes('Option C')))

    const io = resolveSigningInstallIo()
    assert.equal(io.configure, configure)
    assert.equal(io.detectSigner, detectSigner)
    assert.equal(io.readCurrentConfig, readCurrentConfig)
    io.logger.log('hello', 'world')
    assert.ok(mockState.logs.includes('hello world'))
  })

  it('runSigningInstall handles already-configured, --check, --force, missing signer, and success', () => {
    const makeIo = (overrides: Partial<SigningInstallIo> = {}) => {
      const logs: string[] = []
      const configured: DetectedSigner[] = []
      let current: CurrentConfig = {
        gpgsign: '',
        signingkey: '',
        format: 'openpgp',
      }
      const io: SigningInstallIo = {
        configure: signer => {
          configured.push(signer)
          current = {
            gpgsign: 'true',
            signingkey: signer.key,
            format: signer.format,
          }
        },
        detectSigner: () => undefined,
        logger: {
          log: (...args: unknown[]) => {
            logs.push(args.map(String).join(' '))
          },
        },
        readCurrentConfig: () => current,
        ...overrides,
      }
      return { configured, io, logs }
    }

    // Already configured without --force -> 0.
    const already = makeIo({
      readCurrentConfig: () => ({
        gpgsign: 'TRUE',
        signingkey: 'KEY1',
        format: 'ssh',
      }),
    })
    assert.equal(runSigningInstall({ argv: [], io: already.io }), 0)
    assert.ok(already.logs.some(line => line.includes('already configured')))

    // Unconfigured with --check -> 1.
    const checkFail = makeIo()
    assert.equal(runSigningInstall({ argv: ['--check'], io: checkFail.io }), 1)
    assert.ok(checkFail.logs.some(line => line.includes('NOT configured')))

    // Unconfigured with no signer detected -> manual steps and 1.
    const noSigner = makeIo()
    assert.equal(runSigningInstall({ argv: [], io: noSigner.io }), 1)
    assert.ok(
      noSigner.logs.some(line => line.includes('No usable signing key')),
    )

    // Already configured with --force -> re-detects and overwrites.
    const forced = makeIo({
      detectSigner: () => ({
        format: 'ssh',
        key: 'ssh-ed25519 NEWKEY',
        source: 'SSH agent',
      }),
      readCurrentConfig: () => ({
        gpgsign: 'true',
        signingkey: 'OLDKEY',
        format: 'ssh',
      }),
    })
    // Override readCurrentConfig after configure as well.
    let callCount = 0
    forced.io.readCurrentConfig = () => {
      callCount += 1
      return callCount === 1
        ? { gpgsign: 'true', signingkey: 'OLDKEY', format: 'ssh' }
        : { gpgsign: 'true', signingkey: 'ssh-ed25519 NEWKEY', format: 'ssh' }
    }
    assert.equal(runSigningInstall({ argv: ['--force'], io: forced.io }), 0)
    assert.equal(forced.configured.length, 1)
    assert.ok(forced.logs.some(line => line.includes('Updated git config:')))
  })
})
