/**
 * @file Soak-aware Rust/Cargo update runner for the keel. Rust supply-chain
 *   soak is NATIVE now: cargo nightly ships `-Zmin-publish-age` under RFC 3923.
 *   This runner DRIVES cargo — it is not a hand-rolled crates.io resolver. The
 *   flag only ENABLES the feature; the actual soak threshold is a separate
 *   registry config key, a duration string, and the resolver must be told to
 *   DENY too-new versions or the age is advisory only. The default applies
 *   updates; --dry-run prints the command and config without running Cargo.
 *   The soak
 *   window (`--soak-days`) is a TRUST GATE and a REQUIRED param from the
 *   orchestrator — never hardcoded. The only pinned constant is the updater's
 *   nightly toolchain, which gates the tooling, not a crate build.
 */
import {
  getScriptArgs,
  scriptStdio,
  writeScriptStdout,
} from '../process/script-output.mts'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { httpText } from '@fleet/lib-stable/http-request'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { getScriptLogger } from '../process/script-output.mts'

import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { findOwnFiles } from './_shared.mts'
import { parseCliArgs, selectOwnCargoManifests } from './cargo/cli.mts'
import { assertCargoVersionSoaked } from './cargo/soak.mts'
export { parseCliArgs, selectOwnCargoManifests } from './cargo/cli.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'
import { isKeelCargoPackage } from '../constants/vowen-scopes.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * The nightly toolchain the updater tooling runs on — pinned because
 * `-Zmin-publish-age` is a nightly-only unstable flag. Kept in LOCKSTEP with
 * the canonical build pin in
 * `template/base/conditional/rust/rust-toolchain.toml`: the keel unified build +
 * updater on one nightly so there is no separate updater-only pin. Update both
 * together — the sync check rewrites this constant FROM that file, so a bump
 * made only here gets resynced away.
 *
 * TEMPORARY: once Cargo stabilizes the min-publish-age soak (targeting 1.98 —
 * https://github.com/rust-lang/cargo/issues/17009), drop back to the stable pin
 * and retire this nightly constant.
 */
export const RUST_UPDATER_TOOLCHAIN = 'nightly-2026-10-25'

/**
 * The registry config key that carries the soak threshold. The
 * `-Zmin-publish-age` flag (equivalently `[unstable] min-publish-age = true`)
 * enables the feature, but the age itself is set HERE, as a duration string
 * ("<int> <unit>", unit in seconds|minutes|hours|days|weeks|months).
 * Source: RFC 3923 (cargo-min-publish-age).
 */
export const MIN_PUBLISH_AGE_CONFIG_KEY = 'registry.global-min-publish-age'

/**
 * The resolver config key that turns the soak age into a HARD gate: with
 * `"deny"`, cargo ignores any version newer than the soak window unless it is
 * already pinned in Cargo.lock. Without it, the age is advisory only.
 * Source: RFC 3923 (resolver.incompatible-publish-age).
 */
export const INCOMPATIBLE_PUBLISH_AGE_CONFIG_KEY =
  'resolver.incompatible-publish-age'

/**
 * A keel-published crate pinned in a member's Cargo.lock.
 */
export interface KeelLockEntry {
  readonly name: string
  readonly version: string
}

/**
 * The `[[package]]` blocks of a Cargo.lock that name a keel-published crate
 * sourced from crates.io. Pure: workspace PATH members carry no `source` line
 * and never match - only registry-pulled Keel crates soak-gate.
 */
export function findKeelRegistryPackages(
  lockToml: string,
): KeelLockEntry[] {
  const out: KeelLockEntry[] = []
  const blocks = lockToml.split('[[package]]')
  for (let i = 1, { length } = blocks; i < length; i += 1) {
    const block = blocks[i]!
    const name = block.match(/^name = "(.+)"$/m)?.[1]
    const version = block.match(/^version = "(.+)"$/m)?.[1]
    if (!name || !version || !isKeelCargoPackage(name)) {
      continue
    }
    if (!block.includes('source = "registry+')) {
      continue
    }
    out.push({ name, version })
  }
  return out
}

/**
 * Whether semver string `a` is strictly newer than `b`. Pure: numeric segment
 * compare.
 */
export function isSemverNewer(a: string, b: string): boolean {
  const parts = (v: string): Array<number | string> =>
    v.split(/[.+-]/).map(part => (/^\d+$/.test(part) ? Number(part) : part))
  const left = parts(a)
  const right = parts(b)
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const l = left[i]
    const r = right[i]
    if (l === undefined) {
      return false
    }
    if (r === undefined) {
      return true
    }
    if (l === r) {
      continue
    }
    return typeof l === 'number' && typeof r === 'number'
      ? l > r
      : String(l) > String(r)
  }
  return false
}

/**
 * The argv that pins ONE keel-owned crate past the soak deny. Pure.
 */
export function buildKeelCratePinArgs(
  crate: KeelLockEntry,
  toolchain: string,
): string[] {
  return [
    `+${toolchain}`,
    'update',
    '-Zmin-publish-age',
    '-p',
    crate.name,
    '--precise',
    crate.version,
  ]
}

/**
 * The max stable version a crates.io API payload carries. Pure.
 */
export function cratesIoMaxVersion(payload: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(payload)
    if (parsed === null || typeof parsed !== 'object') {
      return undefined
    }
    const krate: unknown = Reflect.get(parsed, 'crate')
    if (krate === null || typeof krate !== 'object') {
      return undefined
    }
    const max: unknown = Reflect.get(krate, 'max_version')
    return typeof max === 'string' && max ? max : undefined
  } catch {
    return undefined
  }
}

/**
 * Re-pin keel-owned crates past the soak deny: an explicit `--precise`
 * selection is our own provenance pipeline's version, so it does not wait
 * out the window third-party crates must soak.
 */
export async function pinKeelCratesPastSoak(
  manifest: string,
  configPath: string,
  toolchain: string,
): Promise<number> {
  const lockPath = path.join(path.dirname(manifest), 'Cargo.lock')
  if (!existsSync(lockPath)) {
    return 0
  }
  const lock = readFileSync(lockPath, 'utf8')
  const locked = findKeelRegistryPackages(lock)
  if (locked.length === 0) {
    return 0
  }
  let pinned = 0
  for (let i = 0, { length } = locked; i < length; i += 1) {
    const crate = locked[i]!
    const payload = await httpText(
      `https://crates.io/api/v1/crates/${encodeURIComponent(crate.name)}`,
    )
    const newest = cratesIoMaxVersion(payload)
    if (!newest || !isSemverNewer(newest, crate.version)) {
      continue
    }
    await runCargoUpdate(
      buildKeelCratePinArgs({ ...crate, version: newest }, toolchain),
      configPath,
      manifest,
    )
    pinned += 1
  }
  return pinned
}
export interface CargoUpdateArgsConfig {
  readonly packageName?: string | undefined
  readonly precise?: string | undefined
  readonly soakDays: number
  readonly toolchain: string
  readonly workspace?: boolean | undefined
}

export interface CargoUpdate {
  readonly from: string
  readonly name: string
  readonly to: string
}

/**
 * The soak window must be a positive whole number of days — it is the trust
 * gate, so a zero/negative/fractional value is a hard error, never a silent
 * default.
 */
export function assertPositiveSoakDays(soakDays: number): void {
  if (!Number.isInteger(soakDays) || soakDays < 1) {
    throw new Error(
      'Invalid soak window for cargo min-publish-age. ' +
        'Where: scripts/vowen/update/cargo.mts. ' +
        `Saw: ${soakDays}; wanted a positive integer day count (>= 1). ` +
        'Fix: pass --soak-days <N> from the orchestrator.',
    )
  }
}

/**
 * Build the `cargo update` argv that enables the min-publish-age soak gate.
 * Pure — the main test target. The `soakDays` value lands in the config file,
 * not the argv; it is validated here so a bad trust-gate value fails before
 * any spawn.
 */
export function buildCargoUpdateArgs(config: CargoUpdateArgsConfig): string[] {
  const { packageName, precise, soakDays, toolchain, workspace } = {
    __proto__: null,
    ...config,
  } as typeof config
  assertPositiveSoakDays(soakDays)
  if (!toolchain) {
    throw new Error(
      'Missing cargo toolchain. ' +
        'Where: buildCargoUpdateArgs. ' +
        'Saw: empty toolchain; wanted a `+<toolchain>` name. ' +
        `Fix: pass toolchain: RUST_UPDATER_TOOLCHAIN ('${RUST_UPDATER_TOOLCHAIN}').`,
    )
  }
  if (precise && !packageName) {
    throw new Error(
      'What: --precise requires a package.\n' +
        'Where: scripts/vowen/update/cargo.mts.\n' +
        'Saw: --precise without --package; wanted one Cargo package.\n' +
        'Fix: pass --package <name> with --precise <version>.',
    )
  }
  const args = [`+${toolchain}`, 'update', '-Zmin-publish-age']
  if (workspace) {
    args.push('--workspace')
  }
  if (packageName) {
    args.push('-p', packageName)
  }
  if (precise) {
    args.push('--precise', precise)
  }
  return args
}

/**
 * Render the `.cargo/config.toml` snippet that enables the min-publish-age
 * feature and sets the soak threshold to `soakDays` days. Emits all three
 * pieces the gate needs: the unstable enable flag, the age threshold, and the
 * resolver deny that makes the age binding.
 * Source: RFC 3923 (cargo-min-publish-age).
 */
export function renderMinPublishAgeConfig(soakDays: number): string {
  assertPositiveSoakDays(soakDays)
  return `${[
    '# Generated by scripts/vowen/update/cargo.mts — cargo min-publish-age soak gate.',
    '# Enable the unstable feature (equivalent to the -Zmin-publish-age flag).',
    '[unstable]',
    'min-publish-age = true',
    '',
    '# Soak threshold: reject any registry version whose publish time is newer',
    '# than this window. Duration is "<int> <unit>"',
    '# (seconds|minutes|hours|days|weeks|months).',
    '# Source: RFC 3923 (registry.global-min-publish-age).',
    '[registry]',
    `global-min-publish-age = "${soakDays} days"`,
    '',
    '# Make the age a HARD gate: the resolver ignores too-new versions unless',
    '# they are already pinned in Cargo.lock.',
    '# Source: RFC 3923 (resolver.incompatible-publish-age).',
    '[resolver]',
    'incompatible-publish-age = "deny"',
  ].join('\n')}\n`
}

/**
 * Find first-party workspace Cargo.toml files under `root`, excluding vendored,
 * package-manager, and build directories (see `findOwnFiles`). Returns
 * ASCII-sorted, unix-normalized absolute paths.
 */
export function findOwnCargoManifests(root: string): string[] {
  return findOwnFiles(root, name => name === 'Cargo.toml')
}

/**
 * Parse `cargo update`'s "Updating <name> v<from> -> v<to>" lines into
 * structured records. Cargo prints these status lines to stderr; pass whichever
 * stream carries them, or both joined. Non-matching lines
 * (Adding/Removing/etc.) are ignored.
 */
export function parseCargoUpdateOutput(stdout: string): CargoUpdate[] {
  const updates: CargoUpdate[] = []
  const lines = stdout.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    // Matches cargo's "Updating <name> v<from> -> v<to>" status line, capturing
    // the crate name, the from-version, and the to-version.
    const match = /^\s*Updating\s+(\S+)\s+v(\S+)\s+->\s+v(\S+)/.exec(lines[i]!)
    if (match) {
      updates.push({ from: match[2]!, name: match[1]!, to: match[3]! })
    }
  }
  return updates
}

export async function runCargoUpdate(
  args: string[],
  configPath: string,
  manifest: string,
): Promise<string> {
  const fullArgs = [
    ...args,
    '--config',
    configPath,
    '--manifest-path',
    manifest,
  ]
  try {
    const result = await spawn('cargo', fullArgs, {
      stdio: scriptStdio(['inherit', 'pipe', 'pipe']),
      stdioString: true,
    })
    writeScriptStdout(String(result.stdout ?? ''))
    process.stderr.write(String(result.stderr ?? ''))
    return `${result.stdout ?? ''}\n${result.stderr ?? ''}`
  } catch (e) {
    const err = e as {
      code?: number | undefined
      stderr?: string | undefined
      stdout?: string | undefined
    }
    writeScriptStdout(String(err.stdout ?? ''))
    process.stderr.write(String(err.stderr ?? ''))
    process.exitCode = err.code ?? 1
    return `${err.stdout ?? ''}\n${err.stderr ?? ''}`
  }
}

export async function main(): Promise<void> {
  const root = REPO_ROOT
  const { apply, manifestPath, packageName, precise, soakDays, workspace } =
    parseCliArgs(getScriptArgs())
  const manifests = selectOwnCargoManifests(
    root,
    findOwnCargoManifests(root),
    manifestPath,
  )
  if (!manifests.length) {
    logger.info('update/cargo: no first-party Cargo.toml found; nothing to do.')
    return
  }
  if (soakDays === undefined || Number.isNaN(soakDays)) {
    logger.fail(
      'update/cargo: missing soak window. ' +
        'Where: scripts/vowen/update/cargo.mts. ' +
        'Saw: no --soak-days; wanted a positive integer day count. ' +
        'Fix: pass --soak-days <N> from the orchestrator.',
    )
    process.exitCode = 1
    return
  }
  assertPositiveSoakDays(soakDays)

  if (!apply) {
    logger.info(
      `update/cargo: dry plan (soak ${soakDays}d, toolchain ${RUST_UPDATER_TOOLCHAIN}). ` +
        'Re-run without --dry-run to execute.',
    )
    for (let i = 0, { length } = manifests; i < length; i += 1) {
      const manifest = manifests[i]!
      const args = buildCargoUpdateArgs({
        packageName,
        precise,
        soakDays,
        toolchain: RUST_UPDATER_TOOLCHAIN,
        workspace,
      })
      logger.info(
        `  cargo ${args.join(' ')} --config <temp> --manifest-path ${path.relative(root, manifest)}`,
      )
    }
    logger.info('update/cargo: soak config that would be written:')
    logger.info(renderMinPublishAgeConfig(soakDays))
    return
  }

  if (packageName && precise) {
    await assertCargoVersionSoaked({ packageName, version: precise, soakDays })
  }
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'keel-cargo-soak-'))
  const configPath = path.join(tmpDir, 'config.toml')
  writeFileSync(configPath, renderMinPublishAgeConfig(soakDays), 'utf8')
  for (let i = 0, { length } = manifests; i < length; i += 1) {
    const manifest = manifests[i]!
    const args = buildCargoUpdateArgs({
      packageName,
      precise,
      soakDays,
      toolchain: RUST_UPDATER_TOOLCHAIN,
      workspace,
    })
    logger.info(
      `update/cargo: cargo update (${path.relative(root, manifest)}, soak ${soakDays}d)`,
    )
    const output = await runCargoUpdate(args, configPath, manifest)
    const updates = parseCargoUpdateOutput(output)
    logger.info(
      `update/cargo: ${updates.length} crate(s) updated in ${path.relative(root, manifest)}.`,
    )
    if (packageName === undefined) {
      const socketPinned = await pinKeelCratesPastSoak(
        manifest,
        configPath,
        RUST_UPDATER_TOOLCHAIN,
      )
      if (socketPinned > 0) {
        logger.info(
          `update/cargo: ${socketPinned} Keel crate(s) re-pinned past the soak deny.`,
        )
      }
    }
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'drives cargo update per first-party Cargo.toml with the native min-publish-age soak gate',
  help: `Usage: node scripts/vowen/update/cargo.mts --soak-days <n> [flags]

  --soak-days <n>    soak window in days (required trust gate)
  (no mode flag)     apply updates with the configured soak window
  --dry-run          print the planned update per root, run nothing
  --package <name>   update one Cargo package in each selected manifest
  --precise <version> update the selected package to this exact version (needs --package)
  --manifest-path <path> select one own Cargo.toml, relative to the repository root
  --workspace        pass --workspace through to cargo update`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
