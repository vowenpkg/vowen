#!/usr/bin/env node
/**
 * @file Enforce Playwright configuration security hygiene: forbid
 *   `ignoreHTTPSErrors: true`, `forbidOnly: false`, unsafe Chromium launch
 *   flags (`--no-sandbox`, `--disable-web-security`), and non-localhost
 *   plaintext `http://` baseURL values.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { LineCheckSummary, LineRuleViolation } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type PlaywrightConfigRule =
  | 'playwright-ignore-https-errors'
  | 'playwright-forbid-only-disabled'
  | 'playwright-unsafe-launch-arg'
  | 'playwright-plaintext-base-url'

export type PlaywrightConfigViolation = LineRuleViolation<PlaywrightConfigRule>
export type PlaywrightConfigSummary = LineCheckSummary<PlaywrightConfigRule>

const checker = defineLineChecker<PlaywrightConfigRule>({
  id: 'playwright-config',
  label: 'Playwright config',
  commentStyle: 'slash',
  target: {
    kind: 'union',
    targets: [
      {
        kind: 'root-match',
        pattern: /^playwright(?:\.[^.]+)*\.config\.(?:mts|ts|mjs|js)$/u,
      },
      {
        kind: 'dir-match',
        dirs: ['.config/playwright'],
        pattern: /\.(?:mts|ts|mjs|js)$/u,
      },
    ],
  },
  rules: [
    {
      rule: 'playwright-ignore-https-errors',
      re: /\bignoreHTTPSErrors\s*:\s*true\b/u,
      message:
        'Do not set ignoreHTTPSErrors: true in Playwright config; verify TLS certificates.',
    },
    {
      rule: 'playwright-forbid-only-disabled',
      re: /\bforbidOnly\s*:\s*false\b/u,
      message:
        'Do not hardcode forbidOnly: false in Playwright config; guard CI with !!process.env.CI.',
    },
    {
      rule: 'playwright-unsafe-launch-arg',
      re: /['"](?:--no-sandbox|--disable-web-security|--disable-setuid-sandbox)['"]/u,
      message:
        'Avoid unsafe browser sandbox/CORS-disabling launch args in Playwright config.',
    },
    {
      rule: 'playwright-plaintext-base-url',
      re: /\bbaseURL\s*:\s*['"]http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
      message:
        'Playwright baseURL must use https:// for non-localhost endpoints.',
    },
  ],
})

export const checkPlaywrightConfigText = checker.checkText
export const checkPlaywrightConfig = checker.check
export const runCheckPlaywrightConfigCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce Playwright config security hygiene (TLS verification, forbidOnly, safe browser args, HTTPS baseURL)',
  help: 'Usage: node check-playwright-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckPlaywrightConfigCli, meta)
}
