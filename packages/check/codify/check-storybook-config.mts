#!/usr/bin/env node
/**
 * @file Enforce Storybook (`.storybook/main.*`, `.storybook/preview.*`)
 *   security & telemetry hygiene: forbid `disableTelemetry: false`, plaintext
 *   `http://` non-localhost `refs` URLs, `NODE_TLS_REJECT_UNAUTHORIZED`, and
 *   `eval` devtools.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { LineCheckSummary, LineRuleViolation } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type StorybookRule =
  | 'storybook-telemetry-enabled'
  | 'storybook-plaintext-ref-url'
  | 'storybook-tls-disabled'
  | 'storybook-eval-devtool'

export type StorybookViolation = LineRuleViolation<StorybookRule>
export type StorybookConfigSummary = LineCheckSummary<StorybookRule>

const checker = defineLineChecker<StorybookRule>({
  id: 'storybook-config',
  label: 'Storybook config',
  commentStyle: 'slash',
  target: {
    kind: 'dir-match',
    dirs: ['.storybook'],
    pattern: /^(?:main|preview)\.(?:ts|mts|js|mjs|cjs)$/u,
  },
  rules: [
    {
      rule: 'storybook-telemetry-enabled',
      re: /\bdisableTelemetry\s*:\s*false\b/u,
      message: 'Keep core.disableTelemetry: true in Storybook config.',
    },
    {
      rule: 'storybook-plaintext-ref-url',
      re: /\burl\s*:\s*['"]http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
      message: 'Use https:// for remote Storybook ref URLs.',
    },
    {
      rule: 'storybook-tls-disabled',
      re: /\bNODE_TLS_REJECT_UNAUTHORIZED\b/u,
      message:
        'Never disable NODE_TLS_REJECT_UNAUTHORIZED in Storybook config.',
    },
    {
      rule: 'storybook-eval-devtool',
      re: /\bdevtool\s*:\s*['"][^'"]*eval[^'"]*['"]/u,
      message: 'Avoid eval-based devtools in Storybook webpack config.',
    },
  ],
})

export const checkStorybookText = checker.checkText
export const checkStorybookConfig = checker.check
export const runCheckStorybookConfigCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce Storybook config hygiene (telemetry disabled, HTTPS refs, TLS verification, non-eval devtools)',
  help: 'Usage: node check-storybook-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckStorybookConfigCli, meta)
}
