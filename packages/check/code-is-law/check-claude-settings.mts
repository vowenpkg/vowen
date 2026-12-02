#!/usr/bin/env node
/**
 * @file Enforce Claude Code settings security across `.claude/settings.json`
 *   and `.claude/settings.local.json`: valid JSON object, no permissive
 *   `bypassPermissions` / `--dangerously-skip-permissions`, no wildcard
 *   `Bash(*)` / bare `Bash` allow rules, and no hardcoded secret `env` values.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface ClaudeSettingsViolation {
  file: string
  rule:
    | 'claude-invalid-json'
    | 'claude-bypass-permissions'
    | 'claude-wildcard-bash-allow'
    | 'claude-hardcoded-env-secret'
  message: string
}

export interface ClaudeSettingsSummary {
  ok: boolean
  checkedFiles: number
  violations: ClaudeSettingsViolation[]
}

const WILDCARD_BASH_RE = /^Bash(?:\(\s*\*+\s*\)|\(\s*:\*\s*\))?$/u
const SECRET_ENV_KEY_RE = /(?:TOKEN|SECRET|API_KEY|PASSWORD|AUTH)/iu
const ENV_REF_RE = /^\$\{[A-Za-z0-9_:-]+\}$|^\$[A-Za-z0-9_]+$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function checkClaudeSettingsText(
  relPath: string,
  rawText: string,
): ClaudeSettingsViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        file: relPath,
        rule: 'claude-invalid-json',
        message: `Invalid JSON in "${relPath}": ${String(error)}`,
      },
    ]
  }
  if (!isRecord(parsed)) {
    return [
      {
        file: relPath,
        rule: 'claude-invalid-json',
        message: `"${relPath}" root must be a JSON object.`,
      },
    ]
  }

  const violations: ClaudeSettingsViolation[] = []
  if (
    /\bbypassPermissions\b|--dangerously-skip-permissions\b/u.test(rawText)
  ) {
    violations.push({
      file: relPath,
      rule: 'claude-bypass-permissions',
      message: `"${relPath}" enables bypassPermissions or --dangerously-skip-permissions.`,
    })
  }

  const perms = isRecord(parsed['permissions']) ? parsed['permissions'] : {}
  const allowList = Array.isArray(perms['allow']) ? perms['allow'] : []
  for (const entry of allowList) {
    if (typeof entry === 'string' && WILDCARD_BASH_RE.test(entry.trim())) {
      violations.push({
        file: relPath,
        rule: 'claude-wildcard-bash-allow',
        message: `"${relPath}" allows unrestricted shell execution via "${entry}".`,
      })
    }
  }

  if (isRecord(parsed['env'])) {
    for (const [key, rawVal] of Object.entries(parsed['env'])) {
      const val = typeof rawVal === 'string' ? rawVal.trim() : ''
      if (SECRET_ENV_KEY_RE.test(key) && val && !ENV_REF_RE.test(val)) {
        violations.push({
          file: relPath,
          rule: 'claude-hardcoded-env-secret',
          message: `"${relPath}" hardcodes secret env "${key}"; use \`\${${key}}\` instead.`,
        })
      }
    }
  }
  return violations
}

export function checkClaudeSettings(
  rootDir = REPO_ROOT,
  relFiles: readonly string[] = [
    '.claude/settings.json',
    '.claude/settings.local.json',
  ],
): ClaudeSettingsSummary {
  const violations: ClaudeSettingsViolation[] = []
  let checkedFiles = 0
  for (const relPath of relFiles) {
    if (!hasRepoFile(rootDir, relPath)) {
      continue
    }
    checkedFiles += 1
    violations.push(
      ...checkClaudeSettingsText(relPath, readTextCached(rootDir, relPath)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckClaudeSettingsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkClaudeSettings(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Claude settings check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Validate .claude/settings*.json disallow bypassPermissions, wildcard Bash(*) allow rules, and hardcoded secret env values',
  help: 'Usage: node check-claude-settings.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckClaudeSettingsCli, meta)
}
