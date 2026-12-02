#!/usr/bin/env node
/**
 * @file Enforce Next.js (`next.config.*`) security & build hygiene: forbid
 *   `ignoreBuildErrors: true`, `ignoreDuringBuilds: true`,
 *   `dangerouslyAllowSVG: true` without `contentSecurityPolicy`, wildcard image
 *   `hostname: '**'` / `'*'`, and `poweredByHeader: true`.
 */

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export interface NextConfigViolation {
  file: string
  line: number
  rule:
    | 'next-ignore-ts-errors'
    | 'next-ignore-eslint-errors'
    | 'next-unsafe-svg-images'
    | 'next-wildcard-image-hostname'
    | 'next-powered-by-header'
  message: string
}

export interface NextConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: NextConfigViolation[]
}

const NEXT_CONFIG_RE = /^next\.config\.(?:js|mjs|cjs|ts|mts)$/u

export function checkNextConfigText(
  relFile: string,
  text: string,
): NextConfigViolation[] {
  const violations: NextConfigViolation[] = []
  const hasCsp = /\bcontentSecurityPolicy\s*:/u.test(text)
  const lines = text.split('\n')

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (
      !trimmed ||
      trimmed.startsWith('//') ||
      trimmed.startsWith('*') ||
      trimmed.startsWith('/*')
    ) {
      continue
    }
    const lineNo = index + 1
    if (/\bignoreBuildErrors\s*:\s*true\b/u.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'next-ignore-ts-errors',
        message:
          'Do not set typescript.ignoreBuildErrors: true in Next.js config.',
      })
    }
    if (/\bignoreDuringBuilds\s*:\s*true\b/u.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'next-ignore-eslint-errors',
        message:
          'Do not set eslint.ignoreDuringBuilds: true in Next.js config.',
      })
    }
    if (/\bdangerouslyAllowSVG\s*:\s*true\b/u.test(trimmed) && !hasCsp) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'next-unsafe-svg-images',
        message:
          'images.dangerouslyAllowSVG: true requires an explicit contentSecurityPolicy.',
      })
    }
    if (/\bhostname\s*:\s*['"]\*\*?['"]/u.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'next-wildcard-image-hostname',
        message:
          'Restrict Next.js images.remotePatterns hostname instead of wildcard "*"/"**".',
      })
    }
    if (/\bpoweredByHeader\s*:\s*true\b/u.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'next-powered-by-header',
        message:
          'Keep poweredByHeader: false to avoid exposing X-Powered-By: Next.js.',
      })
    }
  }
  return violations
}

export function checkNextConfig(rootDir = REPO_ROOT): NextConfigSummary {
  const files: string[] = []
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.isFile() && NEXT_CONFIG_RE.test(entry.name)) {
      files.push(entry.name)
    }
  }
  const sortedFiles = files.toSorted()
  const violations: NextConfigViolation[] = []
  for (const rel of sortedFiles) {
    violations.push(
      ...checkNextConfigText(
        rel,
        readFileSync(path.resolve(rootDir, rel), 'utf8'),
      ),
    )
  }
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function runCheckNextConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkNextConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Next.js config check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce Next.js config security & build hygiene (type/lint errors, SVG CSP, image hostnames, poweredByHeader)',
  help: 'Usage: node check-next-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckNextConfigCli, meta)
}
