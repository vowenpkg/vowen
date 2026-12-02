#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { cancelNpmRun } from '../../registry/npm/cancel-run.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { getScriptArgs } from '../../process/script-output.mts'

export async function main(): Promise<{ exitCode: number; data: string }> {
  const { values } = parseArgs({
    args: getScriptArgs(),
    options: {
      repository: { type: 'string' },
      'run-id': { type: 'string' },
      'dry-run': { default: false, type: 'boolean' },
    },
    allowPositionals: false,
    strict: true,
  })
  const repository = values.repository
  const runId = Number(values['run-id'])
  if (typeof repository !== 'string' || typeof values['run-id'] !== 'string') {
    throw new Error(
      'Cancellation target is incomplete. Where: npm workflow run. Saw a missing repository or run ID; wanted --repository and --run-id. Fix: supply both values.',
    )
  }
  const data = await cancelNpmRun({
    repository,
    runId,
    dryRun: values['dry-run'],
  })
  return { exitCode: 0, data }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'cancels an npm workflow run',
  help: 'Usage: pnpm run publish:npm:cancel --repository <owner/name> --run-id <id> [--dry-run] [--json]',
  json: 'result',
}
if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
