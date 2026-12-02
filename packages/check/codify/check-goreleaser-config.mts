#!/usr/bin/env node
/**
 * @file Enforce GoReleaser (`.goreleaser.yml` / `.yaml`) supply-chain hygiene:
 *   forbid disabling checksums (`disable: true`), weak checksum algorithms
 *   (`md5` / `sha1`), `skip_tls_verify: true`, plaintext `http://` endpoints,
 *   and `curl|wget` piped to a shell in hooks.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface GoreleaserViolation {
  file: string
  line: number
  rule:
    | 'goreleaser-checksum-disabled'
    | 'goreleaser-weak-checksum-algo'
    | 'goreleaser-tls-skip-verify'
    | 'goreleaser-plaintext-http'
    | 'goreleaser-curl-pipe-shell'
  message: string
}

export interface GoreleaserSummary {
  ok: boolean
  checkedFiles: number
  violations: GoreleaserViolation[]
}

const CANDIDATES = [
  '.goreleaser.yml',
  '.goreleaser.yaml',
  'goreleaser.yml',
  'goreleaser.yaml',
]

export function checkGoreleaserText(
  relFile: string,
  text: string,
): GoreleaserViolation[] {
  const violations: GoreleaserViolation[] = []
  const lines = text.split('\n')
  let inChecksum = false

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const raw = lines[index]!
    const trimmed = raw.replace(/#.*$/u, '').trim()
    if (!trimmed) {
      continue
    }
    const lineNo = index + 1
    if (!/^\s/u.test(raw)) {
      inChecksum = /^checksum\s*:/u.test(trimmed)
    }
    if (inChecksum && /^disable\s*:\s*true\b/iu.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'goreleaser-checksum-disabled',
        message: 'Keep release checksum generation enabled in GoReleaser.',
      })
    }
    if (/\balgorithm\s*:\s*['"]?(?:md5|sha1)['"]?\b/iu.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'goreleaser-weak-checksum-algo',
        message:
          'Use sha256 or sha512 for GoReleaser checksums instead of md5/sha1.',
      })
    }
    if (/\bskip_tls_verify\s*:\s*true\b/iu.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'goreleaser-tls-skip-verify',
        message: 'Do not set skip_tls_verify: true in GoReleaser.',
      })
    }
    if (/\bhttp:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'goreleaser-plaintext-http',
        message: 'Use https:// for remote URLs in GoReleaser.',
      })
    }
    if (/\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'goreleaser-curl-pipe-shell',
        message: 'Avoid piping curl/wget into a shell in GoReleaser hooks.',
      })
    }
  }
  return violations
}

export function checkGoreleaserConfig(rootDir = REPO_ROOT): GoreleaserSummary {
  const violations: GoreleaserViolation[] = []
  let checkedFiles = 0
  for (const rel of CANDIDATES) {
    if (!hasRepoFile(rootDir, rel)) {
      continue
    }
    checkedFiles += 1
    violations.push(...checkGoreleaserText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles, violations }
}

export function runCheckGoreleaserConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkGoreleaserConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `GoReleaser config check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce GoReleaser supply-chain hygiene (strong checksums enabled, TLS verification, HTTPS URLs, safe hooks)',
  help: 'Usage: node check-goreleaser-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckGoreleaserConfigCli, meta)
}
