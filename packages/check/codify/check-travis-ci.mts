#!/usr/bin/env node
/**
 * @file Enforce Travis CI (`.travis.yml`) security hygiene: forbid `curl|wget`
 *   piped to a shell, TLS verification bypasses, `StrictHostKeyChecking=no`,
 *   plaintext `http://` downloads, and unencrypted `api_key` / `token` literals
 *   (must use `secure:` or env vars).
 */

import { definePresenceLineChecker } from './rule-engine.mts'
import type { LineRuleViolation, PresenceCheckSummary } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type TravisCiRule =
  | 'travis-curl-pipe-shell'
  | 'travis-tls-disabled'
  | 'travis-ssh-mitm'
  | 'travis-plaintext-http-download'
  | 'travis-plaintext-deploy-secret'

export type TravisCiViolation = LineRuleViolation<TravisCiRule>
export type TravisCiSummary = PresenceCheckSummary<TravisCiRule>

const checker = definePresenceLineChecker<TravisCiRule>({
  id: 'travis-ci',
  label: 'Travis CI',
  file: '.travis.yml',
  matchRawLine: true,
  rules: [
    {
      rule: 'travis-curl-pipe-shell',
      re: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u,
      message: 'Avoid piping curl/wget into a shell in .travis.yml.',
    },
    {
      rule: 'travis-tls-disabled',
      re: /\b(?:NODE_TLS_REJECT_UNAUTHORIZED\s*[:=]\s*['"]?0\b|curl\b[^\n]*(?:\s-k(?:\s|$)|\s--insecure\b))/iu,
      message: 'Do not disable TLS verification in .travis.yml.',
    },
    {
      rule: 'travis-ssh-mitm',
      re: /\bStrictHostKeyChecking\s*=\s*no\b/iu,
      message: 'Do not disable SSH host key checking in .travis.yml.',
    },
    {
      rule: 'travis-plaintext-http-download',
      re: /\b(?:curl|wget)\b[^\n]*http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
      message: 'Use https:// for remote downloads in .travis.yml.',
    },
    {
      rule: 'travis-plaintext-deploy-secret',
      re: /^\s*(?:api_key|token|password)\s*:\s*['"]?(?!\$)[A-Za-z0-9._-]{8,}['"]?\s*$/iu,
      message:
        'Encrypt Travis CI deploy secrets with "secure:" or reference env vars.',
    },
  ],
})

export const checkTravisCiText = checker.checkText
export const checkTravisCi = checker.check
export const runCheckTravisCiCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce Travis CI security hygiene (TLS verification, no curl-pipe-sh, no SSH MITM, encrypted deploy secrets)',
  help: 'Usage: node check-travis-ci.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckTravisCiCli, meta)
}
