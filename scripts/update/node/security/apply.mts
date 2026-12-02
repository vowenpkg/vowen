#!/usr/bin/env node
/**
 * @file Apply byte-preserving Node.js security release updates to workflow
 *   files, `.node-version`, and `.nvmrc`.
 */

import path from 'node:path'
import process from 'node:process'

import {
  REPO_ROOT,
  isMainModule,
  runMain,
} from '../../../../packages/check/codify/runtime.mts'
import type { ScriptMeta } from '../../../../packages/check/codify/runtime.mts'
import { readFlagValue } from '../../../../packages/check/codify/shared.mts'

import { fetchNodeSecurityData } from './advisories.mts'
import { applyWorkflowPinUpdates, evaluateNodeSecurity } from './workflows.mts'

import type { FetchText } from './advisories.mts'

export const scriptMeta: ScriptMeta = {
  describe:
    'Update Node.js pins in workflows, .node-version, and .nvmrc for available security releases',
  help: 'Usage: node scripts/update/node/security/apply.mts [--root <dir>] [--today <YYYY-MM-DD>] [--dry-run] [--json]',
  json: 'native',
  intents: [
    'update node versions in workflows',
    'apply node security release updates',
  ],
}

export async function runApply(
  argv = process.argv.slice(2),
  deps: { readonly fetchText?: FetchText | undefined } = {},
): Promise<{ readonly exitCode: number; readonly changedFiles: string[] }> {
  const rootDir = path.resolve(readFlagValue(argv, '--root') ?? REPO_ROOT)
  const todayIso =
    readFlagValue(argv, '--today') ?? new Date().toISOString().slice(0, 10)
  const dryRun = argv.includes('--dry-run')
  const json = argv.includes('--json')

  const data = await fetchNodeSecurityData({
    fetchText: deps.fetchText,
    todayIso,
  })
  const report = evaluateNodeSecurity(rootDir, data, todayIso)
  const changedFiles = applyWorkflowPinUpdates(rootDir, report.evaluations, {
    dryRun,
  })

  if (json) {
    console.log(
      JSON.stringify({
        ok: true,
        dryRun,
        botAction: report.botAction,
        changedFiles,
        updateCount: report.updateCount,
      }),
    )
  } else if (changedFiles.length === 0) {
    console.log('No Node.js security pin updates needed.')
  } else {
    console.log(
      `${dryRun ? 'DRY RUN: would update' : 'Updated'} ${changedFiles.join(', ')}`,
    )
  }

  return { exitCode: 0, changedFiles }
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(async () => (await runApply()).exitCode, scriptMeta)
}
/* c8 ignore stop */
