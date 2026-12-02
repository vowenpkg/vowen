#!/usr/bin/env node
/**
 * @file Enforce `.gitattributes` LF normalization conventions when present:
 *
 *   - Require an `eol=lf` rule.
 *   - Block `eol=crlf` on wildcard or code-file patterns.
 *   - Block unresolved Git conflict markers.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface GitattributesViolation {
  line: number
  rule:
    | 'gitattributes-missing-lf-rule'
    | 'gitattributes-crlf-code-rule'
    | 'gitattributes-conflict-marker'
  message: string
}

export interface GitattributesSummary {
  ok: boolean
  present: boolean
  violations: GitattributesViolation[]
}

const CRLF_RULE_RE = /\beol=crlf\b/iu
const WINDOWS_ONLY_PATTERN_RE = /^\*\.(?:bat|cmd|ps1)\s/iu
const CONFLICT_RE = /^(?:<<<<<<< |>>>>>>> )/u

export function checkGitattributesText(text: string): GitattributesViolation[] {
  const violations: GitattributesViolation[] = []
  const lines = text.split('\n')
  let hasLfRule = false

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (CONFLICT_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'gitattributes-conflict-marker',
        message: 'Unresolved Git merge conflict marker in .gitattributes.',
      })
      continue
    }
    if (/\beol=lf\b/iu.test(trimmed)) {
      hasLfRule = true
    }
    if (CRLF_RULE_RE.test(trimmed) && !WINDOWS_ONLY_PATTERN_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'gitattributes-crlf-code-rule',
        message:
          'Avoid `eol=crlf` for non-Windows-script patterns in .gitattributes; use `eol=lf`.',
      })
    }
  }

  if (!hasLfRule) {
    violations.push({
      line: 1,
      rule: 'gitattributes-missing-lf-rule',
      message:
        '.gitattributes must include an `eol=lf` normalization rule (e.g., `* text=auto eol=lf`).',
    })
  }
  return violations
}

export function checkGitattributes(rootDir = REPO_ROOT): GitattributesSummary {
  if (!hasRepoFile(rootDir, '.gitattributes')) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkGitattributesText(
    readTextCached(rootDir, '.gitattributes'),
  )
  return {
    ok: violations.length === 0,
    present: true,
    violations,
  }
}

export function runCheckGitattributesCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkGitattributes(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? '.gitattributes check passed.'
        : '.gitattributes check passed (no .gitattributes present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] .gitattributes:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate .gitattributes enforces eol=lf normalization without CRLF code rules or conflict markers',
  help: 'Usage: node check-gitattributes.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckGitattributesCli, meta)
}
