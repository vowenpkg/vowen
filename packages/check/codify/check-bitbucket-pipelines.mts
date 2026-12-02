#!/usr/bin/env node
/**
 * @file Enforce Bitbucket Pipelines (`bitbucket-pipelines.yml`) security
 *   hygiene: forbid `:latest` Docker images, `curl|wget` piped to a shell, TLS
 *   verification bypasses, `StrictHostKeyChecking=no`, and non-localhost
 *   plaintext `http://` downloads.
 */

import { definePresenceLineChecker } from './rule-engine.mts'
import type { LineRuleViolation, PresenceCheckSummary } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type BitbucketPipelinesRule =
  | 'bitbucket-latest-image'
  | 'bitbucket-curl-pipe-shell'
  | 'bitbucket-tls-disabled'
  | 'bitbucket-ssh-mitm'
  | 'bitbucket-plaintext-http-download'

export type BitbucketPipelinesViolation =
  LineRuleViolation<BitbucketPipelinesRule>
export type BitbucketPipelinesSummary =
  PresenceCheckSummary<BitbucketPipelinesRule>

const checker = definePresenceLineChecker<BitbucketPipelinesRule>({
  id: 'bitbucket-pipelines',
  label: 'Bitbucket Pipelines',
  file: 'bitbucket-pipelines.yml',
  matchRawLine: true,
  rules: [
    {
      rule: 'bitbucket-latest-image',
      re: /^\s*(?:-\s*)?(?:image|name)\s*:\s*['"]?[^'"#\s]+:latest['"]?\s*(?:#.*)?$/u,
      message:
        'Pin Bitbucket Pipelines images to an explicit version tag or @sha256 digest.',
    },
    {
      rule: 'bitbucket-curl-pipe-shell',
      re: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u,
      message: 'Avoid piping curl/wget into a shell in Bitbucket Pipelines.',
    },
    {
      rule: 'bitbucket-tls-disabled',
      re: /\b(?:GIT_SSL_NO_VERIFY\s*[:=]\s*['"]?(?:true|1)\b|NODE_TLS_REJECT_UNAUTHORIZED\s*[:=]\s*['"]?0\b|curl\b[^\n]*(?:\s-k(?:\s|$)|\s--insecure\b))/iu,
      message: 'Do not disable TLS verification in Bitbucket Pipelines.',
    },
    {
      rule: 'bitbucket-ssh-mitm',
      re: /\bStrictHostKeyChecking\s*=\s*no\b/iu,
      message: 'Do not disable SSH host key checking in Bitbucket Pipelines.',
    },
    {
      rule: 'bitbucket-plaintext-http-download',
      re: /\b(?:curl|wget)\b[^\n]*http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
      message: 'Use https:// for remote downloads in Bitbucket Pipelines.',
    },
  ],
})

export const checkBitbucketPipelinesText = checker.checkText
export const checkBitbucketPipelines = checker.check
export const runCheckBitbucketPipelinesCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce Bitbucket Pipelines security (pinned images, TLS verification, no curl-pipe-sh, no SSH MITM, HTTPS downloads)',
  help: 'Usage: node check-bitbucket-pipelines.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckBitbucketPipelinesCli, meta)
}
