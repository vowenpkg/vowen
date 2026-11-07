import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import { sharedTemplateConditionalRustRustToolchainTomlPath } from '../paths/util.mts'
/*
 * @file Code-as-law DRY: the keel's Rust toolchain pin lives in ONE canonical
 *   place — `rust-toolchain.toml`'s `channel` — and every other copy is DERIVED
 *   from it, never hand-synced. Three copies exist because rustup / the docker
 *   prebake / the cargo soak updater each read a different surface:
 *
 *   1. `template/base/conditional/rust/rust-toolchain.toml` `channel` — the
 *      CANONICAL pin (keel; cascades to the root of every rust member,
 *      where rustup discovers it; prebake-pins.mts injects it as
 *      RUST_VERSION). In a member the cascaded root copy IS the canonical.
 *   2. `RUST_UPDATER_TOOLCHAIN` in scripts/vowen/update/cargo.mts — the nightly
 *      the cargo soak updater runs on, unified onto the build pin so there is
 *      NO separate updater-only nightly (`-Zmin-publish-age` is nightly-only).
 *      This check asserts every derived copy equals 1; `--fix` rewrites the
 *      drifted copies from the canonical channel. Fails the gate on drift,
 *      with What / Where / Saw-vs-wanted / Fix. Wired into the check
 *      gate + cascade (--fix). Usage: node
 *      scripts/vowen/check/rust-toolchain-pins-are-synced.mts [--fix]
 *
 *   Absence is judged, not waved through. A JS-only member owes no pin and
 *   passes silently, but a repo that COMPILES Rust — `build.type: rust`, or a
 *   non-empty `capabilities.cargo` in an otherwise-TypeScript repo — fails: with
 *   no pin, cargo resolves whatever rustup defaults to. `repoCompilesRust` in
 *   ../paths.mts is THE authority for that question, shared with the cascade's
 *   `hasRust` conditional trigger so the two cannot disagree about who owes one.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { parseArgs } from 'node:util'
import { debugNs } from '@fleet/lib-stable/debug/output'

import { REPO_ROOT, repoCompilesRust } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'

const logger = getScriptLogger()

// Capture a rust-toolchain.toml `channel = "…"` line as, prefix, value, close-quote
// so a fix can splice a new pin while preserving surrounding whitespace/quoting.
const CHANNEL_RE = /^(\s*channel\s*=\s*")([^"]+)(")/m
// Capture the `RUST_UPDATER_TOOLCHAIN = '…'` assignment the same way, prefix, value, close-quote.
const UPDATER_RE = /(RUST_UPDATER_TOOLCHAIN\s*=\s*')([^']+)(')/

/**
 * The `channel = "…"` value from a `rust-toolchain.toml`, or undefined when the
 * file has no channel line (malformed / not a toolchain file).
 */
export function parseRustChannel(toml: string): string | undefined {
  const m = CHANNEL_RE.exec(toml)
  return m?.[2]
}

/**
 * Rewrite the `channel = "…"` value in a `rust-toolchain.toml`, preserving the
 * surrounding whitespace + quotes, and the rest of the file byte-for-byte.
 * Returns the input unchanged when there is no channel line to rewrite.
 */
export function withRustChannel(toml: string, channel: string): string {
  return toml.replace(
    CHANNEL_RE,
    (_match: string, open: string, _old: string, close: string) =>
      `${open}${channel}${close}`,
  )
}

/**
 * The `RUST_UPDATER_TOOLCHAIN = '…'` value from cargo.mts, or undefined when
 * the constant is absent.
 */
export function parseUpdaterToolchain(cargoMts: string): string | undefined {
  const m = UPDATER_RE.exec(cargoMts)
  return m?.[2]
}

/**
 * Rewrite the `RUST_UPDATER_TOOLCHAIN = '…'` value in cargo.mts, leaving the
 * rest byte-for-byte. Returns the input unchanged when the constant is absent.
 */
export function withUpdaterToolchain(
  cargoMts: string,
  channel: string,
): string {
  return cargoMts.replace(
    UPDATER_RE,
    (_match: string, open: string, _old: string, close: string) =>
      `${open}${channel}${close}`,
  )
}

export interface RunCheckOptions {
  fix?: boolean | undefined
}

/**
 * The exit code for a repo carrying no `rust-toolchain.toml` at all. Silent 0
 * for a JS-only member, which owes no pin; 1 with a fix path for a repo that
 * compiles Rust, where the absence means cargo runs on whatever rustup defaults
 * to. `--fix` cannot resolve this one: choosing a toolchain is a keel
 * decision, and the cascade materializes the pin from the canonical template
 * once the repo's `hasRust` trigger is active.
 */
export function missingPinExitCode(repoRoot: string): number {
  if (!repoCompilesRust(repoRoot)) {
    return 0
  }
  logger.fail(
    [
      '[rust-toolchain-pins-are-synced] This repo compiles Rust but pins no toolchain.',
      `  Where: ${path.join(repoRoot, 'rust-toolchain.toml')} (absent)`,
      '  Saw vs wanted: no pin, so cargo resolves whatever `rustup` defaults to.',
      '  Fix: run the cascade (materializes rust-toolchain.toml from template/base/conditional/rust/), then `pnpm run setup:rust`.',
    ].join('\n'),
  )
  return 1
}

interface Drift {
  where: string
  saw: string
  next: string
  path: string
}

/**
 * Assert the derived Rust-pin copies (RUST_UPDATER_TOOLCHAIN in cargo.mts, and
 * the root rust-toolchain.toml) match the canonical channel. The canonical pin
 * is `template/base/conditional/rust/rust-toolchain.toml` in the keel
 * and the cascaded `<repoRoot>/rust-toolchain.toml`
 * in a member. A repo that compiles Rust owes a root copy either way, the
 * keel included — it declares `capabilities.cargo`, so an absent root
 * copy is itself a drift, resolved from the canonical text by the same `--fix`.
 * `options.fix` rewrites the drifted copies; otherwise a drift fails the gate.
 * Returns the intended exit code (0 = synced, or a JS-only repo owing no pin; 1
 * = malformed canonical, a missing pin in a Rust repo, or drift in check
 * mode).
 */
export function runCheck(
  repoRoot: string,
  options?: RunCheckOptions | undefined,
): number {
  const opts = { __proto__: null, ...options } as RunCheckOptions
  const templateToml =
    sharedTemplateConditionalRustRustToolchainTomlPath(repoRoot)
  const rootToml = path.join(repoRoot, 'rust-toolchain.toml')
  const canonicalPath = existsSync(templateToml) ? templateToml : rootToml
  if (!existsSync(canonicalPath)) {
    // No pin anywhere. Silent for a JS-only member, which owes none — but a repo
    // that COMPILES Rust and has no pin is the false-green this gate exists to
    // stop: cargo falls back to whatever rustup defaults to, so the
    // coverage(off) markers go unhonored and the toolchain differs between a
    // developer's machine and CI.
    return missingPinExitCode(repoRoot)
  }
  const canonical = parseRustChannel(readFileSync(canonicalPath, 'utf8'))
  if (!canonical) {
    logger.fail(
      [
        '[rust-toolchain-pins-are-synced] Canonical rust-toolchain.toml has no `channel`.',
        '',
        `  Where: ${canonicalPath}`,
        '  Wanted: a `channel = "<toolchain>"` line to sync the other pins from.',
        '',
      ].join('\n'),
    )
    return 1
  }
  const drifts: Drift[] = [
    ...(canonicalPath === templateToml
      ? collectRootTomlDrifts(repoRoot, canonicalPath, rootToml, canonical)
      : []),
    ...collectUpdaterToolchainDrifts(repoRoot, canonical),
  ]
  return resolveRustPinDrifts(drifts, canonical, canonicalPath, opts)
}

/**
 * Derived copy 1 (keel-only): the root rust-toolchain.toml. Whether the
 * keel owes one depends on whether IT compiles Rust — it declares
 * `capabilities.cargo` for tools/chapter-bundle, so it does, and rustup
 * discovers the pin by walking up from that workspace. A repo owing a root copy
 * drifts two ways: the file is absent, or its channel differs. Both resolve
 * from the canonical text, so both ride the same --fix.
 */
function collectRootTomlDrifts(
  repoRoot: string,
  canonicalPath: string,
  rootToml: string,
  canonical: string,
): Drift[] {
  if (!existsSync(rootToml)) {
    if (!repoCompilesRust(repoRoot)) {
      return []
    }
    return [
      {
        where:
          'rust-toolchain.toml (root copy) — absent, but this repo compiles Rust',
        saw: 'no file',
        next: readFileSync(canonicalPath, 'utf8'),
        path: rootToml,
      },
    ]
  }
  const content = readFileSync(rootToml, 'utf8')
  const saw = parseRustChannel(content)
  if (!saw || saw === canonical) {
    return []
  }
  return [
    {
      where: 'rust-toolchain.toml `channel` (root copy)',
      saw,
      next: withRustChannel(content, canonical),
      path: rootToml,
    },
  ]
}

/**
 * Derived copy 2: the cargo soak updater's nightly. Template-first, matching
 * the canonical lookup — in the keel the live scripts/vowen tree is a
 * cascade mirror written read-only (0444), so a fix aimed there dies on EACCES;
 * and even where it could write, the next cascade would replace the file from
 * the template and silently undo the sync. A member repo ships no template/, so
 * it falls back to its own copy.
 */
function collectUpdaterToolchainDrifts(
  repoRoot: string,
  canonical: string,
): Drift[] {
  const templateCargoMts = path.join(
    repoRoot,
    'template',
    'base',
    'universal',
    'scripts',
    'keel',
    'update',
    'cargo.mts',
  )
  const rootCargoMts = path.join(
    repoRoot,
    'scripts',
    'keel',
    'update',
    'cargo.mts',
  )
  const cargoMts = existsSync(templateCargoMts)
    ? templateCargoMts
    : rootCargoMts
  if (!existsSync(cargoMts)) {
    return []
  }
  const content = readFileSync(cargoMts, 'utf8')
  const saw = parseUpdaterToolchain(content)
  if (!saw || saw === canonical) {
    return []
  }
  return [
    {
      where: `RUST_UPDATER_TOOLCHAIN (${path.relative(repoRoot, cargoMts)})`,
      saw,
      next: withUpdaterToolchain(content, canonical),
      path: cargoMts,
    },
  ]
}

/**
 * Apply or report the collected drifts. Returns the intended exit code: 0 when
 * synced or repaired, 1 when a drift stands in check mode.
 */
function resolveRustPinDrifts(
  drifts: readonly Drift[],
  canonical: string,
  canonicalPath: string,
  config: RunCheckOptions,
): number {
  const opts = { __proto__: null, ...config } as typeof config
  if (drifts.length === 0) {
    return 0
  }
  if (opts.fix === true) {
    for (let i = 0, { length } = drifts; i < length; i += 1) {
      writeThroughMirrorLock(drifts[i]!.path, drifts[i]!.next)
    }
    debugNs(
      'keel:check',
      `[rust-toolchain-pins-are-synced] Synced ${drifts.length} Rust pin(s) to "${canonical}".`,
    )
    return 0
  }
  logger.fail(
    [
      '[rust-toolchain-pins-are-synced] Rust toolchain pin(s) drifted from the canonical rust-toolchain.toml.',
      `  Canonical: ${canonicalPath} -> "${canonical}"`,
      ...drifts.map(
        d => `    - ${d.where}: saw "${d.saw}", wanted "${canonical}"`,
      ),
      '  Fix: bump the pin in rust-toolchain.toml, then run',
      '  `node scripts/vowen/check/rust-toolchain-pins-are-synced.mts --fix`.',
    ].join('\n'),
  )
  return 1
}

export function main(): void {
  const { values } = parseArgs({
    args: getScriptArgs(),
    options: { fix: { default: false, type: 'boolean' } },
    strict: false,
  })
  process.exitCode = runCheck(REPO_ROOT, { fix: !!values['fix'] })
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'check that derived Rust toolchain pins match the canonical channel',
  help: `Usage: node scripts/vowen/check/rust-toolchain-pins-are-synced.mts [flags]
  --fix   rewrite drifted derived copies to the canonical pin`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
