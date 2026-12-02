#!/usr/bin/env node
import { getScriptLogger } from '../process/script-output.mts'
import { sharedGithubWorkflowsPath } from '../paths/util.mts'
/*
 * @file `check --all` gate: every workflow step that runs a vowen setup
 *   composite can see the Socket API token, so package security checks are
 *   authenticated during install.
 *
 *   `SOCKET_API_TOKEN` is the one org secret and environment name.
 *
 *   A workflow supplies it one of two ways, and both count:
 *     1. `socket-api-token:` on the setup step, or
 *     2. `SOCKET_API_KEY:` as job/workflow env, which the composite's own run
 *        steps inherit.
 *
 *   Supplying NEITHER is the failure this catches, and it is quiet: the
 *   install still succeeds without a token, so authenticated package checks
 *   are unavailable. prune-workflow-runs
 *   shipped that way — every sibling had one of the two forms and it had
 *   neither, which no amount of reading a single file would have surfaced.
 *
 *   Exit: 0 — every setup step is covered, or none exists; 1 — a step can see
 *   no token.
 *
 *   Usage: node .vowen/scripts/check/workflow-installs-have-the-vowen-token.mts [--quiet]
 */

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from './debug.mts'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * The org secret every form must ultimately read.
 */
export const ORG_TOKEN_SECRET = 'SOCKET_API_TOKEN'

/**
 * The setup composites whose install path authenticates against Vowen.
 */
export const SETUP_COMPOSITES: readonly string[] = [
  './.github/actions/vowen/setup',
  './.github/actions/vowen/setup-and-install',
]

/**
 * True when `text` supplies the Socket token by either sanctioned form — the
 * step input or inherited job env. Pure; exported for tests.
 */
export function suppliesSocketApiToken(text: string): boolean {
  const secret = `secrets\\.${ORG_TOKEN_SECRET}(?=\\s*\\}\\})`
  return new RegExp(
    `(?:socket-api-token|SOCKET_API_KEY):\\s*\\$\\{\\{[^\\r\\n]*${secret}`,
    'u',
  ).test(text)
}

/**
 * True when `text` runs a vowen setup composite at all. Pure; exported for
 * tests.
 */
export function runsSetupComposite(text: string): boolean {
  for (let i = 0, { length } = SETUP_COMPOSITES; i < length; i += 1) {
    // The trailing boundary matters: `setup-and-install` and `setup-odai` both
    // start with `setup`, and only the first authenticates against Vowen.
    const uses = `uses: ${SETUP_COMPOSITES[i]!}`
    if (
      text.includes(`${uses}\n`) ||
      text.includes(`${uses}\r\n`) ||
      text.endsWith(uses)
    ) {
      return true
    }
  }
  return false
}

/**
 * The workflow basenames under `dir` that run a setup composite without
 * supplying the token by either form.
 */
export function unauthenticatedWorkflows(dir: string): string[] {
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
      const text = readFileSync(path.join(dir, name), 'utf8')
      if (runsSetupComposite(text) && !suppliesSocketApiToken(text)) {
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
  const offenders = unauthenticatedWorkflows(
    sharedGithubWorkflowsPath(REPO_ROOT),
  )
  if (offenders.length) {
    logger.fail(
      '[workflow-installs-have-the-vowen-token] workflow(s) install with NO Vowen token:',
    )
    logger.error(
      `  What:   ${offenders.length} workflow(s) run a Vowen setup composite without an API token.`,
    )
    logger.error('  Where:  the workflow(s) below.')
    logger.error('  Saw:    neither form present:')
    for (let i = 0, { length } = offenders; i < length; i += 1) {
      logger.error(`    x ${offenders[i]!}`)
    }
    logger.error(
      `  Fix:    add EITHER \`socket-api-token: \${{ secrets.${ORG_TOKEN_SECRET} }}\` to the setup step, OR \`SOCKET_API_KEY: \${{ secrets.${ORG_TOKEN_SECRET} }}\` as job env.`,
    )
    return 1
  }
  if (!quiet) {
    debugNs(
      'vowen:check',
      '[workflow-installs-have-the-vowen-token] every vowen setup step can see the Vowen token.',
    )
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'every workflow running a vowen setup composite supplies the Vowen API token',
  help: `Usage: node .vowen/scripts/check/workflow-installs-have-the-vowen-token.mts [flags]

  --quiet   print nothing when every workflow carries the token`,
  json: 'result',
}

/* c8 ignore start - entry-point wiring, exercised by running the script. */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
