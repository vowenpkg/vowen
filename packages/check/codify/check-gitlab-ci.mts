#!/usr/bin/env node
/**
 * @file Enforce GitLab CI pipeline security across `.gitlab-ci.yml` /
 *   `.gitlab-ci.yaml`: forbid `:latest` container images, disabled TLS checks
 *   (`GIT_SSL_NO_VERIFY`, `NODE_TLS_REJECT_UNAUTHORIZED=0`, `curl -k`),
 *   `curl|wget` piped to a shell, `StrictHostKeyChecking=no`, and non-localhost
 *   plaintext `http://` downloads.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { LineCheckSummary, LineRuleViolation } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type GitlabCiRule =
  | 'gitlab-ci-latest-image'
  | 'gitlab-ci-tls-disabled'
  | 'gitlab-ci-curl-pipe-shell'
  | 'gitlab-ci-ssh-mitm'
  | 'gitlab-ci-plaintext-http-download'

export type GitlabCiViolation = LineRuleViolation<GitlabCiRule>
export type GitlabCiSummary = LineCheckSummary<GitlabCiRule>

const checker = defineLineChecker<GitlabCiRule>({
  id: 'gitlab-ci',
  label: 'GitLab CI',
  matchRawLine: true,
  target: { kind: 'exact', paths: ['.gitlab-ci.yml', '.gitlab-ci.yaml'] },
  rules: [
    {
      rule: 'gitlab-ci-latest-image',
      re: /^\s*(?:-\s*)?(?:image|name)\s*:\s*['"]?[^'"#\s]+:latest['"]?\s*(?:#.*)?$/u,
      message:
        'Pin GitLab CI container images to an explicit version tag or @sha256 digest.',
    },
    {
      rule: 'gitlab-ci-tls-disabled',
      re: /\b(?:GIT_SSL_NO_VERIFY\s*[:=]\s*['"]?(?:true|1)\b|NODE_TLS_REJECT_UNAUTHORIZED\s*[:=]\s*['"]?0\b|curl\b[^\n]*(?:\s-k(?:\s|$)|\s--insecure\b))/iu,
      message:
        'Do not disable TLS certificate verification in GitLab CI pipelines.',
    },
    {
      rule: 'gitlab-ci-curl-pipe-shell',
      re: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u,
      message:
        'Avoid piping curl/wget output directly into a shell in GitLab CI.',
    },
    {
      rule: 'gitlab-ci-ssh-mitm',
      re: /\bStrictHostKeyChecking\s*=\s*no\b/iu,
      message: 'Do not disable SSH host key checking in GitLab CI.',
    },
    {
      rule: 'gitlab-ci-plaintext-http-download',
      re: /\b(?:curl|wget)\b[^\n]*http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
      message: 'Use https:// for remote downloads in GitLab CI.',
    },
  ],
})

export const checkGitlabCiText = checker.checkText
export const checkGitlabCi = checker.check
export const runCheckGitlabCiCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce GitLab CI pipeline security (pinned images, TLS verification, no curl-pipe-sh, no SSH MITM, HTTPS downloads)',
  help: 'Usage: node check-gitlab-ci.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckGitlabCiCli, meta)
}
