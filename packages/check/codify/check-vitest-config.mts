#!/usr/bin/env node
/**
 * @file Enforce Vitest configuration hygiene across root and `.config/`
 *   configs: forbid `dangerouslyIgnoreUnhandledErrors: true`, `allowOnly:
 *   true`, `isolate: false`, `reportOnFailure: false`, `coverage.enabled:
 *   false`, and `testTimeout: 0`.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { LineCheckSummary, LineRuleViolation } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type VitestConfigRule =
  | 'vitest-ignore-unhandled-errors'
  | 'vitest-allow-only'
  | 'vitest-isolate-disabled'
  | 'vitest-report-on-failure-disabled'
  | 'vitest-coverage-disabled'
  | 'vitest-zero-timeout'

export type VitestConfigViolation = LineRuleViolation<VitestConfigRule>
export type VitestConfigSummary = LineCheckSummary<VitestConfigRule>

const checker = defineLineChecker<VitestConfigRule>({
  id: 'vitest-config',
  label: 'Vitest config',
  commentStyle: 'slash',
  target: {
    kind: 'dir-match',
    dirs: ['', '.config'],
    pattern: /^vitest(?:\.[^.]+)*\.config\.(?:mts|ts|mjs|js|cts|cjs)$/u,
  },
  rules: [
    {
      rule: 'vitest-ignore-unhandled-errors',
      re: /\bdangerouslyIgnoreUnhandledErrors\s*:\s*true\b/u,
      message:
        'Do not set dangerouslyIgnoreUnhandledErrors: true in Vitest config.',
    },
    {
      rule: 'vitest-allow-only',
      re: /\ballowOnly\s*:\s*true\b/u,
      message:
        'Do not enable allowOnly: true in Vitest config; focused tests hide skipped suites.',
    },
    {
      rule: 'vitest-isolate-disabled',
      re: /\bisolate\s*:\s*false\b/u,
      message:
        'Do not disable test isolation (isolate: false) globally in Vitest config.',
    },
    {
      rule: 'vitest-report-on-failure-disabled',
      re: /\breportOnFailure\s*:\s*false\b/u,
      message:
        'Keep reportOnFailure: true so coverage stays measurable on failing runs.',
    },
    {
      rule: 'vitest-coverage-disabled',
      re: /\benabled\s*:\s*false\b/u,
      message: 'Do not disable Vitest coverage (enabled: false) in config.',
    },
    {
      rule: 'vitest-zero-timeout',
      re: /\btestTimeout\s*:\s*0(?:\b|[^\d])/u,
      message: 'Do not disable Vitest testTimeout with 0.',
    },
  ],
})

export const checkVitestConfigText = checker.checkText
export const checkVitestConfig = checker.check
export const runCheckVitestConfigCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce Vitest config hygiene (isolation, unhandled errors, allowOnly, coverage, timeouts)',
  help: 'Usage: node check-vitest-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckVitestConfigCli, meta)
}
