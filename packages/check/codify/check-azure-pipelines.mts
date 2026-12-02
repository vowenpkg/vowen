#!/usr/bin/env node
/**
 * @file Enforce Azure Pipelines (`azure-pipelines.yml` / `.yaml`) security
 *   hygiene: forbid `:latest` container images, `curl|wget` piped to a shell,
 *   TLS verification bypasses, `StrictHostKeyChecking=no`, and non-localhost
 *   plaintext `http://` downloads.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { LineCheckSummary, LineRuleViolation } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type AzurePipelinesRule =
  | 'azure-pipelines-latest-image'
  | 'azure-pipelines-curl-pipe-shell'
  | 'azure-pipelines-tls-disabled'
  | 'azure-pipelines-ssh-mitm'
  | 'azure-pipelines-plaintext-http-download'

export type AzurePipelinesViolation = LineRuleViolation<AzurePipelinesRule>
export type AzurePipelinesSummary = LineCheckSummary<AzurePipelinesRule>

const checker = defineLineChecker<AzurePipelinesRule>({
  id: 'azure-pipelines',
  label: 'Azure Pipelines',
  matchRawLine: true,
  target: {
    kind: 'exact',
    paths: ['azure-pipelines.yml', 'azure-pipelines.yaml'],
  },
  rules: [
    {
      rule: 'azure-pipelines-latest-image',
      re: /^\s*(?:-\s*)?(?:container|image)\s*:\s*['"]?[^'"#\s]+:latest['"]?\s*(?:#.*)?$/u,
      message:
        'Pin Azure Pipelines container images to an explicit version tag or @sha256 digest.',
    },
    {
      rule: 'azure-pipelines-curl-pipe-shell',
      re: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u,
      message: 'Avoid piping curl/wget into a shell in Azure Pipelines.',
    },
    {
      rule: 'azure-pipelines-tls-disabled',
      re: /\b(?:GIT_SSL_NO_VERIFY\s*[:=]\s*['"]?(?:true|1)\b|NODE_TLS_REJECT_UNAUTHORIZED\s*[:=]\s*['"]?0\b|curl\b[^\n]*(?:\s-k(?:\s|$)|\s--insecure\b))/iu,
      message: 'Do not disable TLS verification in Azure Pipelines.',
    },
    {
      rule: 'azure-pipelines-ssh-mitm',
      re: /\bStrictHostKeyChecking\s*=\s*no\b/iu,
      message: 'Do not disable SSH host key checking in Azure Pipelines.',
    },
    {
      rule: 'azure-pipelines-plaintext-http-download',
      re: /\b(?:curl|wget)\b[^\n]*http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
      message: 'Use https:// for remote downloads in Azure Pipelines.',
    },
  ],
})

export const checkAzurePipelinesText = checker.checkText
export const checkAzurePipelines = checker.check
export const runCheckAzurePipelinesCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce Azure Pipelines security (pinned images, TLS verification, no curl-pipe-sh, no SSH MITM, HTTPS downloads)',
  help: 'Usage: node check-azure-pipelines.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckAzurePipelinesCli, meta)
}
