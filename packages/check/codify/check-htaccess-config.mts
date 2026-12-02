#!/usr/bin/env node
/**
 * @file Enforce Apache `.htaccess` security hygiene: forbid directory listing
 *   (`Options +Indexes`), `ServerSignature On`, `php_flag display_errors on` /
 *   `register_globals on`, and wildcard CORS paired with credentials.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readTextCached,
} from './shared.mts'

export interface HtaccessViolation {
  file: string
  line: number
  rule:
    | 'htaccess-directory-indexes'
    | 'htaccess-server-signature-on'
    | 'htaccess-insecure-php-flag'
    | 'htaccess-wildcard-cors-credentials'
  message: string
}

export interface HtaccessSummary {
  ok: boolean
  checkedFiles: number
  violations: HtaccessViolation[]
}

const RULES: ReadonlyArray<{
  rule: Exclude<HtaccessViolation['rule'], 'htaccess-wildcard-cors-credentials'>
  re: RegExp
  message: string
}> = [
  {
    rule: 'htaccess-directory-indexes',
    re: /^Options\b[^\n]*\s\+?Indexes(?:\s|$)/iu,
    message: 'Disable Apache directory listing (Options -Indexes).',
  },
  {
    rule: 'htaccess-server-signature-on',
    re: /^ServerSignature\s+On\b/iu,
    message: 'Set ServerSignature Off to avoid leaking Apache version info.',
  },
  {
    rule: 'htaccess-insecure-php-flag',
    re: /^php_flag\s+(?:display_errors|register_globals)\s+(?:on|1)\b/iu,
    message:
      'Do not enable insecure PHP flags (display_errors/register_globals) in .htaccess.',
  },
]

export function checkHtaccessText(
  relFile: string,
  text: string,
): HtaccessViolation[] {
  const violations: HtaccessViolation[] = []
  const lines = text.split('\n')
  let hasWildcardOrigin = false
  let credsLine = 0

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.replace(/#.*$/u, '').trim()
    if (!trimmed) {
      continue
    }
    const lineNo = index + 1
    for (const spec of RULES) {
      if (spec.re.test(trimmed)) {
        violations.push({
          file: relFile,
          line: lineNo,
          rule: spec.rule,
          message: spec.message,
        })
      }
    }
    if (/Access-Control-Allow-Origin['"]?\s+['"]?\*['"]?/iu.test(trimmed)) {
      hasWildcardOrigin = true
    }
    if (
      /Access-Control-Allow-Credentials['"]?\s+['"]?true['"]?/iu.test(trimmed)
    ) {
      credsLine = lineNo
    }
  }
  if (hasWildcardOrigin && credsLine > 0) {
    violations.push({
      file: relFile,
      line: credsLine,
      rule: 'htaccess-wildcard-cors-credentials',
      message:
        'Never pair Access-Control-Allow-Origin "*" with Access-Control-Allow-Credentials "true".',
    })
  }
  return violations
}

export function checkHtaccessConfig(rootDir = REPO_ROOT): HtaccessSummary {
  const index = getActiveRepoFileIndex(rootDir)
  let files: string[]
  if (index) {
    const hits = index.byBase.get('.htaccess')
    files = hits ? [...hits].toSorted() : []
  } else {
    files = []
    collectFiles(rootDir, rootDir, name => name === '.htaccess', files)
  }
  const sortedFiles = files.toSorted()
  const violations: HtaccessViolation[] = []
  for (const rel of sortedFiles) {
    violations.push(...checkHtaccessText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function runCheckHtaccessConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkHtaccessConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Apache .htaccess check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce Apache .htaccess security hygiene (no Indexes, ServerSignature Off, safe PHP flags, safe CORS)',
  help: 'Usage: node check-htaccess-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckHtaccessConfigCli, meta)
}
