#!/usr/bin/env node
/**
 * @file Enforce committed `.githooks/` script hygiene when present:
 *   - Must begin with a `#!` shebang.
 *   - Must have the executable bit set (`0o111`).
 *   - Must use LF line endings (no CRLF).
 *   - Must not pipe `curl|wget` into a shell or disable TLS verification.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export interface GithookViolation {
  file: string
  rule:
    | 'githook-missing-shebang'
    | 'githook-not-executable'
    | 'githook-crlf'
    | 'githook-unsafe-command'
  message: string
}

export interface GithooksSummary {
  ok: boolean
  checkedHooks: number
  violations: GithookViolation[]
}

const UNSAFE_HOOK_CMD_RE =
  /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b|\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0\b/u

export function checkGithookContent(
  relPath: string,
  text: string,
  isExecutable: boolean,
): GithookViolation[] {
  const violations: GithookViolation[] = []
  if (!text.startsWith('#!')) {
    violations.push({
      file: relPath,
      rule: 'githook-missing-shebang',
      message: `Git hook "${relPath}" is missing a leading #! shebang.`,
    })
  }
  if (!isExecutable) {
    violations.push({
      file: relPath,
      rule: 'githook-not-executable',
      message: `Git hook "${relPath}" is not executable; run \`chmod +x ${relPath}\`.`,
    })
  }
  if (text.includes('\r\n')) {
    violations.push({
      file: relPath,
      rule: 'githook-crlf',
      message: `Git hook "${relPath}" contains CRLF line endings; normalize to LF.`,
    })
  }
  if (UNSAFE_HOOK_CMD_RE.test(text)) {
    violations.push({
      file: relPath,
      rule: 'githook-unsafe-command',
      message: `Git hook "${relPath}" invokes curl|sh or disables TLS verification.`,
    })
  }
  return violations
}

export function checkGithooks(
  rootDir = REPO_ROOT,
  hooksRelDir = '.githooks',
): GithooksSummary {
  const absDir = path.resolve(rootDir, hooksRelDir)
  if (!existsSync(absDir)) {
    return { ok: true, checkedHooks: 0, violations: [] }
  }
  const violations: GithookViolation[] = []
  let checkedHooks = 0
  for (const name of readdirSync(absDir).toSorted()) {
    if (name.startsWith('.') || name.endsWith('.md')) {
      continue
    }
    const absPath = path.join(absDir, name)
    const st = statSync(absPath)
    if (!st.isFile()) {
      continue
    }
    checkedHooks += 1
    const relPath = `${hooksRelDir}/${name}`
    violations.push(
      ...checkGithookContent(
        relPath,
        readFileSync(absPath, 'utf8'),
        (st.mode & 0o111) !== 0,
      ),
    )
  }
  return {
    ok: violations.length === 0,
    checkedHooks,
    violations,
  }
}

export function runCheckGithooksCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkGithooks(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Git hooks check passed (${summary.checkedHooks} hook(s) verified).`,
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
    'Validate committed .githooks/ scripts have #! shebangs, executable mode, LF endings, and safe commands',
  help: 'Usage: node check-githooks.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckGithooksCli, meta)
}
