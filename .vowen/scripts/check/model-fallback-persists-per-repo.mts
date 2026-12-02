#!/usr/bin/env node
/*
 * @file Vowen check - model-fallback persists routing PER-REPO, never to the
 *   machine-global `~/.claude/settings.json`.
 *
 *   A routing session that writes the machine-shared file lets every OTHER
 *   repo read the base URL as an auth source that disables its connectors.
 *   Routing lands in the repo-local settings.local.json instead. This gate
 *   locks it in: `runFallbackOnce` resolves its target from
 *   `repoSettingsLocalPath`, and the hook never references the machine-global
 *   `~/.claude/settings.json` at all.
 *
 *   Usage: node .vowen/scripts/check/model-fallback-persists-per-repo.mts
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const MODEL_FALLBACK_RELATIVE_PATH =
  '.claude/hooks/vowen/model-fallback/index.mts'

export interface CheckResult {
  readonly message: string
  readonly name: string
  readonly passed: boolean
}

/**
 * The model-fallback source. The vowen authors it under
 * `template/base/universal` and mirrors it out, so the template is the
 * canonical read when it exists; a member repo carries only the mirror. Reading
 * the template first keeps this gate on the committed source rather than a
 * gitignored local mirror.
 */
export function readModelFallbackSource(): string | undefined {
  const templated = path.join(
    REPO_ROOT,
    'template',
    'base',
    'universal',
    ...MODEL_FALLBACK_RELATIVE_PATH.split('/'),
  )
  if (existsSync(templated)) {
    return readFileSync(templated, 'utf8')
  }
  const mirrored = path.join(
    REPO_ROOT,
    ...MODEL_FALLBACK_RELATIVE_PATH.split('/'),
  )
  return existsSync(mirrored) ? readFileSync(mirrored, 'utf8') : undefined
}

/**
 * The body of the function whose signature starts with `signaturePrefix`, by
 * brace-matching from its opening brace. Returns undefined when the signature
 * or a balanced body is not found. String and comment contents are not parsed,
 * so a brace inside either would skew the match - acceptable here because the
 * scanned functions carry none between signature and close.
 */
export function extractFunctionBody(
  source: string,
  signaturePrefix: string,
): string | undefined {
  const start = source.indexOf(signaturePrefix)
  if (start === -1) {
    return undefined
  }
  const open = source.indexOf('{', start)
  if (open === -1) {
    return undefined
  }
  let depth = 0
  for (let i = open, { length } = source; i < length; i += 1) {
    const ch = source[i]
    if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        return source.slice(open, i + 1)
      }
    }
  }
  return undefined
}

/**
 * Count non-overlapping occurrences of a literal needle.
 */
function countOccurrences(haystack: string, needle: string): number {
  let count = 0
  let from = 0
  for (;;) {
    const at = haystack.indexOf(needle, from)
    if (at === -1) {
      return count
    }
    count += 1
    from = at + needle.length
  }
}

export function modelFallbackPersistsPerRepo(): {
  passed: boolean
  results: CheckResult[]
} {
  const source = readModelFallbackSource()
  if (source === undefined) {
    return {
      passed: false,
      results: [
        {
          message:
            'model-fallback/index.mts not found in .claude/hooks/ or template/base/universal/. ' +
            'Saw: no source to read; wanted the model-fallback hook. ' +
            'Fix: run the sync so the mirror exists.',
          name: 'the model-fallback hook is readable',
          passed: false,
        },
      ],
    }
  }
  const results: CheckResult[] = []

  const runBody = extractFunctionBody(
    source,
    'export async function runFallbackOnce(',
  )
  const runTargetsRepoLocal =
    runBody !== undefined && runBody.includes('repoSettingsLocalPath(')
  results.push({
    message: runTargetsRepoLocal
      ? 'runFallbackOnce targets the repo-local settings.local.json'
      : 'runFallbackOnce does not resolve its settings path from repoSettingsLocalPath(). ' +
        'Saw: a routing write not keyed to the repo; wanted the per-repo file. ' +
        'Fix: resolve settingsPath via repoSettingsLocalPath(resolveProjectDir()).',
    name: 'runFallbackOnce persists to the repo-local file',
    passed: runTargetsRepoLocal,
  })

  // The hook must never touch the machine-global settings file. It writes
  // routing per-repo and does no global cleanup, so any homeSettingsPath /
  // settings.json reference is a regression toward the shared-file pollution.
  // oxlint-disable-next-line vowen/no-source-sniffing -- reference count
  const globalUses = countOccurrences(source, 'homeSettingsPath(')
  results.push({
    message:
      globalUses === 0
        ? 'the hook never references the machine-global settings file'
        : `homeSettingsPath is referenced ${String(globalUses)} time(s); the hook must never touch the machine-global settings file. ` +
          'Saw: a machine-global reference in the routing hook; wanted per-repo persistence only. ' +
          'Fix: remove the homeSettingsPath reference and route through repoSettingsLocalPath.',
    name: 'the hook leaves the machine-global settings alone',
    passed: globalUses === 0,
  })

  return { passed: results.every(result => result.passed), results }
}

export async function main(): Promise<number> {
  const quiet = process.argv.includes('--quiet')
  const { passed, results } = modelFallbackPersistsPerRepo()
  if (!quiet) {
    for (let i = 0, { length } = results; i < length; i += 1) {
      const result = results[i]!
      logger.info(
        `  ${result.passed ? '✓' : '✗'} ${result.name}: ${result.message}`,
      )
    }
  }
  if (!passed) {
    if (quiet) {
      const failed = results.filter(result => !result.passed).length
      logger.error(
        `model-fallback-persists-per-repo: ${failed} check(s) failed`,
      )
    }
    return 1
  }
  if (!quiet) {
    logger.info('model-fallback-persists-per-repo: all checks passed')
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'verifies model-fallback persists routing to the repo-local settings.local.json, never the machine-global settings.json outside the migration strip',
  help: `Usage: node .vowen/scripts/check/model-fallback-persists-per-repo.mts [--quiet]

  --quiet  print only a failure summary

Locks in the per-repo persistence fix: runFallbackOnce resolves its settings
path from repoSettingsLocalPath and never touches homeSettingsPath, and the
only homeSettingsPath call is the one-time global-strip migration.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
