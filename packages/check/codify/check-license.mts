#!/usr/bin/env node
/**
 * @file Enforce root `LICENSE` / `LICENSE.md` presence and completeness when
 *   root `package.json` declares a `license` field: must exist, be non-empty,
 *   and contain no unreplaced template placeholders (`<year>`, `[fullname]`).
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface LicenseViolation {
  rule:
    | 'missing-license-file'
    | 'empty-license-file'
    | 'placeholder-license-text'
  file: string
  message: string
}

export interface LicenseCheckSummary {
  ok: boolean
  checked: boolean
  file?: string
  violations: LicenseViolation[]
}

const PLACEHOLDER_RE =
  /<(?:year|name|copyright holders)>|\[(?:yyyy|year|fullname|name of copyright owner)\]/iu

export function checkLicense(rootDir = REPO_ROOT): LicenseCheckSummary {
  if (!hasRepoFile(rootDir, 'package.json')) {
    return { ok: true, checked: false, violations: [] }
  }
  const pkg = JSON.parse(readTextCached(rootDir, 'package.json')) as {
    license?: unknown
    private?: unknown
  }
  const declaredLicense =
    typeof pkg.license === 'string' ? pkg.license.trim() : ''
  if (!declaredLicense || declaredLicense === 'UNLICENSED') {
    return { ok: true, checked: false, violations: [] }
  }

  const licenseName = hasRepoFile(rootDir, 'LICENSE')
    ? 'LICENSE'
    : hasRepoFile(rootDir, 'LICENSE.md')
      ? 'LICENSE.md'
      : undefined
  if (!licenseName) {
    return {
      ok: false,
      checked: true,
      violations: [
        {
          rule: 'missing-license-file',
          file: 'LICENSE',
          message: `package.json declares license "${declaredLicense}" but no root LICENSE or LICENSE.md exists.`,
        },
      ],
    }
  }

  const text = readFileSync(path.resolve(rootDir, licenseName), 'utf8').trim()
  const violations: LicenseViolation[] = []
  if (text.length === 0) {
    violations.push({
      rule: 'empty-license-file',
      file: licenseName,
      message: `${licenseName} is empty.`,
    })
  } else if (PLACEHOLDER_RE.test(text)) {
    violations.push({
      rule: 'placeholder-license-text',
      file: licenseName,
      message: `${licenseName} contains an unreplaced copyright placeholder.`,
    })
  }

  return {
    ok: violations.length === 0,
    checked: true,
    file: licenseName,
    violations,
  }
}

export function runCheckLicenseCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkLicense(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.checked
        ? `License check passed (${summary.file}).`
        : 'License check passed (no license declared).',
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
    'Verify root LICENSE / LICENSE.md exists, is non-empty, and has no template placeholders when package.json declares a license',
  help: 'Usage: node check-license.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckLicenseCli, meta)
}
