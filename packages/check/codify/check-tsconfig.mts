#!/usr/bin/env node
/**
 * @file Enforce TypeScript strictness across root and `.config/` tsconfig
 *   files: valid JSONC syntax, never `"strict": false`, and never
 *   `"noImplicitAny": false`.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  hasRepoFile,
  readRepoDirFiles,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface TsconfigViolation {
  file: string
  rule:
    | 'invalid-tsconfig'
    | 'tsconfig-strict-disabled'
    | 'tsconfig-no-implicit-any-disabled'
  message: string
}

export interface TsconfigCheckSummary {
  ok: boolean
  checkedConfigs: number
  violations: TsconfigViolation[]
}

export function stripJsoncComments(raw: string): string {
  let out = ''
  let inString = false
  let escaped = false
  for (let i = 0, { length } = raw; i < length; i += 1) {
    const ch = raw[i]!
    const next = raw[i + 1] ?? ''
    if (inString) {
      out += ch
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') {
        i += 1
      }
      out += '\n'
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) {
        i += 1
      }
      i += 1
      continue
    }
    out += ch
  }
  return out.replace(/,\s*([}\]])/gu, '$1')
}

export function checkTsconfigText(
  relPath: string,
  rawText: string,
): TsconfigViolation[] {
  const violations: TsconfigViolation[] = []
  let parsed: unknown
  try {
    parsed = JSON.parse(stripJsoncComments(rawText))
  } catch (error) {
    violations.push({
      file: relPath,
      rule: 'invalid-tsconfig',
      message: `Invalid JSONC in "${relPath}": ${String(error)}`,
    })
    return violations
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    violations.push({
      file: relPath,
      rule: 'invalid-tsconfig',
      message: `Tsconfig "${relPath}" root must be an object.`,
    })
    return violations
  }
  const opts = (parsed as { compilerOptions?: unknown }).compilerOptions
  if (opts && typeof opts === 'object' && !Array.isArray(opts)) {
    const compilerOptions = opts as Record<string, unknown>
    if (compilerOptions['strict'] === false) {
      violations.push({
        file: relPath,
        rule: 'tsconfig-strict-disabled',
        message: `Tsconfig "${relPath}" sets "strict": false; TypeScript strict mode must stay enabled.`,
      })
    }
    if (compilerOptions['noImplicitAny'] === false) {
      violations.push({
        file: relPath,
        rule: 'tsconfig-no-implicit-any-disabled',
        message: `Tsconfig "${relPath}" sets "noImplicitAny": false; implicit any is forbidden.`,
      })
    }
  }
  return violations
}

function collectTsconfigs(rootDir: string): string[] {
  const found: string[] = []
  for (const relDir of ['', '.config']) {
    const names = readRepoDirFiles(rootDir, relDir)
    if (!names) {
      continue
    }
    for (const name of names) {
      if (!/^tsconfig(?:\.[^/]+)?\.json$/u.test(name)) {
        continue
      }
      found.push(relDir ? `${relDir}/${name}` : name)
    }
  }
  return [...new Set(found)].toSorted()
}

export function checkTsconfigs(
  rootDir = REPO_ROOT,
  files?: readonly string[],
): TsconfigCheckSummary {
  const candidates = files ? [...files].map(toPosix) : collectTsconfigs(rootDir)
  const violations: TsconfigViolation[] = []
  let checkedConfigs = 0
  for (const relPath of candidates) {
    if (!hasRepoFile(rootDir, relPath)) {
      continue
    }
    checkedConfigs += 1
    violations.push(
      ...checkTsconfigText(relPath, readTextCached(rootDir, relPath)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedConfigs,
    violations,
  }
}

export function runCheckTsconfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkTsconfigs(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Tsconfig check passed (${summary.checkedConfigs} config(s) verified).`,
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
    'Validate root and .config/ tsconfig files for JSONC syntax and strict TypeScript settings',
  help: 'Usage: node check-tsconfig.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckTsconfigCli, meta)
}
