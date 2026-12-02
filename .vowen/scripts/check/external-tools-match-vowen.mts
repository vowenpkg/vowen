#!/usr/bin/env node
import { getScriptLogger } from '../process/script-output.mts'

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from './debug.mts'

import { repositoryContainsTarget } from '../../../template/base/universal/.git-hooks/_shared/repo-containment.mts'
import { resolveSetupToolsManifest } from '../external-tools/_shared.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const TOOLS_FILE = '.config/repo/external-tools.json'
const LEGACY_TOOLS_FILE = 'external-tools.json'

export interface ExternalToolsDoc {
  readonly tools?: Record<string, unknown> | undefined
}

/**
 * Parse an external-tools.json content string to its tools map. Returns
 * undefined for unreadable/format-alien content (pre-container-format copies
 * count as fully drifted, which the caller reports).
 */
export function parseTools(
  content: string,
): Record<string, unknown> | undefined {
  try {
    const doc = JSON.parse(content) as ExternalToolsDoc
    return doc.tools &&
      typeof doc.tools === 'object' &&
      !Array.isArray(doc.tools)
      ? doc.tools
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Diff a member's tools map against the vowen reference. Only SHARED
 * keys, present in both, are compared; repo-specific tools pass untouched.
 * Returns the drifted shared tool names.
 */
export function driftedSharedTools(
  memberTools: Record<string, unknown>,
  vowenTools: Record<string, unknown>,
): string[] {
  const drifted: string[] = []
  const names = Object.keys(vowenTools).toSorted()
  for (let i = 0, { length } = names; i < length; i += 1) {
    const name = names[i]!
    if (!(name in memberTools)) {
      continue
    }
    const a = JSON.stringify(memberTools[name])
    const b = JSON.stringify(vowenTools[name])
    if (a !== b) {
      drifted.push(name)
    }
  }
  return drifted
}

export function findReferenceCopy(repoRoot: string): string | undefined {
  const reference = resolveSetupToolsManifest(repoRoot)
  return repositoryContainsTarget(repoRoot, reference) && existsSync(reference)
    ? reference
    : undefined
}

/**
 * A copy still at the legacy repo-root location, when the canonical
 * `.config/repo/` path is empty. Returns the legacy absolute path, or
 * undefined when the repo is already on the canonical layout (or has no copy
 * at all).
 */
export function findLegacyCopy(repoRoot: string): string | undefined {
  if (existsSync(path.join(repoRoot, TOOLS_FILE))) {
    return undefined
  }
  const legacy = path.join(repoRoot, LEGACY_TOOLS_FILE)
  return existsSync(legacy) ? legacy : undefined
}

export function checkExternalTools(repoRoot: string): number {
  const memberPath = path.join(repoRoot, TOOLS_FILE)
  const legacyPath = findLegacyCopy(repoRoot)
  if (legacyPath) {
    logger.fail(
      `External tools use an unsupported location at ${legacyPath}. Expected ${TOOLS_FILE}. Run the vowen sync to move this configuration.`,
    )
    return 1
  }
  const refPath = findReferenceCopy(repoRoot)
  if (
    !existsSync(memberPath) &&
    !refPath &&
    !existsSync(path.join(repoRoot, '.github/actions/setup/action.yml'))
  ) {
    return 0
  }
  if (!existsSync(memberPath) && refPath) {
    if (parseTools(readFileSync(refPath, 'utf8'))) {
      return 0
    }
    logger.fail(
      `External tool registry is malformed at ${refPath}. Expected a JSON tools object. Restore the pinned vowen bundle.`,
    )
    return 1
  }
  if (!refPath || !repositoryContainsTarget(repoRoot, memberPath)) {
    logger.fail(
      `External tool configuration is unavailable inside ${repoRoot}. Expected a local vowen registry and member configuration. Restore the pinned vowen bundle and remove external symlinks.`,
    )
    return 1
  }
  const memberTools = parseTools(readFileSync(memberPath, 'utf8'))
  const refTools = parseTools(readFileSync(refPath, 'utf8'))
  if (!memberTools || !refTools) {
    logger.fail(
      `External tool configuration is malformed at ${!memberTools ? memberPath : refPath}. Expected a JSON tools object. Restore the vowen registry or repair the member configuration.`,
    )
    return 1
  }
  const drifted = driftedSharedTools(memberTools, refTools)
  if (drifted.length) {
    logger.fail(
      `External tools differ at ${memberPath}: ${drifted.join(', ')}. Expected the installed vowen registry values. Update these shared entries from ${refPath}.`,
    )
    return 1
  }
  if (!process.argv.includes('--quiet')) {
    debugNs(
      'vowen:check',
      '[external-tools-match-vowen] shared tools match the installed vowen registry.',
    )
  }
  return 0
}

export function main(): number {
  return checkExternalTools(REPO_ROOT)
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'verifies shared external tool entries against the repository-local vowen registry',
  help: `Usage: node .vowen/scripts/check/external-tools-match-vowen.mts [flags]

  --quiet  suppress the success and skip messages`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
