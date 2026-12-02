#!/usr/bin/env node
/**
 * @file Enforce `.codex/config.toml` and `.codex/hooks.json` security when
 *   present:
 *
 *   - `[analytics]` and `[feedback]` must not enable telemetry (`enabled =
 *     true`).
 *   - No plaintext `http://` remote URLs or hardcoded secret env values.
 *   - Telemetry lockdown env vars (`DO_NOT_TRACK`, `DISABLE_TELEMETRY`) must not
 *     be flipped to `"0"`/`"false"`.
 *   - `.codex/hooks.json` must be valid JSON with positive `timeout` values and
 *     no `curl|sh` or TLS-disabling commands.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface CodexConfigViolation {
  file: string
  line: number
  rule:
    | 'codex-telemetry-enabled'
    | 'codex-plaintext-url'
    | 'codex-hardcoded-secret'
    | 'codex-invalid-hooks-json'
    | 'codex-unsafe-hook-command'
  message: string
}

export interface CodexConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: CodexConfigViolation[]
}

const PLAINTEXT_URL_RE = /http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu
const SECRET_ENV_ASSIGN_RE =
  /^([A-Z0-9_]*(?:TOKEN|SECRET|API_KEY|PASSWORD)[A-Z0-9_]*)\s*=\s*['"]([^'"]+)['"]/iu
const ENV_REF_RE = /^\$\{[A-Za-z0-9_:-]+\}$|^\$[A-Za-z0-9_]+$/u
const UNSAFE_CMD_RE =
  /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b|\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0\b/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function checkCodexTomlText(
  text: string,
  relPath = '.codex/config.toml',
): CodexConfigViolation[] {
  const violations: CodexConfigViolation[] = []
  const lines = text.split('\n')
  let section = ''

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (trimmed.startsWith('[')) {
      section = trimmed.slice(1, -1).trim().toLowerCase()
      continue
    }
    if (
      (section === 'analytics' || section === 'feedback') &&
      /^enabled\s*=\s*true\b/iu.test(trimmed)
    ) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'codex-telemetry-enabled',
        message: `[${section}] must keep \`enabled = false\` in ${relPath}.`,
      })
    }
    if (
      /^(?:DO_NOT_TRACK|DISABLE_TELEMETRY)\s*=\s*['"]?(?:0|false)['"]?/iu.test(
        trimmed,
      )
    ) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'codex-telemetry-enabled',
        message: `Telemetry opt-out variable must not be disabled in ${relPath}.`,
      })
    }
    if (PLAINTEXT_URL_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'codex-plaintext-url',
        message: `Plaintext http:// URL is forbidden in ${relPath}; use https://.`,
      })
    }
    const secretMatch = SECRET_ENV_ASSIGN_RE.exec(trimmed)
    if (secretMatch?.[2] && !ENV_REF_RE.test(secretMatch[2].trim())) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'codex-hardcoded-secret',
        message: `Hardcoded secret "${secretMatch[1]}" in ${relPath}; use an environment reference instead.`,
      })
    }
  }
  return violations
}

export function checkCodexHooksText(
  rawText: string,
  relPath = '.codex/hooks.json',
): CodexConfigViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        file: relPath,
        line: 1,
        rule: 'codex-invalid-hooks-json',
        message: `Invalid JSON in "${relPath}": ${String(error)}`,
      },
    ]
  }
  if (!isRecord(parsed) || !isRecord(parsed['hooks'])) {
    return [
      {
        file: relPath,
        line: 1,
        rule: 'codex-invalid-hooks-json',
        message: `"${relPath}" must be a JSON object with a "hooks" map.`,
      },
    ]
  }
  const violations: CodexConfigViolation[] = []
  for (const entries of Object.values(parsed['hooks'])) {
    if (!Array.isArray(entries)) {
      continue
    }
    for (const group of entries) {
      if (!isRecord(group) || !Array.isArray(group['hooks'])) {
        continue
      }
      for (const hook of group['hooks']) {
        if (!isRecord(hook)) {
          continue
        }
        const cmd = typeof hook['command'] === 'string' ? hook['command'] : ''
        if (UNSAFE_CMD_RE.test(cmd)) {
          violations.push({
            file: relPath,
            line: 1,
            rule: 'codex-unsafe-hook-command',
            message: `Codex hook command invokes curl|sh or disables TLS verification.`,
          })
        }
        const timeout = hook['timeout']
        if (
          timeout !== undefined &&
          (typeof timeout !== 'number' || timeout <= 0)
        ) {
          violations.push({
            file: relPath,
            line: 1,
            rule: 'codex-invalid-hooks-json',
            message: 'Codex hook timeout must be a positive number.',
          })
        }
      }
    }
  }
  return violations
}

export function checkCodexConfig(rootDir = REPO_ROOT): CodexConfigSummary {
  const violations: CodexConfigViolation[] = []
  let checkedFiles = 0
  if (hasRepoFile(rootDir, '.codex/config.toml')) {
    checkedFiles += 1
    violations.push(
      ...checkCodexTomlText(readTextCached(rootDir, '.codex/config.toml')),
    )
  }
  if (hasRepoFile(rootDir, '.codex/hooks.json')) {
    checkedFiles += 1
    violations.push(
      ...checkCodexHooksText(readTextCached(rootDir, '.codex/hooks.json')),
    )
  }

  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckCodexConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkCodexConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Codex config check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Validate .codex/config.toml telemetry lockdown/HTTPS and .codex/hooks.json safety',
  help: 'Usage: node check-codex-config.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckCodexConfigCli, meta)
}
