#!/usr/bin/env node
/**
 * @file Enforce HashiCorp Packer (`*.pkr.hcl` / `*.pkr.json`) security hygiene:
 *   forbid `insecure_connection = true` / `skip_tls_verify = true`, plaintext
 *   `http://` artifact URLs, `curl|wget` piped to a shell, and hardcoded
 *   `ssh_password` / `winrm_password` literals.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { LineCheckSummary, LineRuleViolation } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type PackerRule =
  | 'packer-tls-verify-disabled'
  | 'packer-plaintext-http-url'
  | 'packer-curl-pipe-shell'
  | 'packer-hardcoded-password'

export type PackerViolation = LineRuleViolation<PackerRule>
export type PackerConfigSummary = LineCheckSummary<PackerRule>

const checker = defineLineChecker<PackerRule>({
  id: 'packer-config',
  label: 'Packer config',
  commentStyle: 'hash-slash',
  target: {
    kind: 'exts',
    exts: ['.hcl', '.json'],
    filter: name => name.endsWith('.pkr.hcl') || name.endsWith('.pkr.json'),
  },
  rules: [
    {
      rule: 'packer-tls-verify-disabled',
      re: /(?:"?(?:insecure_connection|skip_tls_verify|winrm_insecure)"?\s*[:=]\s*true\b)/iu,
      message: 'Do not disable TLS verification in Packer templates.',
    },
    {
      rule: 'packer-plaintext-http-url',
      re: /"http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
      message: 'Use https:// for remote ISO/artifact URLs in Packer templates.',
    },
    {
      rule: 'packer-curl-pipe-shell',
      re: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u,
      message: 'Avoid piping curl/wget into a shell in Packer provisioners.',
    },
    {
      rule: 'packer-hardcoded-password',
      re: /"?(?:ssh_password|winrm_password)"?\s*[:=]\s*"(?!\$\{|\{\{)[^"]+"/iu,
      message:
        'Use Packer sensitive variables instead of hardcoded SSH/WinRM passwords.',
    },
  ],
})

export const checkPackerText = checker.checkText
export const checkPackerConfig = checker.check
export const runCheckPackerConfigCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce Packer template security hygiene (TLS verification, HTTPS URLs, no curl-pipe-sh or hardcoded passwords)',
  help: 'Usage: node check-packer-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckPackerConfigCli, meta)
}
