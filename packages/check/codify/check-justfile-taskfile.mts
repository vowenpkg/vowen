#!/usr/bin/env node
/**
 * @file Enforce Just (`justfile` / `Justfile`) and go-task (`Taskfile.yml` /
 *   `Taskfile.yaml`) task-runner security hygiene: forbid `curl|wget` piped to
 *   a shell, TLS verification bypasses, `StrictHostKeyChecking=no`, plaintext
 *   `http://` downloads, and destructive `rm -rf /` / `~` / `$HOME` recipes.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { LineCheckSummary, LineRuleViolation } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type JustfileTaskfileRule =
  | 'taskrunner-curl-pipe-shell'
  | 'taskrunner-tls-disabled'
  | 'taskrunner-ssh-mitm'
  | 'taskrunner-plaintext-http-download'
  | 'taskrunner-destructive-rm'

export type JustfileTaskfileViolation = LineRuleViolation<JustfileTaskfileRule>
export type JustfileTaskfileSummary = LineCheckSummary<JustfileTaskfileRule>

const checker = defineLineChecker<JustfileTaskfileRule>({
  id: 'justfile-taskfile',
  label: 'Justfile/Taskfile',
  target: {
    kind: 'root-match',
    pattern: /^(?:justfile|taskfile\.ya?ml)$/iu,
  },
  rules: [
    {
      rule: 'taskrunner-curl-pipe-shell',
      re: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u,
      message:
        'Avoid piping remote curl/wget output into a shell in task runner recipes.',
    },
    {
      rule: 'taskrunner-tls-disabled',
      re: /\b(?:NODE_TLS_REJECT_UNAUTHORIZED\s*[:=]\s*['"]?0\b|curl\b[^\n]*(?:\s-k(?:\s|$)|\s--insecure\b))/iu,
      message: 'Do not disable TLS verification in task runner recipes.',
    },
    {
      rule: 'taskrunner-ssh-mitm',
      re: /\bStrictHostKeyChecking\s*=\s*no\b/iu,
      message:
        'Do not disable SSH host key verification in task runner recipes.',
    },
    {
      rule: 'taskrunner-plaintext-http-download',
      re: /\b(?:curl|wget)\b[^\n]*http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
      message: 'Use https:// for remote downloads in task runner recipes.',
    },
    {
      rule: 'taskrunner-destructive-rm',
      re: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+(?:\/(?:\s|$)|~(?:\/|\s|$)|\$HOME(?:\s|$))/u,
      message:
        'Forbid destructive root/home recursive rm -rf commands in task runner recipes.',
    },
  ],
})

export const checkJustfileTaskfileText = checker.checkText
export const checkJustfileTaskfile = checker.check
export const runCheckJustfileTaskfileCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce Justfile/Taskfile security hygiene (no curl-pipe-sh, TLS bypass, SSH MITM, plaintext HTTP, or destructive rm)',
  help: 'Usage: node check-justfile-taskfile.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckJustfileTaskfileCli, meta)
}
