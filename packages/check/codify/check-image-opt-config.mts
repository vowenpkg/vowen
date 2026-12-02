#!/usr/bin/env node
/**
 * @file Enforce `.config/image-optimization.json` hygiene when present:
 *
 *   - Valid JSON object.
 *   - Referenced local `$schema` path must exist.
 *   - `ignores` must be an array of non-empty scoped paths (no blanket `*` or
 *     `**` wildcard disabling optimization across the entire repo).
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface ImageOptViolation {
  rule:
    | 'image-opt-invalid-json'
    | 'image-opt-missing-schema'
    | 'image-opt-invalid-ignores'
    | 'image-opt-blanket-ignore'
  message: string
}

export interface ImageOptSummary {
  ok: boolean
  present: boolean
  violations: ImageOptViolation[]
}

const BLANKET_IGNORE_RE = /^\*{1,2}(?:\/\*{1,2})?$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function checkImageOptText(
  rawText: string,
  configDir: string,
): ImageOptViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        rule: 'image-opt-invalid-json',
        message: `Invalid JSON: ${String(error)}`,
      },
    ]
  }
  if (!isRecord(parsed)) {
    return [
      {
        rule: 'image-opt-invalid-json',
        message: '.config/image-optimization.json root must be a JSON object.',
      },
    ]
  }
  const violations: ImageOptViolation[] = []
  const schemaRef =
    typeof parsed['$schema'] === 'string' ? parsed['$schema'].trim() : ''
  if (
    schemaRef &&
    !schemaRef.startsWith('https://') &&
    !existsSync(path.resolve(configDir, schemaRef))
  ) {
    violations.push({
      rule: 'image-opt-missing-schema',
      message: `Referenced local $schema "${schemaRef}" does not exist.`,
    })
  }
  if (parsed['ignores'] !== undefined) {
    if (!Array.isArray(parsed['ignores'])) {
      violations.push({
        rule: 'image-opt-invalid-ignores',
        message: '"ignores" must be an array of string patterns.',
      })
    } else {
      for (const item of parsed['ignores']) {
        const pattern = typeof item === 'string' ? item.trim() : ''
        if (!pattern) {
          violations.push({
            rule: 'image-opt-invalid-ignores',
            message: '"ignores" contains an empty or non-string entry.',
          })
        } else if (BLANKET_IGNORE_RE.test(pattern)) {
          violations.push({
            rule: 'image-opt-blanket-ignore',
            message: `Blanket ignore pattern "${pattern}" disables image optimization globally.`,
          })
        }
      }
    }
  }
  return violations
}

export function checkImageOptConfig(rootDir = REPO_ROOT): ImageOptSummary {
  const relPath = '.config/image-optimization.json'
  if (!hasRepoFile(rootDir, relPath)) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkImageOptText(
    readTextCached(rootDir, relPath),
    path.dirname(path.resolve(rootDir, relPath)),
  )
  return {
    ok: violations.length === 0,
    present: true,
    violations,
  }
}

export function runCheckImageOptConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkImageOptConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? 'Image optimization config check passed.'
        : 'Image optimization config check passed (no .config/image-optimization.json present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(
        `FAIL [${v.rule}] .config/image-optimization.json: ${v.message}`,
      )
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate .config/image-optimization.json schema reference and scoped ignore patterns',
  help: 'Usage: node check-image-opt-config.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckImageOptConfigCli, meta)
}
