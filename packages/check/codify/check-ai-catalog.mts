#!/usr/bin/env node
/**
 * @file Enforce `packages/ai/catalog/manifest.json` integrity when present:
 *
 *   - Valid JSON object with positive integer `schemaVersion` and `assets` array.
 *   - Every asset must declare a unique non-empty `id`, a recognized `kind`, a
 *     non-empty `source`, and an explicit opt-in/disabled `installState` (never
 *     silent auto-install).
 */

import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { getActiveRepoFileIndex, readTextCached } from './shared.mts'

export interface AiCatalogViolation {
  rule:
    | 'ai-catalog-invalid-json'
    | 'ai-catalog-invalid-schema'
    | 'ai-catalog-duplicate-id'
    | 'ai-catalog-invalid-asset'
    | 'ai-catalog-unsafe-install-state'
    | 'ai-catalog-missing-model'
    | 'ai-catalog-missing-effort'
    | 'ai-catalog-mismatched-effort'
  target: string
  message: string
}

export interface AiCatalogSummary {
  ok: boolean
  present: boolean
  checkedAssets: number
  violations: AiCatalogViolation[]
}

const VALID_KINDS = new Set([
  'agent',
  'agent-guidance',
  'command',
  'guidance',
  'hook',
  'hook-support',
  'rule',
  'skill',
  'skill-support',
  'workflow',
])
const SAFE_INSTALL_STATES = new Set(['disabled', 'opt-in', 'manual'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function validateCatalogAsset(
  asset: unknown,
  index: number,
  seen: Set<string>,
  violations: AiCatalogViolation[],
): boolean {
  if (!isRecord(asset)) {
    violations.push({
      rule: 'ai-catalog-invalid-asset',
      target: `assets[${index}]`,
      message: `Asset entry at index ${index} must be an object.`,
    })
    return false
  }
  const id = trimmedString(asset['id'])
  const kind = trimmedString(asset['kind'])
  const source = trimmedString(asset['source'])
  const state = trimmedString(asset['installState'])
  if (!id || !VALID_KINDS.has(kind) || !source) {
    violations.push({
      rule: 'ai-catalog-invalid-asset',
      target: id || `assets[${index}]`,
      message: `Asset "${id || index}" must declare valid id, kind, and source.`,
    })
  } else if (seen.has(id)) {
    violations.push({
      rule: 'ai-catalog-duplicate-id',
      target: id,
      message: `Duplicate AI catalog asset id "${id}".`,
    })
  } else {
    seen.add(id)
  }
  if (state && !SAFE_INSTALL_STATES.has(state)) {
    violations.push({
      rule: 'ai-catalog-unsafe-install-state',
      target: id || `assets[${index}]`,
      message: `Asset "${id || index}" has unsafe installState "${state}"; require disabled/opt-in/manual.`,
    })
  }
  return true
}

export function checkAiCatalogText(rawText: string): {
  checkedAssets: number
  violations: AiCatalogViolation[]
} {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return {
      checkedAssets: 0,
      violations: [
        {
          rule: 'ai-catalog-invalid-json',
          target: 'packages/ai/catalog/manifest.json',
          message: `Invalid JSON: ${String(error)}`,
        },
      ],
    }
  }
  if (!isRecord(parsed) || !Array.isArray(parsed['assets'])) {
    return {
      checkedAssets: 0,
      violations: [
        {
          rule: 'ai-catalog-invalid-schema',
          target: 'packages/ai/catalog/manifest.json',
          message:
            'AI catalog manifest must be an object with an "assets" array.',
        },
      ],
    }
  }
  const violations: AiCatalogViolation[] = []
  const sv = parsed['schemaVersion']
  if (typeof sv !== 'number' || !Number.isInteger(sv) || sv < 1) {
    violations.push({
      rule: 'ai-catalog-invalid-schema',
      target: 'schemaVersion',
      message:
        'AI catalog manifest must declare a positive integer schemaVersion.',
    })
  }
  const seen = new Set<string>()
  let checkedAssets = 0
  for (let index = 0; index < parsed['assets'].length; index += 1) {
    if (
      validateCatalogAsset(parsed['assets'][index], index, seen, violations)
    ) {
      checkedAssets += 1
    }
  }
  return { checkedAssets, violations }
}

const AI_CATALOG_REL = 'packages/ai/catalog/manifest.json'
const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max'])

const SUB_FLOOR_CATALOG_MODELS = new Set([
  'accounts/fireworks/models/deepseek-v4-flash',
  'gpt-6-luna',
  'hf:zai-org/glm-4.7-flash',
])

function expectedEffortForCatalogModel(model: string): string | undefined {
  const lower = model.toLowerCase()
  if (
    lower === 'nano' ||
    lower === 'haiku' ||
    /claude-haiku-/.test(lower) ||
    SUB_FLOOR_CATALOG_MODELS.has(lower)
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

function readFrontmatterField(fm: string, key: string): string | undefined {
  const m = new RegExp(`^${key}:[ \\t]*(.+?)\\s*$`, 'm').exec(fm)
  if (!m) {
    return undefined
  }
  return m[1]!.replace(/^['"]|['"]$/g, '').trim()
}

export function checkCatalogFrontmatterModelEffort(
  relPath: string,
  markdown: string,
): AiCatalogViolation[] {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(markdown)
  if (!match?.[1]) {
    return [
      {
        rule: 'ai-catalog-missing-model',
        target: relPath,
        message: `Catalog asset "${relPath}" is missing frontmatter \`model:\` (unpinned assets silently inherit Opus 5).`,
      },
      {
        rule: 'ai-catalog-missing-effort',
        target: relPath,
        message: `Catalog asset "${relPath}" is missing valid frontmatter \`effort:\` (low/medium/high/xhigh/max).`,
      },
    ]
  }
  const fm = match[1]
  const model = readFrontmatterField(fm, 'model')
  const effort = readFrontmatterField(fm, 'effort')
  const violations: AiCatalogViolation[] = []
  if (!model) {
    violations.push({
      rule: 'ai-catalog-missing-model',
      target: relPath,
      message: `Catalog asset "${relPath}" is missing frontmatter \`model:\` (unpinned assets silently inherit Opus 5).`,
    })
  }
  if (!effort || !VALID_EFFORTS.has(effort)) {
    violations.push({
      rule: 'ai-catalog-missing-effort',
      target: relPath,
      message: `Catalog asset "${relPath}" is missing valid frontmatter \`effort:\` (low/medium/high/xhigh/max).`,
    })
  } else if (model) {
    const expected = expectedEffortForCatalogModel(model)
    if (expected && effort !== expected) {
      violations.push({
        rule: 'ai-catalog-mismatched-effort',
        target: relPath,
        message: `Catalog asset "${relPath}" pairs model "${model}" with effort "${effort}" (expected "${expected}").`,
      })
    }
  }
  return violations
}

function checkCatalogSkillAndAgentFrontmatter(
  rootDir: string,
): AiCatalogViolation[] {
  const violations: AiCatalogViolation[] = []
  const skillsDir = path.resolve(rootDir, 'packages/ai/catalog/skills/vowen')
  if (existsSync(skillsDir)) {
    const dirs = readdirSync(skillsDir, { withFileTypes: true }).toSorted(
      (a, b) => a.name.localeCompare(b.name),
    )
    for (const d of dirs) {
      if (
        !d.isDirectory() ||
        d.name === 'shared' ||
        d.name === '_shared' ||
        d.name.startsWith('.')
      ) {
        continue
      }
      const rel = `packages/ai/catalog/skills/vowen/${d.name}/SKILL.md`
      if (existsSync(path.resolve(rootDir, rel))) {
        violations.push(
          ...checkCatalogFrontmatterModelEffort(
            rel,
            readTextCached(rootDir, rel),
          ),
        )
      }
    }
  }
  const agentsDir = path.resolve(rootDir, 'packages/ai/catalog/agents/vowen')
  if (existsSync(agentsDir)) {
    const files = readdirSync(agentsDir, { withFileTypes: true }).toSorted(
      (a, b) => a.name.localeCompare(b.name),
    )
    for (const f of files) {
      if (!f.isFile() || !f.name.endsWith('.md')) {
        continue
      }
      const rel = `packages/ai/catalog/agents/vowen/${f.name}`
      violations.push(
        ...checkCatalogFrontmatterModelEffort(
          rel,
          readTextCached(rootDir, rel),
        ),
      )
    }
  }
  return violations
}

export function checkAiCatalog(rootDir = REPO_ROOT): AiCatalogSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const exists = index
    ? index.fileSet.has(AI_CATALOG_REL)
    : existsSync(path.resolve(rootDir, AI_CATALOG_REL))
  if (!exists) {
    return { ok: true, present: false, checkedAssets: 0, violations: [] }
  }
  const frontmatterViolations = checkCatalogSkillAndAgentFrontmatter(rootDir)
  const cleanScope = openCleanBlobScope(rootDir, index, 'ai-catalog')
  if (
    cleanScope?.isClean(AI_CATALOG_REL) &&
    frontmatterViolations.length === 0
  ) {
    return { ok: true, present: true, checkedAssets: 0, violations: [] }
  }
  const { checkedAssets, violations } = checkAiCatalogText(
    readTextCached(rootDir, AI_CATALOG_REL),
  )
  const allViolations = [...violations, ...frontmatterViolations]
  if (allViolations.length === 0) {
    cleanScope?.markClean(AI_CATALOG_REL)
    cleanScope?.flush()
  }
  return {
    ok: allViolations.length === 0,
    present: true,
    checkedAssets,
    violations: allViolations,
  }
}

export function runCheckAiCatalogCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkAiCatalog(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? `AI catalog check passed (${summary.checkedAssets} asset(s) verified).`
        : 'AI catalog check passed (no packages/ai/catalog/manifest.json present).',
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
    'Validate packages/ai/catalog/manifest.json schemaVersion, unique asset IDs, valid kinds, and safe installState',
  help: 'Usage: node check-ai-catalog.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckAiCatalogCli, meta)
}
