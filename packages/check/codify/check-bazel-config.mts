#!/usr/bin/env node
/**
 * @file Enforce Bazel (`MODULE.bazel`, `WORKSPACE`, `WORKSPACE.bazel`,
 *   `.bazelrc`) supply-chain hygiene: forbid plaintext `http://` archive or
 *   remote cache URLs, forbid `http_archive` without `sha256` / `integrity`,
 *   forbid `git_repository` pinned to mutable `branch = "main"` / `"master"`,
 *   and forbid `--insecure` flags in `.bazelrc`.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface BazelViolation {
  file: string
  line?: number
  rule:
    | 'bazel-plaintext-http-url'
    | 'bazel-unhashed-http-archive'
    | 'bazel-mutable-git-branch'
    | 'bazel-insecure-flag'
  message: string
}

export interface BazelConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: BazelViolation[]
}

const CANDIDATES = ['MODULE.bazel', 'WORKSPACE', 'WORKSPACE.bazel', '.bazelrc']
const HTTP_RE = /\bhttp:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu
const HTTP_ARCHIVE_RE = /\bhttp_archive\s*\(([\s\S]*?)\)/gu

export function checkBazelText(
  relFile: string,
  text: string,
): BazelViolation[] {
  const violations: BazelViolation[] = []
  const lines = text.split('\n')

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.replace(/#.*$/u, '').trim()
    if (!trimmed) {
      continue
    }
    const lineNo = index + 1
    if (HTTP_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'bazel-plaintext-http-url',
        message: 'Use https:// for Bazel archive and remote cache URLs.',
      })
    }
    if (/\bbranch\s*=\s*['"](?:main|master)['"]/u.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'bazel-mutable-git-branch',
        message:
          'Pin Bazel git_repository to a commit SHA instead of main/master.',
      })
    }
    if (
      /(?:^|\s)--(?:insecure|tls_client_certificate=false)\b/u.test(trimmed)
    ) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'bazel-insecure-flag',
        message: 'Do not pass --insecure flags in .bazelrc.',
      })
    }
  }

  for (const match of text.matchAll(HTTP_ARCHIVE_RE)) {
    const body = match[1]!
    if (!/\b(?:sha256|integrity)\s*=/u.test(body)) {
      violations.push({
        file: relFile,
        rule: 'bazel-unhashed-http-archive',
        message:
          'Bazel http_archive call must pin an explicit sha256 or integrity hash.',
      })
    }
  }
  return violations
}

export function checkBazelConfig(rootDir = REPO_ROOT): BazelConfigSummary {
  const violations: BazelViolation[] = []
  let checkedFiles = 0
  for (const rel of CANDIDATES) {
    if (!hasRepoFile(rootDir, rel)) {
      continue
    }
    checkedFiles += 1
    violations.push(...checkBazelText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles, violations }
}

export function runCheckBazelConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkBazelConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Bazel config check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce Bazel supply-chain hygiene (HTTPS URLs, pinned http_archive hashes, commit pins, no --insecure)',
  help: 'Usage: node check-bazel-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckBazelConfigCli, meta)
}
