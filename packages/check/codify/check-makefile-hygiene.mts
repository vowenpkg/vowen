#!/usr/bin/env node
/**
 * @file Enforce `Makefile` / `GNUmakefile` security hygiene when present:
 *   block `curl|wget ... | sh|bash`, disabled TLS verification, `chmod 777`,
 *   and hardcoded secret assignments.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface MakefileViolation {
  file: string
  line: number
  rule:
    | 'makefile-curl-pipe-shell'
    | 'makefile-tls-disabled'
    | 'makefile-chmod-777'
    | 'makefile-hardcoded-secret'
  message: string
}

export interface MakefileSummary {
  ok: boolean
  checkedFiles: number
  violations: MakefileViolation[]
}

const CURL_PIPE_RE = /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u
const TLS_DISABLE_RE =
  /\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0\b|\bcurl\b[^\n]*(?:\s-k(?:\s|$)|\s--insecure\b)/u
const CHMOD_777_RE = /\bchmod\b[^\n]*\b0?777\b/u
const HARDCODED_SECRET_RE =
  /^(?:export\s+)?[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY)[A-Z0-9_]*\s*(?::|\?)?=\s*(?!\$)[^\s#]+/u

export function checkMakefileText(
  relPath: string,
  text: string,
): MakefileViolation[] {
  const violations: MakefileViolation[] = []
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (CURL_PIPE_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'makefile-curl-pipe-shell',
        message:
          'Piping curl/wget directly into a shell in Makefile is forbidden.',
      })
    }
    if (TLS_DISABLE_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'makefile-tls-disabled',
        message: 'Disabling TLS verification in Makefile is forbidden.',
      })
    }
    if (CHMOD_777_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'makefile-chmod-777',
        message: 'World-writable chmod 777 in Makefile is forbidden.',
      })
    }
    if (HARDCODED_SECRET_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'makefile-hardcoded-secret',
        message:
          'Hardcoded secret value in Makefile is forbidden; read from environment.',
      })
    }
  }
  return violations
}

export function checkMakefileHygiene(
  rootDir = REPO_ROOT,
  candidates: readonly string[] = ['Makefile', 'GNUmakefile'],
): MakefileSummary {
  const violations: MakefileViolation[] = []
  let checkedFiles = 0
  for (const relPath of candidates) {
    if (!hasRepoFile(rootDir, relPath)) {
      continue
    }
    checkedFiles += 1
    violations.push(
      ...checkMakefileText(relPath, readTextCached(rootDir, relPath)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckMakefileHygieneCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkMakefileHygiene(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Makefile hygiene check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Validate Makefile/GNUmakefile disallow curl|sh, disabled TLS, chmod 777, and hardcoded secrets',
  help: 'Usage: node check-makefile-hygiene.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckMakefileHygieneCli, meta)
}
