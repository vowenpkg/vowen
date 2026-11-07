#!/usr/bin/env node
/*
 * @file Assertion: every tracked publish-bundle manifest stores its template
 *   revision as a bare, lowercase 40-hex git SHA. The release manifest is the
 *   durable provenance surface. Mutable aliases are resolved before release
 *   metadata is written and never appear as templateSha.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { getScriptLogger } from '../process/script-output.mts'

const logger = getScriptLogger()
const CANONICAL_SHA_RE = /^[0-9a-f]{40}$/

export interface ReleasePinFinding {
  readonly field: string
  readonly reason: string
  readonly value: string
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function classifyManifestTemplateSha(
  label: string,
  manifest: unknown,
): ReleasePinFinding[] {
  if (!isPlainObject(manifest)) {
    return []
  }
  const value = manifest['templateSha']
  if (typeof value !== 'string' || CANONICAL_SHA_RE.test(value)) {
    return []
  }
  return [
    {
      field: `${label}.templateSha`,
      reason: 'persisted templateSha is not a bare lowercase 40-hex git SHA',
      value,
    },
  ]
}

function readJson(absPath: string): unknown {
  try {
    return JSON.parse(readFileSync(absPath, 'utf8'))
  } catch {
    return undefined
  }
}

async function trackedManifestPaths(): Promise<string[]> {
  try {
    const result = (await spawn(
      'git',
      ['ls-files', '*publish-bundle-manifest.json'],
      {
        cwd: REPO_ROOT,
        stdio: 'pipe',
        stdioString: true,
      },
    )) as { stdout?: string | undefined }
    return String(result.stdout ?? '')
      .split(/\r?\n/u)
      .filter(Boolean)
  } catch {
    return []
  }
}

export async function main(): Promise<void> {
  const findings: ReleasePinFinding[] = []
  for (const rel of await trackedManifestPaths()) {
    findings.push(
      ...classifyManifestTemplateSha(rel, readJson(path.join(REPO_ROOT, rel))),
    )
  }

  if (findings.length === 0) {
    debugNs(
      'keel:check',
      'release-pins-are-canonical: every tracked release manifest carries a canonical template revision.',
    )
    return
  }
  logger.error(
    `release-pins-are-canonical: ${findings.length} non-canonical release manifest value(s):`,
  )
  for (let i = 0, { length } = findings; i < length; i += 1) {
    const finding = findings[i]!
    logger.error(`  ${finding.field} = ${JSON.stringify(finding.value)}`)
    logger.error(`    ${finding.reason}`)
  }
  logger.error(
    '  What:  a release manifest persisted a non-canonical template revision.\n' +
      '  Wanted: templateSha = a bare lowercase 40-hex git SHA.\n' +
      '  Fix:   regenerate the release manifest from a committed template revision.',
  )
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe: 'check that release manifests store canonical template revisions',
  help: 'Usage: node scripts/vowen/check/release-pins-are-canonical.mts',
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
