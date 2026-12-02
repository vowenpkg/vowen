#!/usr/bin/env node
/**
 * @file Compile or verify the Vowen config JSON Schema validator
 *   (`src/vowen/config.validator.mts` + `.d.mts`/`.d.ts`).
 */

import { spawnSync } from 'node:child_process'
import { copyFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { REPO_ROOT } from '../../.vowen/scripts/paths.mts'
import { isMainModule } from '../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../.vowen/scripts/process/main/run.mts'

export const CONFIG_SCHEMA_REL = 'src/vowen/config.schema.json'
export const CONFIG_VALIDATOR_REL = 'src/vowen/config.validator.mts'
export const CONFIG_VALIDATOR_DTS_REL = 'src/vowen/config.validator.d.ts'
export const CONFIG_VALIDATOR_DMTS_REL = 'src/vowen/config.validator.d.mts'

export interface ConfigSchemaResult {
  readonly ok: boolean
  readonly mode: 'build' | 'verify'
  readonly schemaFile: string
  readonly moduleFile: string
  readonly report?: string | undefined
  readonly error?: string | undefined
}

export async function verifyConfigSchema(
  rootDir = REPO_ROOT,
): Promise<ConfigSchemaResult> {
  const schemaPath = path.resolve(rootDir, CONFIG_SCHEMA_REL)
  const modulePath = path.resolve(rootDir, CONFIG_VALIDATOR_REL)
  const { verify } = (await import('ata-validator/build')) as {
    verify: {
      verifyOne: (opts: {
        schemaFile: string
        moduleFile: string
        schema: unknown
        generate: number
      }) => Promise<{
        missing?: boolean
        stale?: boolean
        error?: unknown
      }>
      renderReport: (reports: unknown[]) => string
      ok: (report: unknown) => boolean
    }
  }
  const schema: unknown = JSON.parse(readFileSync(schemaPath, 'utf8'))
  const report = await verify.verifyOne({
    schemaFile: schemaPath,
    moduleFile: modulePath,
    schema,
    generate: 1000,
  })
  const rendered = verify.renderReport([report])
  const ok =
    !report.missing && !report.stale && !report.error && verify.ok(report)
  return {
    ok,
    mode: 'verify',
    schemaFile: CONFIG_SCHEMA_REL,
    moduleFile: CONFIG_VALIDATOR_REL,
    report: rendered,
  }
}

export function buildConfigSchema(rootDir = REPO_ROOT): ConfigSchemaResult {
  const binDir = path.resolve(rootDir, 'node_modules/.bin')
  const ataBin = path.join(binDir, 'ata')
  const oxfmtBin = path.join(binDir, 'oxfmt')
  const compileRes = spawnSync(
    ataBin,
    [
      'compile',
      CONFIG_SCHEMA_REL,
      '--output',
      CONFIG_VALIDATOR_REL,
      '--name',
      'VowenConfig',
      '--strict-schema',
      '--no-source',
    ],
    { cwd: rootDir, encoding: 'utf8' },
  )
  if (compileRes.status !== 0) {
    return {
      ok: false,
      mode: 'build',
      schemaFile: CONFIG_SCHEMA_REL,
      moduleFile: CONFIG_VALIDATOR_REL,
      error: (
        compileRes.stderr ||
        compileRes.stdout ||
        'ata compile failed'
      ).trim(),
    }
  }
  copyFileSync(
    path.resolve(rootDir, CONFIG_VALIDATOR_DTS_REL),
    path.resolve(rootDir, CONFIG_VALIDATOR_DMTS_REL),
  )
  const fmtRes = spawnSync(
    oxfmtBin,
    [CONFIG_VALIDATOR_REL, CONFIG_VALIDATOR_DMTS_REL, CONFIG_VALIDATOR_DTS_REL],
    { cwd: rootDir, encoding: 'utf8' },
  )
  if (fmtRes.status !== 0) {
    return {
      ok: false,
      mode: 'build',
      schemaFile: CONFIG_SCHEMA_REL,
      moduleFile: CONFIG_VALIDATOR_REL,
      error: (fmtRes.stderr || fmtRes.stdout || 'oxfmt failed').trim(),
    }
  }
  return {
    ok: true,
    mode: 'build',
    schemaFile: CONFIG_SCHEMA_REL,
    moduleFile: CONFIG_VALIDATOR_REL,
  }
}

export async function runConfigSchemaCli(
  args: readonly string[] = process.argv.slice(2),
  rootDir = REPO_ROOT,
): Promise<number> {
  const verifyMode = args.includes('--verify')
  const jsonMode = args.includes('--json')
  const result = verifyMode
    ? await verifyConfigSchema(rootDir)
    : buildConfigSchema(rootDir)
  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2))
  } else if (result.report) {
    console.log(result.report)
  } else if (result.ok) {
    console.log(
      `Built config schema validator (${result.moduleFile}) from ${result.schemaFile}.`,
    )
  } else {
    console.error(result.error ?? 'Config schema build failed.')
  }
  return result.ok ? 0 : 1
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Compile or verify the Vowen config JSON Schema validator (config.validator.mts)',
  help: 'Usage: node scripts/build/config-schema.mts [--verify] [--json]',
  json: 'native',
  intents: [
    'build config schema validator',
    'verify config schema validator',
    'compile vowen config schema',
  ],
}

if (isMainModule(import.meta.url)) {
  runMain(() => runConfigSchemaCli(process.argv.slice(2)), SCRIPT_META)
}
