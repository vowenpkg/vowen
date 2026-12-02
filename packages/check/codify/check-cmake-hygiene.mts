#!/usr/bin/env node
/**
 * @file Enforce CMake (`CMakeLists.txt`) build supply-chain hygiene: forbid
 *   plaintext `http://` dependency URLs, `TLS_VERIFY OFF`/`FALSE`/`0`, mutable
 *   `GIT_TAG main`/`master`, and `curl|wget` piped into a shell.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { LineCheckSummary, LineRuleViolation } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type CmakeRule =
  | 'cmake-plaintext-http-url'
  | 'cmake-tls-verify-disabled'
  | 'cmake-mutable-git-tag'
  | 'cmake-curl-pipe-shell'

export type CmakeViolation = LineRuleViolation<CmakeRule>
export type CmakeHygieneSummary = LineCheckSummary<CmakeRule>

const checker = defineLineChecker<CmakeRule>({
  id: 'cmake-hygiene',
  label: 'CMake hygiene',
  commentStyle: 'hash-inline',
  target: { kind: 'names', names: new Set(['CMakeLists.txt']) },
  rules: [
    {
      rule: 'cmake-plaintext-http-url',
      re: /\b(?:URL|GIT_REPOSITORY)\s+['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
      message: 'Use https:// for CMake FetchContent/ExternalProject URLs.',
    },
    {
      rule: 'cmake-tls-verify-disabled',
      re: /\bTLS_VERIFY\s+(?:OFF|FALSE|0)\b/iu,
      message:
        'Keep TLS_VERIFY ON in CMake file(DOWNLOAD) / FetchContent calls.',
    },
    {
      rule: 'cmake-mutable-git-tag',
      re: /\bGIT_TAG\s+['"]?(?:main|master)['"]?(?:\s|\)|$)/u,
      message:
        'Pin CMake GIT_TAG to an explicit release tag or commit SHA instead of main/master.',
    },
    {
      rule: 'cmake-curl-pipe-shell',
      re: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u,
      message: 'Avoid piping curl/wget into a shell in CMakeLists.txt.',
    },
  ],
})

export const checkCmakeText = checker.checkText
export const checkCmakeHygiene = checker.check
export const runCheckCmakeHygieneCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce CMakeLists.txt supply-chain hygiene (HTTPS URLs, TLS_VERIFY ON, pinned GIT_TAG, no curl-pipe-sh)',
  help: 'Usage: node check-cmake-hygiene.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckCmakeHygieneCli, meta)
}
