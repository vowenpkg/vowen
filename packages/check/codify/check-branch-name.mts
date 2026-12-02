#!/usr/bin/env node
/**
 * @file Enforce branch-naming hygiene under code-is-law: lowercase kebab/slash
 *   names, zero AI tool marks in branch names, and optional PR-source guard
 *   blocking PRs opened from `main`/`master`.
 */

import { spawnSync } from 'node:child_process'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readFlagValue } from './shared.mts'

export interface BranchNameViolation {
  branch: string
  rule:
    | 'empty-branch-name'
    | 'branch-ai-tool-mark'
    | 'invalid-branch-format'
    | 'pr-from-default-branch'
  message: string
}

export interface BranchNameSummary {
  ok: boolean
  branch: string
  violations: BranchNameViolation[]
}

const AI_BRANCH_MARK_RE =
  /(?:^|[/_.-])(?:claude|chatgpt|copilot|gemini|codex|cursor|windsurf|devin)(?:$|[/_.-])/iu
const VALID_BRANCH_RE = /^[a-z0-9][a-z0-9/_.-]*$/u
const DEFAULT_BRANCHES = new Set(['main', 'master'])

export function checkBranchName(
  branch: string,
  options: { forPr?: boolean } = {},
): BranchNameSummary {
  const trimmed = branch.trim()
  const violations: BranchNameViolation[] = []

  if (!trimmed) {
    violations.push({
      branch: trimmed,
      rule: 'empty-branch-name',
      message: 'Branch name is empty.',
    })
    return { ok: false, branch: trimmed, violations }
  }

  if (options.forPr && DEFAULT_BRANCHES.has(trimmed)) {
    violations.push({
      branch: trimmed,
      rule: 'pr-from-default-branch',
      message: `Cannot open a PR directly from default branch "${trimmed}"; create a feature branch.`,
    })
  }

  if (AI_BRANCH_MARK_RE.test(trimmed)) {
    violations.push({
      branch: trimmed,
      rule: 'branch-ai-tool-mark',
      message: `Branch "${trimmed}" carries an AI tool mark; use a domain/feature branch name instead.`,
    })
  }

  if (
    !VALID_BRANCH_RE.test(trimmed) ||
    trimmed.includes('//') ||
    trimmed.includes('..') ||
    trimmed.endsWith('/') ||
    trimmed.endsWith('.lock')
  ) {
    violations.push({
      branch: trimmed,
      rule: 'invalid-branch-format',
      message: `Branch "${trimmed}" must use lowercase kebab/slash naming with no spaces, "..", "//", or trailing ".lock".`,
    })
  }

  return { ok: violations.length === 0, branch: trimmed, violations }
}

function detectCurrentBranch(rootDir: string): string {
  const res = spawnSync('git', ['branch', '--show-current'], {
    cwd: rootDir,
    encoding: 'utf8',
  })
  return res.status === 0 && typeof res.stdout === 'string'
    ? res.stdout.trim()
    : ''
}

export function runCheckBranchNameCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const branch = readFlagValue(args, '--branch') ?? detectCurrentBranch(rootDir)
  const summary = checkBranchName(branch, { forPr: args.includes('--for-pr') })

  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(`Branch name check passed ("${summary.branch}").`)
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.branch}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate git branch naming: lowercase kebab/slash, no AI tool marks, and no PRs from default branch',
  help: 'Usage: node check-branch-name.mts [--branch <name>] [--for-pr] [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckBranchNameCli, meta)
}
