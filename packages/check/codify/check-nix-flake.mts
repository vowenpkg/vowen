#!/usr/bin/env node
/**
 * @file Enforce Nix flake supply-chain hygiene (`flake.nix` / `flake.lock`):
 *   forbid plaintext `http://` URLs, `--impure` evaluation flags, and unhashed
 *   `fetchTarball`/`fetchurl` calls in `flake.nix`; validate `flake.lock` JSON
 *   and require `narHash` on every locked node.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface NixFlakeViolation {
  file: string
  line?: number
  rule:
    | 'nix-plaintext-http-url'
    | 'nix-impure-flag'
    | 'nix-unhashed-fetch'
    | 'invalid-flake-lock'
    | 'nix-lock-missing-nar-hash'
  message: string
}

export interface NixFlakeSummary {
  ok: boolean
  checkedFiles: number
  violations: NixFlakeViolation[]
}

const PLAINTEXT_HTTP_RE =
  /["']http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu
const FETCH_CALL_RE =
  /\b(?:builtins\.)?(?:fetchTarball|fetchurl)\s*(?:"[^"]*"|\{[^}]*\})/gu

export function checkFlakeNixText(
  relFile: string,
  text: string,
): NixFlakeViolation[] {
  const violations: NixFlakeViolation[] = []
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.replace(/#.*$/u, '').trim()
    if (!trimmed) {
      continue
    }
    const lineNo = index + 1
    if (PLAINTEXT_HTTP_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'nix-plaintext-http-url',
        message:
          'Use https:// or flake input URLs instead of plaintext http:// in flake.nix.',
      })
    }
    if (/--impure\b/u.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'nix-impure-flag',
        message:
          'Avoid --impure evaluation in flake.nix for reproducible builds.',
      })
    }
  }

  for (const match of text.matchAll(FETCH_CALL_RE)) {
    const call = match[0]
    if (!/\b(?:sha256|hash)\s*=/u.test(call)) {
      violations.push({
        file: relFile,
        rule: 'nix-unhashed-fetch',
        message:
          'Nix fetchTarball/fetchurl call must pin an explicit sha256 or hash.',
      })
    }
  }
  return violations
}

export function checkFlakeLockText(
  relFile: string,
  rawText: string,
): NixFlakeViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        file: relFile,
        rule: 'invalid-flake-lock',
        message: `Invalid JSON in ${relFile}: ${String(error)}`,
      },
    ]
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return [
      {
        file: relFile,
        rule: 'invalid-flake-lock',
        message: `${relFile} must be a JSON object.`,
      },
    ]
  }
  const nodes = (parsed as Record<string, unknown>)['nodes']
  if (!nodes || typeof nodes !== 'object' || Array.isArray(nodes)) {
    return [
      {
        file: relFile,
        rule: 'invalid-flake-lock',
        message: `${relFile} must contain a "nodes" object.`,
      },
    ]
  }

  const violations: NixFlakeViolation[] = []
  for (const [name, entry] of Object.entries(
    nodes as Record<string, unknown>,
  )) {
    if (name === 'root' || !entry || typeof entry !== 'object') {
      continue
    }
    const locked = (entry as Record<string, unknown>)['locked']
    if (locked && typeof locked === 'object') {
      const narHash = (locked as Record<string, unknown>)['narHash']
      if (typeof narHash !== 'string' || !narHash.trim()) {
        violations.push({
          file: relFile,
          rule: 'nix-lock-missing-nar-hash',
          message: `Locked Nix flake node "${name}" is missing a non-empty narHash.`,
        })
      }
    }
  }
  return violations
}

export function checkNixFlake(rootDir = REPO_ROOT): NixFlakeSummary {
  const violations: NixFlakeViolation[] = []
  let checkedFiles = 0
  if (hasRepoFile(rootDir, 'flake.nix')) {
    checkedFiles += 1
    violations.push(
      ...checkFlakeNixText('flake.nix', readTextCached(rootDir, 'flake.nix')),
    )
  }
  if (hasRepoFile(rootDir, 'flake.lock')) {
    checkedFiles += 1
    violations.push(
      ...checkFlakeLockText(
        'flake.lock',
        readTextCached(rootDir, 'flake.lock'),
      ),
    )
  }
  return { ok: violations.length === 0, checkedFiles, violations }
}

export function runCheckNixFlakeCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkNixFlake(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Nix flake check passed (${summary.checkedFiles} file(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      const loc = v.line ? `${v.file}:${v.line}` : v.file
      console.error(`FAIL [${v.rule}] ${loc}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Enforce Nix flake supply-chain hygiene (HTTPS URLs, pinned fetch hashes, flake.lock narHash integrity)',
  help: 'Usage: node check-nix-flake.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckNixFlakeCli, meta)
}
