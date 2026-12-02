#!/usr/bin/env node
/**
 * @file Enforce `go.mod` hygiene under code-is-law when present:
 *
 *   - Require a valid `go <major.minor>` directive.
 *   - Block `replace` directives pointing to personal absolute filesystem paths.
 *   - Block plaintext `http://` references in `go.mod`.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface GoModViolation {
  line: number
  rule:
    | 'go-mod-missing-version'
    | 'go-mod-local-abs-replace'
    | 'go-mod-plaintext-url'
  message: string
}

export interface GoModCheckSummary {
  ok: boolean
  present: boolean
  violations: GoModViolation[]
}

const GO_VERSION_RE = /^go\s+\d+\.\d+(?:\.\d+)?\b/u
const LOCAL_ABS_REPLACE_RE = /=>\s*(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)/u
const PLAINTEXT_GO_URL_RE = /\bhttp:\/\/(?!(?:localhost|127\.0\.0\.1))/iu

export function checkGoModText(text: string): GoModViolation[] {
  const violations: GoModViolation[] = []
  const lines = text.split('\n')
  let hasGoVersion = false

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('//')) {
      continue
    }
    if (GO_VERSION_RE.test(trimmed)) {
      hasGoVersion = true
    }
    if (LOCAL_ABS_REPLACE_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'go-mod-local-abs-replace',
        message:
          'go.mod replace points to a machine-local absolute user path; use a relative path or published module version.',
      })
    }
    if (PLAINTEXT_GO_URL_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'go-mod-plaintext-url',
        message: 'Plaintext http:// reference in go.mod is forbidden.',
      })
    }
  }

  if (!hasGoVersion) {
    violations.push({
      line: 1,
      rule: 'go-mod-missing-version',
      message: 'go.mod is missing a `go <major.minor>` directive.',
    })
  }
  return violations
}

export function checkGoMod(rootDir = REPO_ROOT): GoModCheckSummary {
  if (!hasRepoFile(rootDir, 'go.mod')) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkGoModText(readTextCached(rootDir, 'go.mod'))
  return {
    ok: violations.length === 0,
    present: true,
    violations,
  }
}

export function runCheckGoModCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkGoMod(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? 'go.mod check passed.'
        : 'go.mod check passed (no go.mod present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] go.mod:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate go.mod directive, relative replace paths, and absence of plaintext HTTP URLs',
  help: 'Usage: node check-go-mod.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckGoModCli, meta)
}
