#!/usr/bin/env node
/**
 * @file Enforce `.pre-commit-config.yaml` supply-chain hygiene when present:
 *   block floating `rev: main`/`master`/`HEAD`, plaintext `http://` repo URLs,
 *   and `curl|sh` remote script pipes.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface PrecommitConfigViolation {
  line: number
  rule:
    | 'precommit-floating-rev'
    | 'precommit-plaintext-repo'
    | 'precommit-curl-pipe-shell'
  message: string
}

export interface PrecommitConfigSummary {
  ok: boolean
  present: boolean
  violations: PrecommitConfigViolation[]
}

const FLOATING_REV_RE =
  /^rev\s*:\s*['"]?(?:main|master|HEAD)['"]?\s*(?:#.*)?$/iu
const PLAINTEXT_REPO_RE =
  /^(?:-\s*)?repo\s*:\s*['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1))/iu
const CURL_PIPE_RE = /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u

export function checkPrecommitConfigText(
  text: string,
): PrecommitConfigViolation[] {
  const violations: PrecommitConfigViolation[] = []
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (FLOATING_REV_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'precommit-floating-rev',
        message:
          'Pre-commit hook uses floating rev (main/master/HEAD); pin an immutable tag or commit SHA.',
      })
    }
    if (PLAINTEXT_REPO_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'precommit-plaintext-repo',
        message: 'Pre-commit repo uses plaintext http:// URL; use https://.',
      })
    }
    if (CURL_PIPE_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'precommit-curl-pipe-shell',
        message:
          'Piping curl/wget directly into a shell in .pre-commit-config.yaml is forbidden.',
      })
    }
  }
  return violations
}

export function checkPrecommitConfig(
  rootDir = REPO_ROOT,
): PrecommitConfigSummary {
  if (!hasRepoFile(rootDir, '.pre-commit-config.yaml')) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkPrecommitConfigText(
    readTextCached(rootDir, '.pre-commit-config.yaml'),
  )
  return {
    ok: violations.length === 0,
    present: true,
    violations,
  }
}

export function runCheckPrecommitConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkPrecommitConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? '.pre-commit-config.yaml check passed.'
        : '.pre-commit-config.yaml check passed (no .pre-commit-config.yaml present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(
        `FAIL [${v.rule}] .pre-commit-config.yaml:${v.line}: ${v.message}`,
      )
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate .pre-commit-config.yaml pins immutable revs, uses HTTPS repos, and avoids curl|sh',
  help: 'Usage: node check-precommit-config.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckPrecommitConfigCli, meta)
}
