#!/usr/bin/env node
/**
 * @file Enforce Jest (`jest.config.*`) reliability & security hygiene: forbid
 *   `forceExit: true` (hides leaked handles), `testTimeout: 0`, catch-all
 *   `coveragePathIgnorePatterns` (`".*"`), and `NODE_TLS_REJECT_UNAUTHORIZED`.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { LineCheckSummary, LineRuleViolation } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type JestConfigRule =
  | 'jest-force-exit'
  | 'jest-zero-timeout'
  | 'jest-catch-all-coverage-ignore'
  | 'jest-tls-disabled'

export type JestConfigViolation = LineRuleViolation<JestConfigRule>
export type JestConfigSummary = LineCheckSummary<JestConfigRule>

const checker = defineLineChecker<JestConfigRule>({
  id: 'jest-config',
  label: 'Jest config',
  commentStyle: 'slash',
  target: {
    kind: 'root-match',
    pattern: /^jest(?:\.[^.]+)*\.config\.(?:js|mjs|cjs|ts|mts|json)$/u,
  },
  rules: [
    {
      rule: 'jest-force-exit',
      re: /"?forceExit"?\s*:\s*true\b/u,
      message:
        'Avoid forceExit: true in Jest config; close open handles cleanly.',
    },
    {
      rule: 'jest-zero-timeout',
      re: /"?testTimeout"?\s*:\s*0(?:\b|[^\d])/u,
      message: 'Do not set testTimeout: 0 in Jest config.',
    },
    {
      rule: 'jest-catch-all-coverage-ignore',
      re: /"?coveragePathIgnorePatterns"?\s*:\s*\[[^\]]*['"](?:\.\*|\*\*)['"]/u,
      message:
        'Do not use catch-all ".*"/"**" patterns in coveragePathIgnorePatterns.',
    },
    {
      rule: 'jest-tls-disabled',
      re: /\bNODE_TLS_REJECT_UNAUTHORIZED\b/u,
      message: 'Never disable NODE_TLS_REJECT_UNAUTHORIZED in Jest config.',
    },
  ],
})

export const checkJestConfigText = checker.checkText
export const checkJestConfig = checker.check
export const runCheckJestConfigCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce Jest config hygiene (no forceExit, non-zero timeout, no catch-all coverage ignore, TLS)',
  help: 'Usage: node check-jest-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckJestConfigCli, meta)
}
