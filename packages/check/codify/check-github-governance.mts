#!/usr/bin/env node
/**
 * @file Enforce GitHub governance file hygiene when present:
 *
 *   - `CODEOWNERS` / `.github/CODEOWNERS`: every non-comment rule must declare at
 *     least one `@owner` handle or email address and have no conflict markers.
 *   - `.github/dependabot.{yml,yaml}`: must specify `version: 2`, an `updates:`
 *     block, and a `schedule:` or `cooldown:` directive.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface GithubGovernanceViolation {
  file: string
  line: number
  rule:
    | 'codeowners-missing-owner'
    | 'codeowners-conflict-marker'
    | 'dependabot-invalid-version'
    | 'dependabot-missing-updates'
    | 'dependabot-missing-schedule'
  message: string
}

export interface GithubGovernanceSummary {
  ok: boolean
  checkedFiles: number
  violations: GithubGovernanceViolation[]
}

const OWNER_TOKEN_RE =
  /^(?:@[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)?|[^@\s]+@[^@\s]+\.[^@\s]+)$/u
const CONFLICT_RE = /^(?:<<<<<<< |>>>>>>> )/u

export function checkCodeownersText(
  relPath: string,
  text: string,
): GithubGovernanceViolation[] {
  const violations: GithubGovernanceViolation[] = []
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (CONFLICT_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'codeowners-conflict-marker',
        message: `Unresolved Git merge conflict marker in ${relPath}.`,
      })
      continue
    }
    const tokens = trimmed.split(/\s+/u)
    const owners = tokens.slice(1)
    if (owners.length === 0 || !owners.every(tok => OWNER_TOKEN_RE.test(tok))) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'codeowners-missing-owner',
        message: `CODEOWNERS rule "${tokens[0]}" must declare valid @owner or email handle(s).`,
      })
    }
  }
  return violations
}

export function checkDependabotText(
  relPath: string,
  text: string,
): GithubGovernanceViolation[] {
  const violations: GithubGovernanceViolation[] = []
  if (!/^version\s*:\s*2\b/mu.test(text)) {
    violations.push({
      file: relPath,
      line: 1,
      rule: 'dependabot-invalid-version',
      message: `${relPath} must declare \`version: 2\`.`,
    })
  }
  if (!/^updates\s*:/mu.test(text)) {
    violations.push({
      file: relPath,
      line: 1,
      rule: 'dependabot-missing-updates',
      message: `${relPath} is missing an \`updates:\` block.`,
    })
  }
  if (!/^\s*(?:schedule|cooldown)\s*:/mu.test(text)) {
    violations.push({
      file: relPath,
      line: 1,
      rule: 'dependabot-missing-schedule',
      message: `${relPath} must configure a \`schedule:\` or \`cooldown:\` policy.`,
    })
  }
  return violations
}

export function checkGithubGovernance(
  rootDir = REPO_ROOT,
): GithubGovernanceSummary {
  const violations: GithubGovernanceViolation[] = []
  let checkedFiles = 0

  for (const rel of ['.github/CODEOWNERS', 'CODEOWNERS']) {
    if (hasRepoFile(rootDir, rel)) {
      checkedFiles += 1
      violations.push(...checkCodeownersText(rel, readTextCached(rootDir, rel)))
    }
  }
  for (const rel of ['.github/dependabot.yml', '.github/dependabot.yaml']) {
    if (hasRepoFile(rootDir, rel)) {
      checkedFiles += 1
      violations.push(...checkDependabotText(rel, readTextCached(rootDir, rel)))
    }
  }

  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckGithubGovernanceCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkGithubGovernance(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `GitHub governance check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Validate CODEOWNERS owner rules and dependabot.yml version/updates/schedule policies',
  help: 'Usage: node check-github-governance.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckGithubGovernanceCli, meta)
}
