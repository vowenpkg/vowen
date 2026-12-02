#!/usr/bin/env node
/**
 * @file Enforce Cargo manifest supply-chain hygiene when `Cargo.toml` exists:
 *
 *   - Block wildcard `"*"` crate versions.
 *   - Block plaintext `http://` git or registry URLs.
 *   - Require `git = "..."` dependencies to pin `rev =` or `tag =`.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface CargoConfigViolation {
  file: string
  line: number
  rule:
    | 'cargo-wildcard-version'
    | 'cargo-plaintext-url'
    | 'cargo-unpinned-git-dep'
  message: string
}

export interface CargoConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: CargoConfigViolation[]
}

const WILDCARD_DEP_RE =
  /^[A-Za-z0-9_-]+\s*=\s*(?:"\*"|\{[^}]*version\s*=\s*"\*"[^}]*\})/u
const PLAINTEXT_CARGO_URL_RE =
  /\b(?:git|registry|index)\s*=\s*"http:\/\/(?!(?:localhost|127\.0\.0\.1))/iu
const UNPINNED_GIT_DEP_RE =
  /^[A-Za-z0-9_-]+\s*=\s*\{[^}]*\bgit\s*=\s*"[^"]+"[^}]*\}/u

export function checkCargoTomlText(
  relPath: string,
  text: string,
): CargoConfigViolation[] {
  const violations: CargoConfigViolation[] = []
  const lines = text.split('\n')
  let inDeps = false
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (trimmed.startsWith('[')) {
      inDeps = /^\[(?:[\w.-]+\.)?(?:dev-|build-)?dependencies(?:\.|\])/u.test(
        trimmed,
      )
      continue
    }
    if (PLAINTEXT_CARGO_URL_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'cargo-plaintext-url',
        message:
          'Plaintext http:// URL in Cargo.toml is forbidden; use https://.',
      })
    }
    if (!inDeps) {
      continue
    }
    if (WILDCARD_DEP_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'cargo-wildcard-version',
        message:
          'Wildcard "*" Cargo dependency version is forbidden; pin a semver range.',
      })
    }
    if (
      UNPINNED_GIT_DEP_RE.test(trimmed) &&
      !/\b(?:rev|tag)\s*=/u.test(trimmed)
    ) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'cargo-unpinned-git-dep',
        message:
          'Cargo git dependency must pin an immutable `rev` or `tag` rather than tracking a floating branch.',
      })
    }
  }
  return violations
}

export function checkCargoConfig(
  rootDir = REPO_ROOT,
  relFiles: readonly string[] = ['Cargo.toml'],
): CargoConfigSummary {
  const violations: CargoConfigViolation[] = []
  let checkedFiles = 0
  for (const relFile of relFiles) {
    if (!hasRepoFile(rootDir, relFile)) {
      continue
    }
    checkedFiles += 1
    violations.push(
      ...checkCargoTomlText(relFile, readTextCached(rootDir, relFile)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckCargoConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkCargoConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Cargo config check passed (${summary.checkedFiles} manifest(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate Cargo.toml supply-chain rules (no wildcard versions, no plaintext HTTP, pinned git deps)',
  help: 'Usage: node check-cargo-config.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckCargoConfigCli, meta)
}
