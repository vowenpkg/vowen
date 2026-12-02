#!/usr/bin/env node
/**
 * @file Enforce markdownlint configuration hygiene: valid JSONC syntax, keep
 *   default rules and MD041 enabled, forbid unrestricted/unsafe inline HTML in
 *   MD033, and verify every relative customRules path exists on disk.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { stripJsoncComments } from './check-tsconfig.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface MarkdownlintViolation {
  file: string
  rule:
    | 'invalid-markdownlint-config'
    | 'markdownlint-defaults-disabled'
    | 'markdownlint-unsafe-html-allowed'
    | 'markdownlint-md041-disabled'
    | 'markdownlint-missing-custom-rule'
  message: string
}

export interface MarkdownlintConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: MarkdownlintViolation[]
}

const CANDIDATES = [
  '.config/.markdownlint-cli2.jsonc',
  '.markdownlint-cli2.jsonc',
  '.markdownlint-cli2.json',
  '.markdownlint.json',
  '.markdownlint.jsonc',
]

const UNSAFE_HTML_ELEMENTS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'style',
  'form',
])

export function checkMarkdownlintConfigText(
  relFile: string,
  rawText: string,
  rootDir?: string,
): MarkdownlintViolation[] {
  const violations: MarkdownlintViolation[] = []
  let parsed: unknown
  try {
    const cleaned = stripJsoncComments(rawText).replace(/,\s*([}\]])/gu, '$1')
    parsed = JSON.parse(cleaned)
  } catch (error) {
    return [
      {
        file: relFile,
        rule: 'invalid-markdownlint-config',
        message: `Invalid JSON/JSONC in ${relFile}: ${String(error)}`,
      },
    ]
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return [
      {
        file: relFile,
        rule: 'invalid-markdownlint-config',
        message: `${relFile} must be a JSON object.`,
      },
    ]
  }
  const doc = parsed as Record<string, unknown>
  const config =
    doc['config'] &&
    typeof doc['config'] === 'object' &&
    !Array.isArray(doc['config'])
      ? (doc['config'] as Record<string, unknown>)
      : doc

  if (config['default'] === false) {
    violations.push({
      file: relFile,
      rule: 'markdownlint-defaults-disabled',
      message: `${relFile} disables "default" markdownlint rules.`,
    })
  }
  if (config['MD041'] === false) {
    violations.push({
      file: relFile,
      rule: 'markdownlint-md041-disabled',
      message: `${relFile} disables MD041 (first-line H1 heading).`,
    })
  }
  const md033 = config['MD033']
  if (md033 === false) {
    violations.push({
      file: relFile,
      rule: 'markdownlint-unsafe-html-allowed',
      message: `${relFile} disables MD033 completely; allowlist only safe HTML elements.`,
    })
  } else if (md033 && typeof md033 === 'object' && !Array.isArray(md033)) {
    const allowed = (md033 as Record<string, unknown>)['allowed_elements']
    if (Array.isArray(allowed)) {
      for (const el of allowed) {
        if (
          typeof el === 'string' &&
          UNSAFE_HTML_ELEMENTS.has(el.toLowerCase())
        ) {
          violations.push({
            file: relFile,
            rule: 'markdownlint-unsafe-html-allowed',
            message: `${relFile} allows unsafe HTML element "<${el}>" in MD033.`,
          })
        }
      }
    }
  }

  if (rootDir && Array.isArray(doc['customRules'])) {
    const configDir = path.dirname(path.resolve(rootDir, relFile))
    for (const rulePath of doc['customRules']) {
      if (typeof rulePath === 'string' && rulePath.startsWith('.')) {
        if (!existsSync(path.resolve(configDir, rulePath))) {
          violations.push({
            file: relFile,
            rule: 'markdownlint-missing-custom-rule',
            message: `${relFile} references missing custom rule "${rulePath}".`,
          })
        }
      }
    }
  }
  return violations
}

export function checkMarkdownlintConfig(
  rootDir = REPO_ROOT,
): MarkdownlintConfigSummary {
  const violations: MarkdownlintViolation[] = []
  let checkedFiles = 0
  for (const rel of CANDIDATES) {
    if (!hasRepoFile(rootDir, rel)) {
      continue
    }
    checkedFiles += 1
    violations.push(
      ...checkMarkdownlintConfigText(
        rel,
        readTextCached(rootDir, rel),
        rootDir,
      ),
    )
  }
  return { ok: violations.length === 0, checkedFiles, violations }
}

export function runCheckMarkdownlintConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkMarkdownlintConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Markdownlint config check passed (${summary.checkedFiles} file(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Enforce markdownlint config hygiene (defaults, MD033 HTML allowlist, MD041, customRules paths)',
  help: 'Usage: node check-markdownlint-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckMarkdownlintConfigCli, meta)
}
