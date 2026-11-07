#!/usr/bin/env node
/*
 * @file Install-only entry point for commit-signing setup. Detects which
 *   signing method is locally available (active SSH agent, SSH key on disk,
 *   then GPG), and walks the user through `git
 *   config user.signingkey` + `git config commit.gpgsign true` + `git config
 *   gpg.format` (ssh|openpgp). Paired with the pre-commit signing-config gate
 *   and the pre-push signed-commits enforcement. Without signing set up, those
 *   hooks block commits / pushes; this helper makes the one-time setup
 *   mechanical. Usage: `pnpm run setup:signing [--check|--force]`.
 *   config. Auto-detection order, first hit wins:
 *
 *   1. The active SSH agent from SSH_AUTH_SOCK. This keeps signing inside the
 *      agent selected by the user's environment.
 *   2. ~/.ssh public keys, preferring ed25519, then ecdsa, then rsa.
 *   3. The first secret key reported by `gpg --list-secret-keys`.
 *   4. Nothing found. Print the setup choices and exit. The helper NEVER generates
 *      new keys. Key creation is the user's call — the helper only configures
 *      git to USE keys the user already has.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { spawnTimeoutMs } from '../../../../.claude/hooks/vowen/_shared/spawn-timeout.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { isJsonRequested, runMain } from '../../process/main/run.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import type { ScriptResult } from '../../process/script-result.mts'

const logger = getDefaultLogger()

export interface CliArgs {
  check: boolean
  force: boolean
}

export function parseArgs(argv: readonly string[]): CliArgs {
  return {
    check: argv.includes('--check'),
    force: argv.includes('--force'),
  }
}

export type SigningFormat = 'ssh' | 'openpgp'

export interface CurrentConfig {
  gpgsign: string
  signingkey: string
  format: string
}

export function readCurrentConfig(): CurrentConfig {
  const get = (key: string): string => {
    const r = spawnSync('git', ['config', '--global', '--get', key], {
      stdio: 'pipe',
      stdioString: true,
    })
    return r.status === 0 ? String(r.stdout ?? '').trim() : ''
  }
  return {
    gpgsign: get('commit.gpgsign'),
    signingkey: get('user.signingkey'),
    format: get('gpg.format') || 'openpgp', // git's default
  }
}

export interface DetectedSigner {
  format: SigningFormat
  // The literal `user.signingkey` value to set.
  key: string
  // Human-readable origin (1Password, ssh-agent, ~/.ssh/id_ed25519.pub, gpg).
  source: string
}

export function detectSshAgentSigner(): DetectedSigner | undefined {
  const environment = safeProcessEnv() ?? {}
  const sock = environment['SSH_AUTH_SOCK']
  if (!sock || !existsSync(sock)) {
    return undefined
  }
  const r = spawnSync('ssh-add', ['-L'], {
    stdio: 'pipe',
    stdioString: true,
    env: { ...environment, SSH_AUTH_SOCK: sock },
    timeout: spawnTimeoutMs(5000),
  })
  if (r.status !== 0) {
    return undefined
  }
  // First public-key line is the one to use.
  const line = String(r.stdout ?? '')
    .split(/\r?\n/)
    .find(l => l.startsWith('ssh-') || l.startsWith('ecdsa-'))
  if (!line) {
    return undefined
  }
  return {
    format: 'ssh',
    // For SSH signing, user.signingkey is the public key string itself
    // (or a path to a .pub file). Inline is simpler.
    key: line.trim(),
    source: 'SSH agent',
  }
}

export function detectSshKeyOnDisk(): DetectedSigner | undefined {
  // Prefer ed25519 over rsa.
  const candidates = ['id_ed25519.pub', 'id_ecdsa.pub', 'id_rsa.pub']
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const name = candidates[i]!
    const p = path.join(os.homedir(), '.ssh', name)
    if (existsSync(p)) {
      return {
        format: 'ssh',
        // Pointing user.signingkey at the .pub file is the documented git
        // convention for SSH signing (git reads the public key from the
        // file at sign time).
        key: p,
        source: `~/.ssh/${name}`,
      }
    }
  }
  return undefined
}

export function detectGpgKey(): DetectedSigner | undefined {
  const r = spawnSync(
    'gpg',
    ['--list-secret-keys', '--keyid-format=long', '--with-colons'],
    {
      stdio: 'pipe',
      stdioString: true,
      timeout: spawnTimeoutMs(5000),
    },
  )
  if (r.status !== 0) {
    return undefined
  }
  // Parse `--with-colons` machine output. Lines starting with "sec:" are
  // secret keys; field 5 is the keygrip / long ID.
  const lines = String(r.stdout ?? '').split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (line.startsWith('sec:')) {
      const fields = line.split(':')
      const keyId = fields[4]
      if (keyId) {
        return { format: 'openpgp', key: keyId, source: 'gpg secret key' }
      }
    }
  }
  return undefined
}

export function detectSigner(): DetectedSigner | undefined {
  return detectSshAgentSigner() ?? detectSshKeyOnDisk() ?? detectGpgKey()
}

function publicKeyParts(key: string): string[] {
  const content = existsSync(key) ? readFileSync(key, 'utf8') : key
  const parts = content.trim().split(/\s+/u).slice(0, 2)
  if (
    parts.length !== 2 ||
    !(parts[0]!.startsWith('ssh-') || parts[0]!.startsWith('ecdsa-'))
  ) {
    throw new Error(
      'SSH signing key is invalid. Where: selected public key. Saw: no supported SSH key type and blob. Fix: select an active SSH agent key or a valid .pub file.',
    )
  }
  return parts
}

function configureAllowedSigner(signer: DetectedSigner): string {
  const emailResult = spawnSync('git', ['config', '--get', 'user.email'], {
    stdio: 'pipe',
    stdioString: true,
  })
  const email =
    emailResult.status === 0 ? String(emailResult.stdout ?? '').trim() : ''
  if (!email) {
    throw new Error(
      'SSH signature verification needs a Git email. Where: signing setup. Saw: no configured user.email; wanted a principal for allowed_signers. Fix: configure git user.email and rerun setup-signing.',
    )
  }

  const keyParts = publicKeyParts(signer.key)
  const allowedSignersFile = path.join(os.homedir(), '.ssh', 'allowed_signers')
  const line = `${email} ${keyParts.join(' ')}`
  const current = existsSync(allowedSignersFile)
    ? readFileSync(allowedSignersFile, 'utf8')
    : ''
  const alreadyPresent = current.split(/\r?\n/u).some(existing => {
    const parts = existing.trim().split(/\s+/u)
    return (
      parts[0] === email &&
      parts.at(-2) === keyParts[0] &&
      parts.at(-1) === keyParts[1]
    )
  })
  if (!alreadyPresent) {
    mkdirSync(path.dirname(allowedSignersFile), {
      recursive: true,
      mode: 0o700,
    })
    writeFileSync(
      allowedSignersFile,
      `${current}${current && !current.endsWith('\n') ? '\n' : ''}${line}\n`,
      { mode: 0o600 },
    )
  }
  return allowedSignersFile
}

export function configure(signer: DetectedSigner): void {
  const set = (key: string, value: string): void => {
    spawnSync('git', ['config', '--global', key, value], { stdio: 'inherit' })
  }
  set('commit.gpgsign', 'true')
  set('user.signingkey', signer.key)
  set('gpg.format', signer.format)
  if (signer.format === 'ssh') {
    set('gpg.ssh.allowedSignersFile', configureAllowedSigner(signer))
  }
}

export function reportConfigTo(
  sink: { log: (...args: unknown[]) => void },
  c: CurrentConfig,
): void {
  sink.log(`  commit.gpgsign:   ${c.gpgsign || '(unset)'}`)
  sink.log(`  user.signingkey:  ${c.signingkey || '(unset)'}`)
  sink.log(`  gpg.format:       ${c.format}`)
}

export function reportManualStepsTo(sink: {
  log: (...args: unknown[]) => void
}): void {
  sink.log('No usable signing key detected. Choose one:')
  sink.log('')
  sink.log('Option A — SSH agent signing (recommended)')
  sink.log('  1. Enable the SSH agent in your key manager.')
  sink.log('  2. Set SSH_AUTH_SOCK to its agent socket.')
  sink.log('  3. Add an SSH key to the agent and run this helper again.')
  sink.log('')
  sink.log('Option B — Existing SSH key on disk')
  sink.log('  1. Confirm ~/.ssh/id_ed25519.pub exists')
  sink.log('  2. Run this helper again')
  sink.log('')
  sink.log('Option C — GPG')
  sink.log(
    '  1. Generate: gpg --full-generate-key (RSA 4096 or Ed25519, no expiry preferred for personal use)',
  )
  sink.log('  2. Upload public key to GitHub → Settings → SSH and GPG keys')
  sink.log('  3. Run this helper again')
  sink.log('')
  sink.log('GitHub-side note: upload the corresponding PUBLIC key as a')
  sink.log(
    'Signing Key at https://github.com/settings/keys for "Verified" badges',
  )
  sink.log('on web-rendered commits.')
}

/**
 * Every process boundary this step touches, in one injectable bag: reading and
 * writing the global `git config`, probing the machine for a signer, and the
 * log sink. A test drives the whole flow in-process by faking these; before
 * this bag was injectable the only way to exercise any branch was spawning the
 * entire script per case, which cost 17-51s a test and timed out under load.
 */
export interface SigningInstallIo {
  configure: (signer: DetectedSigner) => void
  detectSigner: () => DetectedSigner | undefined
  logger: { log: (...args: unknown[]) => void }
  readCurrentConfig: () => CurrentConfig
}

/**
 * The real I/O bag: `git config` through spawnSync, detection through the
 * filesystem and ssh-add/gpg probes, output through the keel logger.
 */
export function resolveSigningInstallIo(): SigningInstallIo {
  return {
    configure,
    detectSigner,
    logger,
    readCurrentConfig,
  }
}

/**
 * The whole step as a pure-ish flow returning its exit code: `0` configured or
 * already configured, `1` nothing detected or `--check` on an unconfigured
 * repo. Returning the code rather than calling `process.exit` is what makes the
 * branches assertable without a child process.
 */
export function runSigningInstall(config: {
  argv: readonly string[]
  io: SigningInstallIo
}): number {
  const cfg = { __proto__: null, ...config } as typeof config
  const { io } = cfg
  const args = parseArgs(cfg.argv)
  io.logger.log('Commit signing — install / verify')
  io.logger.log('')

  const before = io.readCurrentConfig()
  io.logger.log('Current git config:')
  reportConfigTo(io.logger, before)
  io.logger.log('')

  const alreadyConfigured =
    before.gpgsign.toLowerCase() === 'true' && Boolean(before.signingkey)
  if (alreadyConfigured && !args.force) {
    io.logger.log(
      'Signing is already configured. Pass --force to re-detect and overwrite.',
    )
    return 0
  }

  if (args.check) {
    io.logger.log('Signing is NOT configured (or partial).')
    return 1
  }

  const signer = io.detectSigner()
  if (!signer) {
    reportManualStepsTo(io.logger)
    return 1
  }

  io.logger.log(`Detected signer: ${signer.source} (${signer.format})`)
  io.logger.log(`Setting user.signingkey to:`)
  io.logger.log(`  ${signer.key}`)
  io.logger.log('')
  io.configure(signer)

  const after = io.readCurrentConfig()
  io.logger.log('Updated git config:')
  reportConfigTo(io.logger, after)
  io.logger.log('')
  io.logger.log(
    'Done. The next commit will be signed automatically. Pre-commit and',
  )
  io.logger.log('pre-push gates will accept it.')
  io.logger.log('')
  io.logger.log('GitHub-side: upload the public key as a Signing Key at')
  io.logger.log('  https://github.com/settings/keys')
  io.logger.log('so commits show as "Verified" in the GitHub UI.')
  return 0
}

function main(): number | ScriptResult {
  const argv = process.argv.slice(2)
  const json = isJsonRequested(argv)
  const io = resolveSigningInstallIo()
  const exitCode = runSigningInstall({
    argv,
    io: json ? { ...io, logger: { log: discardSigningInstallLog } } : io,
  })
  return json ? { exitCode, data: { configured: exitCode === 0 } } : exitCode
}

function discardSigningInstallLog(): void {}

const SCRIPT_META: ScriptMeta = {
  describe:
    'detects an available signing key and configures Git to sign commits',
  help: 'Usage: pnpm run setup:signing [--check] [--force] [--json]\n--check reports whether commit signing is configured. It exits 1 when signing is not configured.\n--force detects a signer and overwrites the current Git signing configuration.\n--json writes only the structured result.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
