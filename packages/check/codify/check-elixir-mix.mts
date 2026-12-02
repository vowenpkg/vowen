#!/usr/bin/env node
/**
 * @file Enforce Elixir Mix (`mix.exs`) supply-chain hygiene: forbid plaintext
 *   `http://` dependency URLs, mutable `branch: "main"` / `"master"` git deps,
 *   `verify: :verify_none` TLS bypass, and `curl|wget` piped into a shell.
 */

import { definePresenceLineChecker } from './rule-engine.mts'
import type { LineRuleViolation, PresenceCheckSummary } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type ElixirMixRule =
  | 'mix-plaintext-http-dep'
  | 'mix-mutable-branch-dep'
  | 'mix-tls-verify-none'
  | 'mix-curl-pipe-shell'

export type ElixirMixViolation = LineRuleViolation<ElixirMixRule>
export type ElixirMixSummary = PresenceCheckSummary<ElixirMixRule>

const checker = definePresenceLineChecker<ElixirMixRule>({
  id: 'elixir-mix',
  label: 'Elixir Mix',
  file: 'mix.exs',
  rules: [
    {
      rule: 'mix-plaintext-http-dep',
      re: /\b(?:git|url)\s*:\s*"http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
      message: 'Use https:// for Elixir Mix dependency URLs.',
    },
    {
      rule: 'mix-mutable-branch-dep',
      re: /\bbranch\s*:\s*"(?:main|master)"/u,
      message:
        'Pin Elixir git dependencies to an explicit tag or ref commit instead of a mutable branch.',
    },
    {
      rule: 'mix-tls-verify-none',
      re: /\bverify\s*:\s*:verify_none\b/u,
      message: 'Do not disable TLS verification (:verify_none) in mix.exs.',
    },
    {
      rule: 'mix-curl-pipe-shell',
      re: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u,
      message: 'Avoid piping curl/wget output into a shell in mix.exs aliases.',
    },
  ],
})

export const checkElixirMixText = checker.checkText
export const checkElixirMix = checker.check
export const runCheckElixirMixCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce Elixir mix.exs supply-chain hygiene (HTTPS deps, pinned refs, TLS verify, no curl-pipe-sh)',
  help: 'Usage: node check-elixir-mix.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckElixirMixCli, meta)
}
