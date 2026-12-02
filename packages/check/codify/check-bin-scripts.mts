#!/usr/bin/env node
/**
 * @file Enforce CLI entrypoint hygiene under `bin/`:
 *
 *   - Every script file in `bin/` must start with a `#!` shebang.
 *   - Must use LF line endings (CRLF breaks POSIX shebang execution).
 *   - Must not start with a UTF-8 BOM.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readRepoDirFiles, readTextCached } from './shared.mts'

export interface BinScriptViolation {
  file: string
  rule: 'bin-utf8-bom' | 'bin-missing-shebang' | 'bin-crlf'
  message: string
}

export interface BinScriptsSummary {
  ok: boolean
  checkedFiles: number
  violations: BinScriptViolation[]
}

export function checkBinScriptContent(
  relPath: string,
  text: string,
): BinScriptViolation[] {
  const violations: BinScriptViolation[] = []
  if (text.startsWith('\uFEFF')) {
    violations.push({
      file: relPath,
      rule: 'bin-utf8-bom',
      message: `CLI entrypoint "${relPath}" starts with a UTF-8 BOM, breaking shebang parsing.`,
    })
  }
  const stripped = text.replace(/^\uFEFF/u, '')
  if (!stripped.startsWith('#!')) {
    violations.push({
      file: relPath,
      rule: 'bin-missing-shebang',
      message: `CLI entrypoint "${relPath}" must begin with a \`#!\` shebang.`,
    })
  }
  if (text.includes('\r\n')) {
    violations.push({
      file: relPath,
      rule: 'bin-crlf',
      message: `CLI entrypoint "${relPath}" contains CRLF line endings, breaking POSIX shebangs.`,
    })
  }
  return violations
}

export function checkBinScripts(
  rootDir = REPO_ROOT,
  binRelDir = 'bin',
): BinScriptsSummary {
  const names = readRepoDirFiles(rootDir, binRelDir)
  if (!names) {
    return { ok: true, checkedFiles: 0, violations: [] }
  }
  const violations: BinScriptViolation[] = []
  let checkedFiles = 0
  for (const name of [...names].toSorted()) {
    checkedFiles += 1
    const relPath = `${binRelDir}/${name}`
    violations.push(
      ...checkBinScriptContent(relPath, readTextCached(rootDir, relPath)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckBinScriptsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkBinScripts(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Bin scripts check passed (${summary.checkedFiles} CLI entrypoint(s) verified).`,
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
    'Validate bin/ CLI entrypoints have #! shebangs, LF line endings, and no UTF-8 BOM',
  help: 'Usage: node check-bin-scripts.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckBinScriptsCli, meta)
}
