#!/usr/bin/env node
/**
 * @file Enforce ESLint flat config (`eslint.config.*`) safety rules when
 *   present: forbid disabling `no-eval`, `no-implied-eval`,
 *   `@typescript-eslint/no-explicit-any`, `react/no-danger`, or setting a
 *   catch-all `ignores: ['**']` rule.
 */

import { defineLineChecker } from './rule-engine.mts'
import type { LineCheckSummary, LineRuleViolation } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type EslintConfigRule =
  | 'eslint-eval-rule-disabled'
  | 'eslint-explicit-any-disabled'
  | 'eslint-react-danger-disabled'
  | 'eslint-catch-all-ignores'

export type EslintConfigViolation = LineRuleViolation<EslintConfigRule>
export type EslintConfigSummary = LineCheckSummary<EslintConfigRule>

const checker = defineLineChecker<EslintConfigRule>({
  id: 'eslint-config',
  label: 'ESLint config',
  commentStyle: 'slash',
  target: {
    kind: 'root-match',
    pattern: /^eslint\.config\.(?:js|mjs|cjs|ts|mts)$/u,
  },
  rules: [
    {
      rule: 'eslint-eval-rule-disabled',
      re: /['"](?:no-eval|no-implied-eval)['"]\s*:\s*(?:['"]off['"]|0\b)/u,
      message: 'Do not disable no-eval / no-implied-eval in ESLint config.',
    },
    {
      rule: 'eslint-explicit-any-disabled',
      re: /['"]@typescript-eslint\/no-explicit-any['"]\s*:\s*(?:['"]off['"]|0\b)/u,
      message:
        'Keep @typescript-eslint/no-explicit-any enabled in ESLint config.',
    },
    {
      rule: 'eslint-react-danger-disabled',
      re: /['"]react\/no-danger['"]\s*:\s*(?:['"]off['"]|0\b)/u,
      message: 'Keep react/no-danger enabled in ESLint config.',
    },
    {
      rule: 'eslint-catch-all-ignores',
      re: /\bignores\s*:\s*\[[^\]]*['"](?:\*|\*\*|\*\*\/\*)['"]/u,
      message: 'Avoid catch-all wildcard ignores in ESLint config.',
    },
  ],
})

export const checkEslintConfigText = checker.checkText
export const checkEslintConfig = checker.check
export const runCheckEslintConfigCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce ESLint flat config safety rules (no-eval, no-explicit-any, react/no-danger, no catch-all ignores)',
  help: 'Usage: node check-eslint-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckEslintConfigCli, meta)
}
