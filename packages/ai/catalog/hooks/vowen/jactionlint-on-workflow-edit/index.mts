#!/usr/bin/env node
// Claude Code PostToolUse hook — jactionlint-on-workflow-edit.
//
// After an Edit/Write touches `.github/workflows/*.y*ml`, invoke local
// `jactionlint` AND `zizmor`, if installed, against the file. Surface
// findings as stderr so the agent sees them before the next turn.
//
// Two scanners, independent:
//   - jactionlint catches workflow syntax and security-policy issues that
//     parser would silently reject as "0 jobs"
//   - zizmor catches security-sensitive patterns: pull_request_target
//     misuse, untrusted-input-in-script, secret leaks, privilege
//     escalation, and supply-chain risks outside jactionlint's checks
//
// PostToolUse (not PreToolUse) so the edit lands first and the scanners
// read on-disk state. No block — reporting only, a nudge. The block
// surface is covered by sibling hooks (`workflow-sha-pins-are-stamped-at-edit`,
// `workflow-multiline-body-guard`, `pull-request-target-guard`).
//
// No-op when either scanner is not installed. CI installs jactionlint through
// the pinned setup script; developers can run the same command locally.

import { existsSync } from 'node:fs'
import { normalizePath } from '../shared/normalize-path.mts'
import { spawnSync } from '../shared/child-process.mts'

import { defineHook, editGuard, notify, runHook } from '../shared/guard.mts'
import { spawnTimeoutMs } from '../shared/spawn-timeout.mts'
import { managedJactionlintBinary } from '../../../../../../.vowen/scripts/setup/security/lib/jactionlint.mts'
import { managedZizmorPath } from '../../../../../../.vowen/scripts/setup/security/lib/managed-scanners.mts'

export function jactionlintAvailable(): boolean {
  return existsSync(managedJactionlintBinary())
}

export function resolveZizmorBinary(): string | undefined {
  const managed = managedZizmorPath()
  return existsSync(managed) ? managed : undefined
}

export function zizmorAvailable(): boolean {
  return Boolean(resolveZizmorBinary())
}

export function isWorkflowYaml(filePath: string): boolean {
  return /[\\/]\.github[\\/]workflows[\\/][^\\/]+\.ya?ml$/.test(
    normalizePath(filePath),
  )
}

// PostToolUse — reporting only, never blocks, a nudge. Runs both scanners
// (independent; both can flag the same file) and returns their combined output.
export const check = editGuard(filePath => {
  if (!isWorkflowYaml(filePath)) {
    return undefined
  }
  const reports: string[] = []

  // jactionlint — workflow syntax and security-policy issues.
  if (jactionlintAvailable()) {
    const r = spawnSync(managedJactionlintBinary(), [filePath], {
      timeout: spawnTimeoutMs(10_000),
    })
    if (r.status !== 0) {
      reports.push(
        [
          `[jactionlint-on-workflow-edit] jactionlint reported findings in ${filePath}:`,
          ...String(r.stdout ?? '')
            .trim()
            .split(/\r?\n/)
            .map((l: string) => `    ${l}`),
          ...(r.stderr
            ? String(r.stderr)
                .trim()
                .split(/\r?\n/)
                .map((l: string) => `    ${l}`)
            : []),
        ].join('\n'),
      )
    }
  }

  // zizmor — a second security-focused workflow auditor. Catches privilege
  // escalation, secret injection, untrusted-input-in-script patterns,
  // and pull_request_target misuse. Both scanners can flag the
  // same file. Both are run separately.
  const zizmorBin = resolveZizmorBinary()
  if (zizmorBin) {
    const r = spawnSync(
      zizmorBin,
      ['--offline', '--no-progress', '--format', 'plain', filePath],
      {
        timeout: spawnTimeoutMs(15_000),
      },
    )
    // zizmor exits non-zero when findings exist. Surface the output
    // regardless so even informational findings are visible.
    if (r.status !== 0) {
      reports.push(
        [
          `[jactionlint-on-workflow-edit] zizmor reported findings in ${filePath}:`,
          ...String(r.stdout ?? '')
            .trim()
            .split(/\r?\n/)
            .map((l: string) => `    ${l}`),
          ...(r.stderr
            ? String(r.stderr)
                .trim()
                .split(/\r?\n/)
                .map((l: string) => `    ${l}`)
            : []),
        ].join('\n'),
      )
    }
  }

  return reports.length ? notify(reports.join('\n')) : undefined
})

export const hook = defineHook({
  check,
  event: 'PostToolUse',
  matcher: ['Edit', 'Write'],
  type: 'nudge',
})

void runHook(hook, import.meta.url)
