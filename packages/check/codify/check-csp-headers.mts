#!/usr/bin/env node
/**
 * @file Enforce `_headers` HTTP security header hygiene (Cloudflare Pages /
 *   Netlify): forbid `Content-Security-Policy` with `'unsafe-eval'` or
 *   wildcard `script-src *`, forbid `Access-Control-Allow-Origin: *` paired
 *   with `Access-Control-Allow-Credentials: true`, forbid `X-Frame-Options:
 *   ALLOWALL`, and forbid `Strict-Transport-Security: max-age=0`.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface CspHeadersViolation {
  file: string
  line: number
  rule:
    | 'headers-unsafe-csp'
    | 'headers-wildcard-cors-credentials'
    | 'headers-insecure-frame-options'
    | 'headers-disabled-hsts'
  message: string
}

export interface CspHeadersSummary {
  ok: boolean
  checkedFiles: number
  violations: CspHeadersViolation[]
}

const CANDIDATES = ['_headers', 'public/_headers', 'static/_headers']

export function checkCspHeadersText(
  relFile: string,
  text: string,
): CspHeadersViolation[] {
  const violations: CspHeadersViolation[] = []
  const lines = text.split('\n')
  let routeWildcardCors = false
  let routeCredsLine = 0

  const flushRoute = () => {
    if (routeWildcardCors && routeCredsLine > 0) {
      violations.push({
        file: relFile,
        line: routeCredsLine,
        rule: 'headers-wildcard-cors-credentials',
        message:
          'Never pair Access-Control-Allow-Origin: * with Access-Control-Allow-Credentials: true.',
      })
    }
    routeWildcardCors = false
    routeCredsLine = 0
  }

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const raw = lines[index]!
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const lineNo = index + 1
    if (!/^\s/u.test(raw)) {
      flushRoute()
      continue
    }
    if (
      /^Content-Security-Policy\s*:/iu.test(trimmed) &&
      (/'unsafe-eval'/iu.test(trimmed) ||
        /\bscript-src\b[^;]*\s\*(?:\s|;|$)/iu.test(trimmed))
    ) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'headers-unsafe-csp',
        message:
          'Avoid unsafe-eval or wildcard script-src * in Content-Security-Policy.',
      })
    }
    if (/^X-Frame-Options\s*:\s*ALLOWALL\b/iu.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'headers-insecure-frame-options',
        message: 'Avoid X-Frame-Options: ALLOWALL; use DENY or SAMEORIGIN.',
      })
    }
    if (
      /^Strict-Transport-Security\s*:[^;\n]*\bmax-age\s*=\s*0\b/iu.test(trimmed)
    ) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'headers-disabled-hsts',
        message: 'Do not disable HSTS with max-age=0.',
      })
    }
    if (/^Access-Control-Allow-Origin\s*:\s*\*$/iu.test(trimmed)) {
      routeWildcardCors = true
    }
    if (/^Access-Control-Allow-Credentials\s*:\s*true$/iu.test(trimmed)) {
      routeCredsLine = lineNo
    }
  }
  flushRoute()
  return violations
}

export function checkCspHeaders(rootDir = REPO_ROOT): CspHeadersSummary {
  const violations: CspHeadersViolation[] = []
  let checkedFiles = 0
  for (const rel of CANDIDATES) {
    if (!hasRepoFile(rootDir, rel)) {
      continue
    }
    checkedFiles += 1
    violations.push(...checkCspHeadersText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles, violations }
}

export function runCheckCspHeadersCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkCspHeaders(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `CSP/HTTP headers check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce _headers HTTP security hygiene (safe CSP, no wildcard CORS+credentials, HSTS, X-Frame-Options)',
  help: 'Usage: node check-csp-headers.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckCspHeadersCli, meta)
}
