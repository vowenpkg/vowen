#!/usr/bin/env node
/**
 * @file Enforce JSON Schema file integrity across `.config/` and `settings/`
 *   `*.schema.json` files: valid JSON object, non-empty schema definition, and
 *   HTTPS `$schema` meta-schema URI.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface SchemaFileViolation {
  file: string
  rule:
    | 'schema-invalid-json'
    | 'schema-empty-definition'
    | 'schema-plaintext-meta-uri'
  message: string
}

export interface SchemaFilesSummary {
  ok: boolean
  checkedSchemas: number
  violations: SchemaFileViolation[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function checkSchemaFileText(
  relPath: string,
  rawText: string,
): SchemaFileViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        file: relPath,
        rule: 'schema-invalid-json',
        message: `Invalid JSON in "${relPath}": ${String(error)}`,
      },
    ]
  }
  if (!isRecord(parsed)) {
    return [
      {
        file: relPath,
        rule: 'schema-invalid-json',
        message: `"${relPath}" root must be a JSON object.`,
      },
    ]
  }
  const violations: SchemaFileViolation[] = []
  const metaSchema =
    typeof parsed['$schema'] === 'string' ? parsed['$schema'].trim() : ''
  if (metaSchema && /^http:\/\//iu.test(metaSchema)) {
    violations.push({
      file: relPath,
      rule: 'schema-plaintext-meta-uri',
      message: `Schema "${relPath}" uses plaintext http:// $schema URI "${metaSchema}"; use https://.`,
    })
  }
  const hasDefinition =
    parsed['type'] !== undefined ||
    parsed['properties'] !== undefined ||
    parsed['$defs'] !== undefined ||
    parsed['definitions'] !== undefined ||
    parsed['oneOf'] !== undefined ||
    parsed['anyOf'] !== undefined
  if (!hasDefinition) {
    violations.push({
      file: relPath,
      rule: 'schema-empty-definition',
      message: `Schema "${relPath}" defines no type, properties, $defs, oneOf, or anyOf.`,
    })
  }
  return violations
}

export function checkSchemaFiles(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = ['.config', 'settings'],
): SchemaFilesSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const files: string[] = []
  for (const relRoot of relRoots) {
    const absRoot = path.resolve(rootDir, relRoot)
    if (!index && !existsSync(absRoot)) {
      continue
    }
    collectFiles(
      rootDir,
      absRoot,
      rel => rel.endsWith('.schema.json'),
      files,
      true,
    )
  }
  const unique = [...new Set(index ? files : files.map(toPosix))].toSorted()
  const cleanScope = openCleanBlobScope(rootDir, index, 'schema-files')
  const violations: SchemaFileViolation[] = []
  for (const relFile of unique) {
    if (cleanScope?.isClean(relFile)) {
      continue
    }
    const hits = checkSchemaFileText(relFile, readTextCached(rootDir, relFile))
    if (hits.length === 0) {
      cleanScope?.markClean(relFile)
    } else {
      violations.push(...hits)
    }
  }
  cleanScope?.flush()
  return {
    ok: violations.length === 0,
    checkedSchemas: unique.length,
    violations,
  }
}

export function runCheckSchemaFilesCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkSchemaFiles(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Schema files check passed (${summary.checkedSchemas} schema(s) verified).`,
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
    'Validate .config/ and settings/ *.schema.json files are valid non-empty JSON Schemas with HTTPS $schema URIs',
  help: 'Usage: node check-schema-files.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckSchemaFilesCli, meta)
}
