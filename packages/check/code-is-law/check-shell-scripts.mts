#!/usr/bin/env node
/**
 * @file Enforce committed shell-script hygiene across `.config/` and
 *   `scripts/` `*.sh` files:
 *   - Must start with a `#!` shebang.
 *   - Must use LF line endings (no CRLF).
 *   - Must not invoke `curl|wget ... | sh|bash`, disable TLS verification, or
 *     run `chmod 777`.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface ShellScriptViolation {
  file: string
  rule:
    | 'sh-missing-shebang'
    | 'sh-crlf'
    | 'sh-curl-pipe-shell'
    | 'sh-tls-disabled'
    | 'sh-chmod-777'
  message: string
}

export interface ShellScriptsSummary {
  ok: boolean
  checkedFiles: number
  violations: ShellScriptViolation[]
}

const CURL_PIPE_RE = /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u
const TLS_DISABLE_RE =
  /\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0\b|\bcurl\b[^\n]*(?:\s-k(?:\s|$)|\s--insecure\b)/u
const CHMOD_777_RE = /\bchmod\b[^\n]*\b0?777\b/u

export function checkShellScriptContent(
  relPath: string,
  text: string,
): ShellScriptViolation[] {
  const violations: ShellScriptViolation[] = []
  if (!text.startsWith('#!')) {
    violations.push({
      file: relPath,
      rule: 'sh-missing-shebang',
      message: `Shell script "${relPath}" is missing a leading #! shebang.`,
    })
  }
  if (text.includes('\r\n')) {
    violations.push({
      file: relPath,
      rule: 'sh-crlf',
      message: `Shell script "${relPath}" contains CRLF line endings; normalize to LF.`,
    })
  }
  const activeLines = text
    .split('\n')
    .filter(line => !line.trimStart().startsWith('#'))
    .join('\n')
  if (CURL_PIPE_RE.test(activeLines)) {
    violations.push({
      file: relPath,
      rule: 'sh-curl-pipe-shell',
      message: `Shell script "${relPath}" pipes curl/wget directly into a shell.`,
    })
  }
  if (TLS_DISABLE_RE.test(activeLines)) {
    violations.push({
      file: relPath,
      rule: 'sh-tls-disabled',
      message: `Shell script "${relPath}" disables TLS certificate verification.`,
    })
  }
  if (CHMOD_777_RE.test(activeLines)) {
    violations.push({
      file: relPath,
      rule: 'sh-chmod-777',
      message: `Shell script "${relPath}" uses world-writable chmod 777.`,
    })
  }
  return violations
}

export function checkShellScripts(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = ['.config', 'scripts'],
): ShellScriptsSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const files: string[] = []
  for (const relRoot of relRoots) {
    const absRoot = path.resolve(rootDir, relRoot)
    if (!index && !existsSync(absRoot)) {
      continue
    }
    collectFiles(rootDir, absRoot, rel => rel.endsWith('.sh'), files, true)
  }
  const unique = [...new Set(files.map(toPosix))].toSorted()
  const violations: ShellScriptViolation[] = []
  for (const relFile of unique) {
    violations.push(
      ...checkShellScriptContent(
        relFile,
        readTextCached(rootDir, relFile),
      ),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles: unique.length,
    violations,
  }
}

export function runCheckShellScriptsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkShellScripts(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Shell scripts check passed (${summary.checkedFiles} script(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate committed .sh scripts under .config/ and scripts/ for shebangs, LF endings, and safe commands',
  help: 'Usage: node check-shell-scripts.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckShellScriptsCli, meta)
}
