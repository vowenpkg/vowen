#!/usr/bin/env node
/**
 * @file Enforce Zig package & build hygiene (`build.zig.zon`, `build.zig`):
 *   forbid plaintext `http://` dependency URLs, require `.hash` alongside every
 *   `.url` dependency in `build.zig.zon`, and forbid `curl|wget` piped into a
 *   shell in `build.zig`.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface ZigBuildViolation {
  file: string
  line?: number
  rule:
    | 'zig-plaintext-http-url'
    | 'zig-dependency-missing-hash'
    | 'zig-curl-pipe-shell'
  message: string
}

export interface ZigBuildSummary {
  ok: boolean
  checkedFiles: number
  violations: ZigBuildViolation[]
}

const HTTP_RE = /"http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu
const ZON_DEP_BLOCK_RE = /\.[a-zA-Z0-9_]+\s*=\s*\.\{([^{}]*\.url\s*=[^{}]*)\}/gu
const CURL_PIPE_RE = /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u

export function checkZigFileText(
  relFile: string,
  text: string,
): ZigBuildViolation[] {
  const violations: ZigBuildViolation[] = []
  const isZon = relFile.endsWith('.zon')
  const lines = text.split('\n')

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('//')) {
      continue
    }
    const lineNo = index + 1
    if (HTTP_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'zig-plaintext-http-url',
        message: 'Use https:// for Zig dependency URLs.',
      })
    }
    if (!isZon && CURL_PIPE_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'zig-curl-pipe-shell',
        message: 'Avoid piping curl/wget into a shell in build.zig.',
      })
    }
  }

  if (isZon) {
    for (const match of text.matchAll(ZON_DEP_BLOCK_RE)) {
      const body = match[1]!
      if (!/\.hash\s*=\s*"[^"]+"/u.test(body)) {
        violations.push({
          file: relFile,
          rule: 'zig-dependency-missing-hash',
          message:
            'Every .url dependency in build.zig.zon must pin a non-empty .hash.',
        })
      }
    }
  }
  return violations
}

export function checkZigBuild(rootDir = REPO_ROOT): ZigBuildSummary {
  const violations: ZigBuildViolation[] = []
  let checkedFiles = 0
  for (const rel of ['build.zig.zon', 'build.zig']) {
    if (!hasRepoFile(rootDir, rel)) {
      continue
    }
    checkedFiles += 1
    violations.push(...checkZigFileText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles, violations }
}

export function runCheckZigBuildCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkZigBuild(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Zig build check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce Zig build/package hygiene (HTTPS URLs, pinned .hash in build.zig.zon, no curl-pipe-sh in build.zig)',
  help: 'Usage: node check-zig-build.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckZigBuildCli, meta)
}
