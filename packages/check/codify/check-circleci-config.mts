#!/usr/bin/env node
/**
 * @file Enforce CircleCI pipeline security across `.circleci/config.yml`:
 *   forbid mutable `@volatile` / `@dev:` orbs, `:latest` Docker images,
 *   `curl|wget` piped to a shell, disabled TLS verification, and
 *   `StrictHostKeyChecking=no`.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { LineCheckSummary, LineRuleViolation } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type CircleciRule =
  | 'circleci-unpinned-orb'
  | 'circleci-latest-image'
  | 'circleci-curl-pipe-shell'
  | 'circleci-tls-disabled'
  | 'circleci-ssh-mitm'

export type CircleciViolation = LineRuleViolation<CircleciRule>
export type CircleciConfigSummary = LineCheckSummary<CircleciRule>

const checker = defineLineChecker<CircleciRule>({
  id: 'circleci-config',
  label: 'CircleCI config',
  matchRawLine: true,
  target: {
    kind: 'exact',
    paths: ['.circleci/config.yml', '.circleci/config.yaml'],
  },
  rules: [
    {
      rule: 'circleci-unpinned-orb',
      re: /[a-z0-9_-]+\/[a-z0-9_-]+@(?:volatile|dev:[^\s'"]+)/iu,
      message:
        'Pin CircleCI orbs to an explicit semantic version instead of @volatile or @dev:.',
    },
    {
      rule: 'circleci-latest-image',
      re: /^\s*(?:-\s*)?image\s*:\s*['"]?[^'"#\s]+:latest['"]?\s*(?:#.*)?$/u,
      message:
        'Pin CircleCI container images to an explicit version tag or @sha256 digest.',
    },
    {
      rule: 'circleci-curl-pipe-shell',
      re: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u,
      message: 'Avoid piping curl/wget output into a shell in CircleCI steps.',
    },
    {
      rule: 'circleci-tls-disabled',
      re: /\b(?:NODE_TLS_REJECT_UNAUTHORIZED\s*[:=]\s*['"]?0\b|curl\b[^\n]*(?:\s-k(?:\s|$)|\s--insecure\b))/iu,
      message: 'Do not disable TLS certificate verification in CircleCI steps.',
    },
    {
      rule: 'circleci-ssh-mitm',
      re: /\bStrictHostKeyChecking\s*=\s*no\b/iu,
      message: 'Do not disable SSH host key checking in CircleCI steps.',
    },
  ],
})

export const checkCircleciConfigText = checker.checkText
export const checkCircleciConfig = checker.check
export const runCheckCircleciConfigCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce CircleCI config security (pinned orbs/images, TLS verification, no curl-pipe-sh or SSH MITM)',
  help: 'Usage: node check-circleci-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckCircleciConfigCli, meta)
}
