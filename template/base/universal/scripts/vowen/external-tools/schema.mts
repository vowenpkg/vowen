#!/usr/bin/env node
import { sharedNodeModulesBinOxfmtPath } from '../paths/util.mts'
import { sharedConfigKeelOxfmtrcJsonPath } from '../paths/util.mts'
// Generator + drift gate for the canonical JSON Schema published from the keel's
// TypeBox external-tools schema. The TypeBox schema in
// scripts/vowen/lib/external-tools-schema.mts is the single source of truth (it
// drives the runtime validator check/external-tools-are-valid.mts); this emits
// the JSON-Schema artifact every external-tools.json references via `$schema`,
// hosted canonically in KEEL, not a member repo, so editors/IDEs resolve one
// schema. Regenerate on a schema change; --check fails on drift.
//
// Usage:
//   node scripts/vowen/external-tools/schema.mts          (re)write the file
//   node scripts/vowen/external-tools/schema.mts --check  exit 1 on drift

import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { getScriptLogger } from '../process/script-output.mts'
// Generator main() is sync (writeThroughMirrorLock); the in-place oxfmt pass
// below must run before main returns.
// oxlint-disable-next-line keel/prefer-async-spawn -- generator main()
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { ToolsConfig } from '../lib/external-tools-schema.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// Canonical keel-hosted URL every external-tools.json points its `$schema`
// at. Raw GitHub on the default branch so editor schema resolution works without
// a publish step.
export const SCHEMA_ID =
  'https://raw.githubusercontent.com/example-org/wheelhouse/main/scripts/fleet/build/infra/lib/external-tools-schema.json'

// Template-first: the generated schema lives in template/base/universal/ (the
// scripts/vowen dir mirror propagates it to the live tree + every member).
// Writing the live mirror directly would drift it from the template and the
// next cascade would revert the regenerated output.
const SCHEMA_PATH = path.join(
  REPO_ROOT,
  'template',
  'base',
  'universal',
  'scripts',
  'keel',
  'build',
  'infra',
  'lib',
  'external-tools-schema.json',
)

/**
 * Build the JSON-Schema document from the TypeBox ToolsConfig. TypeBox schemas
 * are already JSON-Schema-shaped; JSON-round-tripping drops the TypeBox Symbol
 * metadata, leaving a plain `{ type, properties, required, additionalProperties
 * }` object. A meta `$schema` + self `$id` + title/description make it a
 * standalone, editor-resolvable document.
 */
export function buildExternalToolsSchema(): Record<string, unknown> {
  const body = JSON.parse(JSON.stringify(ToolsConfig)) as Record<
    string,
    unknown
  >
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: SCHEMA_ID,
    title: 'Keel external-tools data file',
    description:
      'Schema for every external-tools.json across the keel (build/release tools, security-hook tools). Generated from scripts/vowen/lib/external-tools-schema.mts — edit that TypeBox source, then regenerate with scripts/vowen/external-tools/schema.mts.',
    ...body,
  }
}

export function serializeSchema(schema: Record<string, unknown>): string {
  return `${JSON.stringify(schema, null, 2)}\n`
}

export function main(): void {
  const generated = buildExternalToolsSchema()
  if (process.argv.includes('--check')) {
    let current: unknown
    try {
      current = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'))
    } catch (e) {
      logger.fail(
        `[external-tools-schema] cannot read/parse ${path.relative(REPO_ROOT, SCHEMA_PATH)}: ${String(e)}`,
      )
      process.exitCode = 1
      return
    }
    // Compare parsed content, robust to formatter differences.
    if (JSON.stringify(current) !== JSON.stringify(generated)) {
      logger.fail(
        [
          `[external-tools-schema] ${path.relative(REPO_ROOT, SCHEMA_PATH)} is stale.`,
          'It is generated from the TypeBox source scripts/vowen/lib/external-tools-schema.mts.',
          'Regenerate: node scripts/vowen/external-tools/schema.mts',
        ].join('\n'),
      )
      process.exitCode = 1
      return
    }
    logger.success(
      `[external-tools-schema] ${path.relative(REPO_ROOT, SCHEMA_PATH)} is current.`,
    )
    return
  }
  writeThroughMirrorLock(SCHEMA_PATH, serializeSchema(generated))
  // JSON.stringify always multi-lines arrays; oxfmt inlines the short ones.
  // Format in place so a regenerate yields gate-clean output (the --check above
  // compares parsed content, so formatting is never read as drift).
  spawnSync(
    sharedNodeModulesBinOxfmtPath(REPO_ROOT),
    ['-c', sharedConfigKeelOxfmtrcJsonPath(REPO_ROOT), SCHEMA_PATH],
    { stdio: 'ignore' },
  )
  logger.success(`Wrote ${path.relative(REPO_ROOT, SCHEMA_PATH)}.`)
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'generate the canonical external-tools JSON Schema from its TypeBox source',
  help: `Usage: node scripts/vowen/external-tools/schema.mts [flags]
  --check  exit 1 on drift instead of writing`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
