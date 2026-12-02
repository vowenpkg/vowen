#!/usr/bin/env node
/**
 * @file Check Node.js security releases against workflow, `.node-version`, and
 *   `.nvmrc` pins without modifying files.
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
import { evaluateNodeSecurity } from './workflows.mts'

import type { FetchText } from './advisories.mts'
import type { NodeSecurityReport } from './state.mts'

export const scriptMeta: ScriptMeta = {
  describe:
    'Check Node.js security releases and upcoming advisories against workflow and .node-version pins',
  help: 'Usage: node scripts/update/node/security/check.mts [--root <dir>] [--today <YYYY-MM-DD>] [--json]',
  json: 'native',
  intents: [
    'check node security releases',
    'check node versions in workflows',
    'lookup upcoming node security release',
  ],
}

export async function runCheck(
  argv = process.argv.slice(2),
  deps: { readonly fetchText?: FetchText | undefined } = {},
): Promise<{ readonly exitCode: number; readonly report: NodeSecurityReport }> {
  const rootDir = path.resolve(readFlagValue(argv, '--root') ?? REPO_ROOT)
  const todayIso =
    readFlagValue(argv, '--today') ?? new Date().toISOString().slice(0, 10)
  const json = argv.includes('--json')

  const data = await fetchNodeSecurityData({
    fetchText: deps.fetchText,
    todayIso,
  })
  const report = evaluateNodeSecurity(rootDir, data, todayIso)

  if (json) {
    console.log(JSON.stringify({ ok: true, ...report }))
  } else {
    console.log(
      `Node security check (${report.today}): action=${report.botAction}, updates=${report.updateCount}, reminders=${report.reminders.length}`,
    )
    for (const ev of report.evaluations) {
      if (ev.pin.kind === 'version-file-ref') {
        continue
      }
      console.log(
        `  - ${ev.pin.file}:${ev.pin.line} (${ev.pin.rawValue}) [${ev.state}] ${ev.reason}`,
      )
    }
    for (const r of report.reminders) {
      console.log(
        `  * Reminder: ${r.advisory.title} (${r.releaseDate}, majors=${r.affectedRepoMajors.join(',')}, inPollingWindow=${r.inPollingWindow})`,
      )
    }
  }

  return { exitCode: 0, report }
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(async () => (await runCheck()).exitCode, scriptMeta)
}
/* c8 ignore stop */
