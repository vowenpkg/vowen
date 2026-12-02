#!/usr/bin/env node
/**
 * @file Enforce Deno configuration security & determinism (`deno.json` /
 *   `deno.jsonc`): valid JSONC, keep lockfile enabled (`lock !== false`),
 *   forbid `--allow-all` / `-A` / `--unsafely-ignore-certificate-errors` in
 *   tasks, and reject plaintext `http://` or unversioned `npm:`/`jsr:` imports.
 */

import { stripJsoncComments } from './check-tsconfig.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface DenoConfigViolation {
  file: string
  rule:
    | 'invalid-deno-config'
    | 'deno-lockfile-disabled'
    | 'deno-unsafe-task-flag'
    | 'deno-plaintext-http-import'
    | 'deno-unpinned-registry-import'
  message: string
}

export interface DenoConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: DenoConfigViolation[]
}

const CANDIDATES = ['deno.json', 'deno.jsonc']
const UNSAFE_TASK_RE =
  /(?:^|\s)(?:--allow-all|-A(?:\s|$)|--unsafely-ignore-certificate-errors\b)/u
const REGISTRY_SPEC_RE = /^(?:npm|jsr):((?:@[^/@]+\/)?[^/@]+)(?:@([^/]+))?/u

function asObj(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function checkDenoConfigText(
  relFile: string,
  rawText: string,
): DenoConfigViolation[] {
  const violations: DenoConfigViolation[] = []
  let parsed: unknown
  try {
    const cleaned = stripJsoncComments(rawText).replace(/,\s*([}\]])/gu, '$1')
    parsed = JSON.parse(cleaned)
  } catch (error) {
    return [
      {
        file: relFile,
        rule: 'invalid-deno-config',
        message: `Invalid JSON/JSONC in ${relFile}: ${String(error)}`,
      },
    ]
  }
  const doc = asObj(parsed)
  if (!doc) {
    return [
      {
        file: relFile,
        rule: 'invalid-deno-config',
        message: `${relFile} must be a JSON object.`,
      },
    ]
  }

  if (doc['lock'] === false) {
    violations.push({
      file: relFile,
      rule: 'deno-lockfile-disabled',
      message: `${relFile} disables the Deno lockfile ("lock": false).`,
    })
  }

  const tasks = asObj(doc['tasks'])
  if (tasks) {
    for (const [name, value] of Object.entries(tasks)) {
      const cmd =
        typeof value === 'string'
          ? value
          : typeof asObj(value)?.['command'] === 'string'
            ? (asObj(value)!['command'] as string)
            : ''
      if (UNSAFE_TASK_RE.test(cmd)) {
        violations.push({
          file: relFile,
          rule: 'deno-unsafe-task-flag',
          message: `Deno task "${name}" uses overly broad or TLS-bypassing flags.`,
        })
      }
    }
  }

  const imports = asObj(doc['imports'])
  if (imports) {
    for (const [key, value] of Object.entries(imports)) {
      if (typeof value !== 'string') {
        continue
      }
      if (/^http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu.test(value)) {
        violations.push({
          file: relFile,
          rule: 'deno-plaintext-http-import',
          message: `Deno import "${key}" uses plaintext http:// URL "${value}".`,
        })
      }
      const regMatch = REGISTRY_SPEC_RE.exec(value)
      if (regMatch && !regMatch[2]) {
        violations.push({
          file: relFile,
          rule: 'deno-unpinned-registry-import',
          message: `Deno import "${key}" ("${value}") must pin an explicit version.`,
        })
      }
    }
  }
  return violations
}

export function checkDenoConfig(rootDir = REPO_ROOT): DenoConfigSummary {
  const violations: DenoConfigViolation[] = []
  let checkedFiles = 0
  for (const rel of CANDIDATES) {
    if (!hasRepoFile(rootDir, rel)) {
      continue
    }
    checkedFiles += 1
    violations.push(...checkDenoConfigText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles, violations }
}

export function runCheckDenoConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkDenoConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Deno config check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce Deno config security (lockfile enabled, scoped task permissions, HTTPS and pinned registry imports)',
  help: 'Usage: node check-deno-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckDenoConfigCli, meta)
}
