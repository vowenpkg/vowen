#!/usr/bin/env node
/**
 * @file Enforce `.vowen/checks/` file hygiene when present:
 *
 *   - `.json` artifacts must parse as valid JSON without conflict markers.
 *   - `.mjs` / `.mts` check helpers must use LF line endings and avoid `eval()`
 *     or `NODE_TLS_REJECT_UNAUTHORIZED=0`.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readRepoDirFiles, readTextCached } from './shared.mts'

export interface VowenChecksViolation {
  file: string
  rule:
    | 'vowen-check-invalid-json'
    | 'vowen-check-crlf'
    | 'vowen-check-unsafe-code'
  message: string
}

export interface VowenChecksSummary {
  ok: boolean
  checkedFiles: number
  violations: VowenChecksViolation[]
}

const UNSAFE_CODE_RE =
  /(?:^|[^.\w$])eval\s*\(|\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0\b/u

export function checkVowenCheckFileText(
  relPath: string,
  text: string,
): VowenChecksViolation[] {
  const violations: VowenChecksViolation[] = []
  if (relPath.endsWith('.json')) {
    try {
      JSON.parse(text)
    } catch (error) {
      violations.push({
        file: relPath,
        rule: 'vowen-check-invalid-json',
        message: `Invalid JSON in "${relPath}": ${String(error)}`,
      })
    }
    return violations
  }
  if (text.includes('\r\n')) {
    violations.push({
      file: relPath,
      rule: 'vowen-check-crlf',
      message: `Check script "${relPath}" contains CRLF line endings; normalize to LF.`,
    })
  }
  if (UNSAFE_CODE_RE.test(text)) {
    violations.push({
      file: relPath,
      rule: 'vowen-check-unsafe-code',
      message: `Check script "${relPath}" uses eval() or disables TLS verification.`,
    })
  }
  return violations
}

export function checkVowenChecks(
  rootDir = REPO_ROOT,
  checksRelDir = '.vowen/checks',
): VowenChecksSummary {
  const names = readRepoDirFiles(rootDir, checksRelDir)
  if (!names) {
    return { ok: true, checkedFiles: 0, violations: [] }
  }
  const violations: VowenChecksViolation[] = []
  let checkedFiles = 0
  for (const name of [...names].toSorted()) {
    if (!/\.(?:json|mjs|mts)$/u.test(name)) {
      continue
    }
    checkedFiles += 1
    const relPath = `${checksRelDir}/${name}`
    violations.push(
      ...checkVowenCheckFileText(relPath, readTextCached(rootDir, relPath)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckVowenChecksCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkVowenChecks(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Vowen checks directory passed (${summary.checkedFiles} file(s) verified).`,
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
    'Validate .vowen/checks/ JSON artifacts and JS/TS check helpers for validity, LF endings, and safe code',
  help: 'Usage: node check-vowen-checks.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckVowenChecksCli, meta)
}
