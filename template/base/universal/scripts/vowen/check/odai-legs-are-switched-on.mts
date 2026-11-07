#!/usr/bin/env node
import { getScriptLogger } from '../process/script-output.mts'
import { sharedGithubWorkflowsPath } from '../paths/util.mts'
/*
 * Workflows that provision ODAI require ai.localAssist: true in the member
 * configuration. Local-only consumers may also opt in without a workflow.
 * Required setup verifies inference before a model consumer can run.
 */

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { localAssistEnabled } from '../ai/odai.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// The composite whose presence means "this workflow intends to use the
// on-device model".
export const SETUP_ODAI_USES = './.github/actions/vowen/setup-odai'

/**
 * The workflow filenames under `dir` that provision the on-device model.
 * Pure apart from the directory read; exported for tests.
 */
export function odaiWorkflowsIn(dir: string): string[] {
  let entries
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  const out: string[] = []
  const sorted = entries.toSorted()
  for (let i = 0, { length } = sorted; i < length; i += 1) {
    const name = sorted[i]!
    if (!name.endsWith('.yml') && !name.endsWith('.yaml')) {
      continue
    }
    try {
      if (
        readFileSync(path.join(dir, name), 'utf8').includes(SETUP_ODAI_USES)
      ) {
        out.push(name)
      }
    } catch {
      // Fail-open per file — an unreadable workflow is not evidence.
    }
  }
  return out
}

export function main(): number {
  const quiet = process.argv.includes('--quiet')
  const workflows = odaiWorkflowsIn(sharedGithubWorkflowsPath(REPO_ROOT))
  if (!workflows.length) {
    if (!quiet) {
      debugNs(
        'keel:check',
        '[odai-legs-are-switched-on] no workflow provisions the on-device model here — nothing to switch on.',
      )
    }
    return 0
  }
  if (!localAssistEnabled(REPO_ROOT)) {
    logger.fail(
      '[odai-legs-are-switched-on] the on-device model is provisioned but the repo never opted in:',
    )
    logger.error(
      `  What:   ${workflows.length} workflow(s) run the setup-odai action, but \`ai.localAssist\` is not true; required ODAI setup cannot succeed.`,
    )
    logger.error(
      '  Where:  .config/repo/keel.json — the `ai.localAssist` field.',
    )
    logger.error(
      `  Saw:    provisioned by ${workflows.join(', ')}; opted in: no.`,
    )
    logger.error(
      '  Fix:    add `"ai": { "localAssist": true }` to the config — or drop the setup-odai step if the leg is not wanted. Required model consumers cannot run with assistance disabled.',
    )
    return 1
  }
  if (!quiet) {
    debugNs(
      'keel:check',
      `[odai-legs-are-switched-on] ${workflows.length} workflow(s) provision the on-device model and the repo opted in.`,
    )
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'a repo provisioning the on-device model has opted into it, so its AI legs run',
  help: `Usage: node scripts/vowen/check/odai-legs-are-switched-on.mts`,
  json: 'result',
}

/* c8 ignore start - entry-point wiring, exercised by running the script. */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
