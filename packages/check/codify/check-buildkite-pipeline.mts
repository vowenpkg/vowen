#!/usr/bin/env node
/**
 * @file Enforce Buildkite pipeline security across `.buildkite/pipeline.yml` /
 *   `.yaml`: forbid mutable plugin refs (`#main` / `#master`), `:latest`
 *   Docker images, `curl|wget` piped to a shell, TLS verification bypasses,
 *   and `StrictHostKeyChecking=no`.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { LineCheckSummary, LineRuleViolation } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type BuildkiteRule =
  | 'buildkite-mutable-plugin-ref'
  | 'buildkite-latest-image'
  | 'buildkite-curl-pipe-shell'
  | 'buildkite-tls-disabled'
  | 'buildkite-ssh-mitm'

export type BuildkiteViolation = LineRuleViolation<BuildkiteRule>
export type BuildkiteSummary = LineCheckSummary<BuildkiteRule>

const checker = defineLineChecker<BuildkiteRule>({
  id: 'buildkite-pipeline',
  label: 'Buildkite pipeline',
  matchRawLine: true,
  target: {
    kind: 'exact',
    paths: ['.buildkite/pipeline.yml', '.buildkite/pipeline.yaml'],
  },
  rules: [
    {
      rule: 'buildkite-mutable-plugin-ref',
      re: /[a-z0-9_.-]+#[a-z0-9_.-]*(?:main|master)\b/iu,
      message:
        'Pin Buildkite plugins to an explicit semver tag or commit SHA instead of #main/#master.',
    },
    {
      rule: 'buildkite-latest-image',
      re: /^\s*(?:-\s*)?image\s*:\s*['"]?[^'"#\s]+:latest['"]?\s*(?:#.*)?$/u,
      message:
        'Pin Buildkite Docker images to an explicit version tag or @sha256 digest.',
    },
    {
      rule: 'buildkite-curl-pipe-shell',
      re: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u,
      message: 'Avoid piping curl/wget into a shell in Buildkite pipelines.',
    },
    {
      rule: 'buildkite-tls-disabled',
      re: /\b(?:NODE_TLS_REJECT_UNAUTHORIZED\s*[:=]\s*['"]?0\b|curl\b[^\n]*(?:\s-k(?:\s|$)|\s--insecure\b))/iu,
      message: 'Do not disable TLS verification in Buildkite pipelines.',
    },
    {
      rule: 'buildkite-ssh-mitm',
      re: /\bStrictHostKeyChecking\s*=\s*no\b/iu,
      message: 'Do not disable SSH host key checking in Buildkite pipelines.',
    },
  ],
})

export const checkBuildkiteText = checker.checkText
export const checkBuildkitePipeline = checker.check
export const runCheckBuildkitePipelineCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce Buildkite pipeline security (pinned plugins/images, TLS verification, no curl-pipe-sh or SSH MITM)',
  help: 'Usage: node check-buildkite-pipeline.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckBuildkitePipelineCli, meta)
}
