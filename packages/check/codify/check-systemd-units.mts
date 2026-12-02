#!/usr/bin/env node
/**
 * @file Enforce systemd unit (`.service` / `.timer`) hardening: forbid
 *   `User=root`, disabled sandboxing (`PrivateTmp=false`,
 *   `NoNewPrivileges=false`, `ProtectSystem=false`), `curl|wget` piped to a
 *   shell in `ExecStart*`, relative `ExecStart` commands, and plaintext secrets
 *   in `Environment=` directives.
 */

import { discoverTargetFiles } from './rule-engine.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readTextCached } from './shared.mts'

export interface SystemdViolation {
  file: string
  line: number
  rule:
    | 'systemd-root-user'
    | 'systemd-hardening-disabled'
    | 'systemd-curl-pipe-shell'
    | 'systemd-relative-exec'
    | 'systemd-plaintext-secret-env'
  message: string
}

export interface SystemdUnitsSummary {
  ok: boolean
  checkedFiles: number
  violations: SystemdViolation[]
}

const HARDENING_OFF_RE =
  /^(?:PrivateTmp|NoNewPrivileges|ProtectSystem|ProtectHome)\s*=\s*(?:false|no|0)\s*$/iu
const EXEC_KEY_RE =
  /^Exec(?:Start|StartPre|StartPost|Reload|Stop)\s*=\s*(.+)$/iu
const CURL_PIPE_RE = /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u
const SECRET_ENV_RE =
  /^Environment\s*=\s*['"]?[A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|API_KEY)\s*=\s*(?!\$)[^\s'"]+/iu

export function checkSystemdUnitText(
  relFile: string,
  text: string,
): SystemdViolation[] {
  const violations: SystemdViolation[] = []
  const lines = text.split('\n')

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) {
      continue
    }
    const lineNo = index + 1
    if (/^User\s*=\s*(?:root|0)\s*$/iu.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'systemd-root-user',
        message:
          'Avoid running systemd services as root; assign a dedicated unprivileged User=.',
      })
    }
    if (HARDENING_OFF_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'systemd-hardening-disabled',
        message: `Do not disable systemd sandboxing directive "${trimmed}".`,
      })
    }
    if (SECRET_ENV_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'systemd-plaintext-secret-env',
        message:
          'Avoid plaintext secrets in Environment=; use LoadCredential= or EnvironmentFile=.',
      })
    }
    const execMatch = EXEC_KEY_RE.exec(trimmed)
    if (execMatch) {
      const cmd = execMatch[1]!.trim().replace(/^[@\-:+!]+/u, '')
      if (CURL_PIPE_RE.test(cmd)) {
        violations.push({
          file: relFile,
          line: lineNo,
          rule: 'systemd-curl-pipe-shell',
          message:
            'Avoid piping remote curl/wget output into a shell in systemd Exec*.',
        })
      }
      if (!cmd.startsWith('/')) {
        violations.push({
          file: relFile,
          line: lineNo,
          rule: 'systemd-relative-exec',
          message: 'Systemd Exec* commands must use an absolute binary path.',
        })
      }
    }
  }
  return violations
}

export function checkSystemdUnits(rootDir = REPO_ROOT): SystemdUnitsSummary {
  const files = discoverTargetFiles(rootDir, {
    kind: 'exts',
    exts: ['.service', '.timer'],
  })
  const violations: SystemdViolation[] = []
  for (const rel of files) {
    violations.push(...checkSystemdUnitText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function runCheckSystemdUnitsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkSystemdUnits(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Systemd units check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce systemd unit hardening (non-root user, sandboxing, absolute ExecStart, no curl-pipe-sh or plaintext secrets)',
  help: 'Usage: node check-systemd-units.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckSystemdUnitsCli, meta)
}
