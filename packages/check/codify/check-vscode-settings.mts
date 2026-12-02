#!/usr/bin/env node
/**
 * @file Enforce `.vscode/` workspace config security (`settings.json` /
 *   `tasks.json`): valid JSONC, forbid `"security.workspace.trust.enabled":
 *   false`, `"http.proxyStrictSSL": false`, `"telemetry.telemetryLevel":
 *   "all"`, and `curl|wget` piped into a shell in `tasks.json`.
 */

import { stripJsoncComments } from './check-tsconfig.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface VscodeSettingsViolation {
  file: string
  rule:
    | 'invalid-vscode-json'
    | 'vscode-workspace-trust-disabled'
    | 'vscode-proxy-strict-ssl-disabled'
    | 'vscode-telemetry-enabled'
    | 'vscode-unsafe-task-command'
  message: string
}

export interface VscodeSettingsSummary {
  ok: boolean
  checkedFiles: number
  violations: VscodeSettingsViolation[]
}

const UNSAFE_TASK_RE =
  /(?:\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b|\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*0\b)/u

export function checkVscodeJsonText(
  relFile: string,
  rawText: string,
): VscodeSettingsViolation[] {
  let parsed: unknown
  try {
    const cleaned = stripJsoncComments(rawText).replace(/,\s*([}\]])/gu, '$1')
    parsed = JSON.parse(cleaned)
  } catch (error) {
    return [
      {
        file: relFile,
        rule: 'invalid-vscode-json',
        message: `Invalid JSONC in ${relFile}: ${String(error)}`,
      },
    ]
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return [
      {
        file: relFile,
        rule: 'invalid-vscode-json',
        message: `${relFile} must be a JSON object.`,
      },
    ]
  }
  const doc = parsed as Record<string, unknown>
  const violations: VscodeSettingsViolation[] = []

  if (doc['security.workspace.trust.enabled'] === false) {
    violations.push({
      file: relFile,
      rule: 'vscode-workspace-trust-disabled',
      message:
        'Do not disable security.workspace.trust.enabled in .vscode/settings.json.',
    })
  }
  if (doc['http.proxyStrictSSL'] === false) {
    violations.push({
      file: relFile,
      rule: 'vscode-proxy-strict-ssl-disabled',
      message: 'Do not disable http.proxyStrictSSL in .vscode/settings.json.',
    })
  }
  if (doc['telemetry.telemetryLevel'] === 'all') {
    violations.push({
      file: relFile,
      rule: 'vscode-telemetry-enabled',
      message:
        'Avoid enabling full telemetry ("telemetry.telemetryLevel": "all") in workspace settings.',
    })
  }
  if (Array.isArray(doc['tasks'])) {
    for (const task of doc['tasks']) {
      if (task && typeof task === 'object') {
        const cmd = (task as Record<string, unknown>)['command']
        if (typeof cmd === 'string' && UNSAFE_TASK_RE.test(cmd)) {
          violations.push({
            file: relFile,
            rule: 'vscode-unsafe-task-command',
            message:
              'Avoid curl|sh or TLS-bypassing commands in .vscode/tasks.json.',
          })
        }
      }
    }
  }
  return violations
}

export function checkVscodeSettings(
  rootDir = REPO_ROOT,
): VscodeSettingsSummary {
  const violations: VscodeSettingsViolation[] = []
  let checkedFiles = 0
  for (const rel of ['.vscode/settings.json', '.vscode/tasks.json']) {
    if (!hasRepoFile(rootDir, rel)) {
      continue
    }
    checkedFiles += 1
    violations.push(...checkVscodeJsonText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles, violations }
}

export function runCheckVscodeSettingsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkVscodeSettings(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `VS Code workspace config check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce .vscode workspace security (workspace trust, proxyStrictSSL, telemetry, safe tasks)',
  help: 'Usage: node check-vscode-settings.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckVscodeSettingsCli, meta)
}
