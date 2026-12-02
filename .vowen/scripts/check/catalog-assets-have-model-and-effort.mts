#!/usr/bin/env node
/**
 * @file Cost-routing gate: every vowen catalog skill (`SKILL.md`) and agent
 *   (`*.md`) must explicitly pin BOTH `model:` and a paired `effort:` in its
 *   YAML frontmatter so no skill or agent silently inherits the session's
 *   default model (typically Opus 5) or default effort.
 *   Canonical family pairing:
 *
 *   - `haiku` / `claude-haiku-*` -> `effort: low`
 *   - `sonnet` / `claude-sonnet-*` -> `effort: medium`
 *   - `opus` / `claude-opus-*` -> `effort: high`
 *   - `nano` / sub-floor models -> `effort: low` Usage: node
 *     .vowen/scripts/check/catalog-assets-have-model-and-effort.mts [--quiet]
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  KNOWN_MODELS,
  SUB_FLOOR_MODELS,
  TIER_ALIASES,
} from '../lib/known-models.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { debugNs } from './debug.mts'
import {
  extractFrontmatter,
  frontmatterValue,
} from './skills-are-well-formed.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export const VALID_EFFORTS: ReadonlySet<string> = new Set([
  'high',
  'low',
  'max',
  'medium',
  'xhigh',
])

export interface ModelEffortViolation {
  readonly file: string
  readonly reason: string
}

const SUB_FLOOR_MODEL_IDS: ReadonlySet<string> = new Set(
  Object.values(SUB_FLOOR_MODELS).map(id => id.toLowerCase()),
)

/**
 * Canonical effort expected for a model id or tier alias, or undefined when the
 * model is not part of a known Claude/sub-floor family.
 */
export function expectedEffortForModel(model: string): string | undefined {
  const lower = model.toLowerCase()
  if (
    lower === 'nano' ||
    lower === 'haiku' ||
    /claude-haiku-/.test(lower) ||
    SUB_FLOOR_MODEL_IDS.has(lower)
  ) {
    return 'low'
  }
  if (lower === 'sonnet' || /claude-sonnet-/.test(lower)) {
    return 'medium'
  }
  if (lower === 'opus' || /claude-opus-/.test(lower)) {
    return 'high'
  }
  return undefined
}

export function isCanonicalModelValue(model: string): boolean {
  return KNOWN_MODELS.has(model) || TIER_ALIASES.has(model)
}

/**
 * Validate `model:` and paired `effort:` on one skill or agent markdown file.
 */
export function checkAssetModelAndEffort(
  relFile: string,
  source: string,
): ModelEffortViolation[] {
  const fm = extractFrontmatter(source)
  if (fm === undefined) {
    return [{ file: relFile, reason: 'missing YAML frontmatter' }]
  }
  const violations: ModelEffortViolation[] = []
  const model = frontmatterValue(fm, 'model')
  const effort = frontmatterValue(fm, 'effort')
  if (!model) {
    violations.push({
      file: relFile,
      reason:
        'missing `model:` — unpinned skills/agents silently inherit the session default (often Opus 5)',
    })
  } else if (!isCanonicalModelValue(model)) {
    violations.push({
      file: relFile,
      reason: `model '${model}' is not a canonical model id or tier alias`,
    })
  }
  if (!effort) {
    violations.push({
      file: relFile,
      reason:
        'missing `effort:` — pin effort alongside model (haiku->low, sonnet->medium, opus->high)',
    })
  } else if (!VALID_EFFORTS.has(effort)) {
    violations.push({
      file: relFile,
      reason: `effort '${effort}' is invalid (expected low/medium/high/xhigh/max)`,
    })
  } else if (model) {
    const expected = expectedEffortForModel(model)
    if (expected && effort !== expected) {
      violations.push({
        file: relFile,
        reason: `model '${model}' paired with effort '${effort}' (expected '${expected}')`,
      })
    }
  }
  return violations
}

function collectSkillFiles(repoRoot: string, relDir: string): string[] {
  const absDir = path.join(repoRoot, relDir)
  if (!existsSync(absDir)) {
    return []
  }
  const out: string[] = []
  const entries = readdirSync(absDir, { withFileTypes: true }).toSorted(
    (a, b) => a.name.localeCompare(b.name),
  )
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    if (
      !entry.isDirectory() ||
      entry.name === 'shared' ||
      entry.name === '_shared' ||
      entry.name.startsWith('.')
    ) {
      continue
    }
    const rel = path.posix.join(relDir, entry.name, 'SKILL.md')
    if (existsSync(path.join(repoRoot, rel))) {
      out.push(rel)
    }
  }
  return out
}

function collectAgentFiles(repoRoot: string, relDir: string): string[] {
  const absDir = path.join(repoRoot, relDir)
  if (!existsSync(absDir)) {
    return []
  }
  return readdirSync(absDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
    .map(entry => path.posix.join(relDir, entry.name))
    .toSorted()
}

export function scanCatalogModelAndEffort(repoRoot = REPO_ROOT): {
  checked: number
  violations: ModelEffortViolation[]
} {
  const targets = [
    ...collectSkillFiles(repoRoot, 'packages/ai/catalog/skills/vowen'),
    ...collectSkillFiles(repoRoot, '.claude/skills/vowen'),
    ...collectAgentFiles(repoRoot, 'packages/ai/catalog/agents/vowen'),
    ...collectAgentFiles(repoRoot, '.claude/agents/vowen'),
  ]
  const violations: ModelEffortViolation[] = []
  for (let i = 0, { length } = targets; i < length; i += 1) {
    const rel = targets[i]!
    const source = readFileSync(path.join(repoRoot, rel), 'utf8')
    violations.push(...checkAssetModelAndEffort(rel, source))
  }
  return { checked: targets.length, violations }
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')
  const { checked, violations } = scanCatalogModelAndEffort(REPO_ROOT)
  if (violations.length > 0) {
    logger.error(
      `Catalog skills/agents missing paired model: + effort: (${violations.length}):`,
    )
    for (let i = 0, { length } = violations; i < length; i += 1) {
      const v = violations[i]!
      logger.error(`  ${v.file} — ${v.reason}`)
    }
    process.exitCode = 1
    return
  }
  if (!quiet) {
    debugNs(
      'vowen:check',
      `Every catalog skill and agent (${checked}) declares canonical paired model: and effort:.`,
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'enforces paired canonical model: and effort: frontmatter on every catalog skill and agent',
  help: `Usage: node .vowen/scripts/check/catalog-assets-have-model-and-effort.mts [--quiet]`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
