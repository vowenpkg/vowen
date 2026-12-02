#!/usr/bin/env node
/**
 * @file Enforce oxlint + oxfmt only policy: reject legacy ESLint, Prettier, and
 *   Biome config files or devDependencies, and validate .oxlintrc.json and
 *   .oxfmtrc.json JSON syntax when present.
 */

import { readJsonCached } from './json-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface LinterConfigViolation {
  rule:
    | 'forbidden-linter-config'
    | 'forbidden-linter-dependency'
    | 'invalid-oxc-config'
    | 'relaxed-no-explicit-any'
    | 'disabled-vowen-lint-rule'
    | 'relaxed-complexity-limit'
    | 'disabled-correctness-category'
  target: string
  message: string
}

export interface LinterConfigSummary {
  ok: boolean
  checkedConfigs: number
  violations: LinterConfigViolation[]
}

const FORBIDDEN_CONFIG_FILES = [
  '.eslintrc',
  '.eslintrc.cjs',
  '.eslintrc.js',
  '.eslintrc.json',
  '.eslintrc.yaml',
  '.eslintrc.yml',
  'eslint.config.cjs',
  'eslint.config.js',
  'eslint.config.mjs',
  'eslint.config.mts',
  'eslint.config.ts',
  '.prettierrc',
  '.prettierrc.cjs',
  '.prettierrc.js',
  '.prettierrc.json',
  '.prettierrc.yaml',
  '.prettierrc.yml',
  'prettier.config.cjs',
  'prettier.config.js',
  'prettier.config.mjs',
  'biome.json',
  'biome.jsonc',
] as const

const FORBIDDEN_LINTER_DEPS = ['eslint', 'prettier', '@biomejs/biome'] as const

const OXC_CONFIG_FILES = ['.oxlintrc.json', '.oxfmtrc.json'] as const

function isRelaxedSeverity(value: unknown): boolean {
  const level = Array.isArray(value) ? value[0] : value
  return level === 'off' || level === 'warn' || level === 0 || level === 1
}

function checkOxlintRules(
  parsed: unknown,
  violations: LinterConfigViolation[],
): void {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return
  }
  const categories = (parsed as { categories?: unknown }).categories
  if (
    categories &&
    typeof categories === 'object' &&
    !Array.isArray(categories) &&
    isRelaxedSeverity((categories as Record<string, unknown>)['correctness'])
  ) {
    violations.push({
      rule: 'disabled-correctness-category',
      target: 'categories.correctness',
      message:
        '"categories.correctness" must remain "error" in .oxlintrc.json.',
    })
  }
  const rules = (parsed as { rules?: unknown }).rules
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) {
    return
  }
  for (const [ruleName, severity] of Object.entries(
    rules as Record<string, unknown>,
  )) {
    if (
      ruleName === 'typescript/no-explicit-any' &&
      isRelaxedSeverity(severity)
    ) {
      violations.push({
        rule: 'relaxed-no-explicit-any',
        target: ruleName,
        message:
          '"typescript/no-explicit-any" must stay "error" in .oxlintrc.json; never relax it to "off" or "warn".',
      })
    } else if (ruleName.startsWith('vowen/') && isRelaxedSeverity(severity)) {
      violations.push({
        rule: 'disabled-vowen-lint-rule',
        target: ruleName,
        message: `Vowen rule "${ruleName}" cannot be disabled or downgraded to warn in .oxlintrc.json.`,
      })
    } else if (ruleName === 'eslint/complexity') {
      const limit = Array.isArray(severity) ? severity[1] : undefined
      if (
        isRelaxedSeverity(severity) ||
        (typeof limit === 'number' && limit > 15)
      ) {
        violations.push({
          rule: 'relaxed-complexity-limit',
          target: ruleName,
          message:
            '"eslint/complexity" must stay "error" with limit <= 15 in .oxlintrc.json.',
        })
      }
    }
  }
}

export function checkLinterConfig(rootDir = REPO_ROOT): LinterConfigSummary {
  const violations: LinterConfigViolation[] = []
  let checkedConfigs = 0

  for (const filename of FORBIDDEN_CONFIG_FILES) {
    if (hasRepoFile(rootDir, filename)) {
      violations.push({
        rule: 'forbidden-linter-config',
        target: filename,
        message: `Forbidden legacy linter/formatter config "${filename}"; Vowen uses oxlint + oxfmt only.`,
      })
    }
  }

  if (hasRepoFile(rootDir, 'package.json')) {
    const manifest = readJsonCached(rootDir, 'package.json') as {
      dependencies?: Record<string, unknown>
      devDependencies?: Record<string, unknown>
    }
    for (const dep of FORBIDDEN_LINTER_DEPS) {
      if (
        Object.hasOwn(manifest.dependencies ?? {}, dep) ||
        Object.hasOwn(manifest.devDependencies ?? {}, dep)
      ) {
        violations.push({
          rule: 'forbidden-linter-dependency',
          target: dep,
          message: `Forbidden legacy linter/formatter dependency "${dep}" in package.json; use oxlint + oxfmt only.`,
        })
      }
    }
  }

  for (const filename of OXC_CONFIG_FILES) {
    if (!hasRepoFile(rootDir, filename)) {
      continue
    }
    checkedConfigs += 1
    try {
      const parsed = JSON.parse(readTextCached(rootDir, filename)) as unknown
      if (filename === '.oxlintrc.json') {
        checkOxlintRules(parsed, violations)
      }
    } catch (error) {
      violations.push({
        rule: 'invalid-oxc-config',
        target: filename,
        message: `Invalid JSON in "${filename}": ${String(error)}`,
      })
    }
  }

  return {
    ok: violations.length === 0,
    checkedConfigs,
    violations,
  }
}

export function runCheckLinterConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkLinterConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Linter config check passed (${summary.checkedConfigs} oxc config(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.target}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Enforce oxlint + oxfmt only (no ESLint/Prettier/Biome) and valid .oxlintrc.json/.oxfmtrc.json',
  help: 'Usage: node check-linter-config.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckLinterConfigCli, meta)
}
