#!/usr/bin/env node
/**
 * @file Enforce `.gitignore` safety when present:
 *
 *   - Block un-ignoring secret/key files (`!.env`, `!*.pem`, `!*.key`, etc.).
 *   - Block Git merge conflict markers.
 *   - When not using deny-by-default (`*`), require `node_modules` and `.env`
 *     ignore patterns.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface GitignoreViolation {
  line: number
  rule:
    | 'gitignore-unignores-secret'
    | 'gitignore-conflict-marker'
    | 'gitignore-missing-required-ignore'
    | 'gitignore-not-deny-by-default'
    | 'gitignore-broad-extension-glob'
  message: string
}

export interface GitignoreSummary {
  ok: boolean
  present: boolean
  violations: GitignoreViolation[]
}

const SECRET_UNIGNORE_RE =
  /^!\/?(?:\.env(?:\.(?!example\b|sample\b|template\b)[^\s]*)?|\*\.pem|\*\.key|\*\.p12|\*\.pfx|id_rsa|id_ed25519)$/iu
const CONFLICT_RE = /^(?:<<<<<<< |>>>>>>> )/u
const BROAD_EXTENSION_GLOB_RE = /^!\*\.[A-Za-z0-9_-]+$/u

export function checkGitignoreText(text: string): GitignoreViolation[] {
  const violations: GitignoreViolation[] = []
  const lines = text.split('\n')
  let denyByDefault = false
  let ignoresNodeModules = false
  let ignoresDotEnv = false

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (CONFLICT_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'gitignore-conflict-marker',
        message: 'Unresolved Git merge conflict marker in .gitignore.',
      })
      continue
    }
    if (trimmed === '*') {
      denyByDefault = true
    }
    if (/^\/?node_modules\/?$/u.test(trimmed)) {
      ignoresNodeModules = true
    }
    if (/^\/?\.env(?:\*|\.\*)?$/u.test(trimmed)) {
      ignoresDotEnv = true
    }
    if (SECRET_UNIGNORE_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'gitignore-unignores-secret',
        message: `Negation rule "${trimmed}" un-ignores secret/key files in .gitignore.`,
      })
    }
    if (BROAD_EXTENSION_GLOB_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'gitignore-broad-extension-glob',
        message: `Broad extension glob "${trimmed}" weakens deny-by-default; allow explicit tracked paths instead.`,
      })
    }
  }

  if (!denyByDefault) {
    violations.push({
      line: 1,
      rule: 'gitignore-not-deny-by-default',
      message:
        '.gitignore must open with `*` (deny-by-default) per https://pliutau.com/git-ignore-everything-by-default/.',
    })
    if (!ignoresNodeModules) {
      violations.push({
        line: 1,
        rule: 'gitignore-missing-required-ignore',
        message: '.gitignore is missing a `node_modules` ignore rule.',
      })
    }
    if (!ignoresDotEnv) {
      violations.push({
        line: 1,
        rule: 'gitignore-missing-required-ignore',
        message: '.gitignore is missing a `.env` ignore rule.',
      })
    }
  }
  return violations
}

export function checkGitignore(rootDir = REPO_ROOT): GitignoreSummary {
  if (!hasRepoFile(rootDir, '.gitignore')) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkGitignoreText(readTextCached(rootDir, '.gitignore'))
  return {
    ok: violations.length === 0,
    present: true,
    violations,
  }
}

export function runCheckGitignoreCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkGitignore(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? '.gitignore check passed.'
        : '.gitignore check passed (no .gitignore present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] .gitignore:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate .gitignore never un-ignores secrets and covers node_modules/.env when not deny-by-default',
  help: 'Usage: node check-gitignore.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckGitignoreCli, meta)
}
