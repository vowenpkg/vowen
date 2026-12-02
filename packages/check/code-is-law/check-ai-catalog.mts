#!/usr/bin/env node
/**
 * @file Enforce `packages/ai/catalog/manifest.json` integrity when present:
 *   - Valid JSON object with positive integer `schemaVersion` and `assets`
 *     array.
 *   - Every asset must declare a unique non-empty `id`, a recognized `kind`,
 *     a non-empty `source`, and an explicit opt-in/disabled `installState`
 *     (never silent auto-install).
 */

import { existsSync } from 'node:fs'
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
          message: 'AI catalog manifest must be an object with an "assets" array.',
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
      message: 'AI catalog manifest must declare a positive integer schemaVersion.',
    })
  }
  const seen = new Set<string>()
  let checkedAssets = 0
  for (let index = 0; index < parsed['assets'].length; index += 1) {
    const asset = parsed['assets'][index]
    if (!isRecord(asset)) {
      violations.push({
        rule: 'ai-catalog-invalid-asset',
        target: `assets[${index}]`,
        message: `Asset entry at index ${index} must be an object.`,
      })
      continue
    }
    checkedAssets += 1
    const id = typeof asset['id'] === 'string' ? asset['id'].trim() : ''
    const kind = typeof asset['kind'] === 'string' ? asset['kind'].trim() : ''
    const source =
      typeof asset['source'] === 'string' ? asset['source'].trim() : ''
    const state =
      typeof asset['installState'] === 'string'
        ? asset['installState'].trim()
        : ''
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
  }
  return { checkedAssets, violations }
}

const AI_CATALOG_REL = 'packages/ai/catalog/manifest.json'

export function checkAiCatalog(rootDir = REPO_ROOT): AiCatalogSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const exists = index
    ? index.fileSet.has(AI_CATALOG_REL)
    : existsSync(path.resolve(rootDir, AI_CATALOG_REL))
  if (!exists) {
    return { ok: true, present: false, checkedAssets: 0, violations: [] }
  }
  const cleanScope = openCleanBlobScope(rootDir, index, 'ai-catalog')
  if (cleanScope?.isClean(AI_CATALOG_REL)) {
    return { ok: true, present: true, checkedAssets: 0, violations: [] }
  }
  const { checkedAssets, violations } = checkAiCatalogText(
    readTextCached(rootDir, AI_CATALOG_REL),
  )
  if (violations.length === 0) {
    cleanScope?.markClean(AI_CATALOG_REL)
    cleanScope?.flush()
  }
  return {
    ok: violations.length === 0,
    present: true,
    checkedAssets,
    violations,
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
