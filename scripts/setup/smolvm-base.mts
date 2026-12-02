#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import process from 'node:process'

import { isMainModule, runMain } from '../../packages/check/codify/runtime.mts'
import type { ScriptMeta } from '../../packages/check/codify/runtime.mts'

export const scriptMeta: ScriptMeta = {
  describe:
    'Create and start a branchable SmolVM base machine for Vowen workers',
  help: 'Usage: node scripts/setup/smolvm-base.mts [--name vowen-base] [--dry-run] [--json]',
  json: true,
  intents: ['setup smolvm base machine', 'create branchable smolvm vm'],
}

function runSmolvm(args: readonly string[], dryRun: boolean): number {
  if (dryRun) {
    return 0
  }
  const result = spawnSync('smolvm', args, { stdio: 'inherit' })
  return result.status ?? 1
}

export function main(argv = process.argv.slice(2)): number {
  const dryRun = argv.includes('--dry-run')
  const json = argv.includes('--json')
  const nameIdx = argv.indexOf('--name')
  const name =
    nameIdx !== -1 && argv[nameIdx + 1] ? argv[nameIdx + 1] : 'vowen-base'

  const createArgs = [
    'machine',
    'create',
    '--name',
    name,
    '--image',
    'node:26-bookworm-slim',
    '--cpus',
    '4',
    '--mem',
    '4096',
    '--block-private',
    '--env',
    'IS_SANDBOX=1',
    '--init',
    'apt-get update -qq && apt-get install -yqq git ca-certificates ripgrep >/dev/null',
    '--init',
    'npm install -g --silent @anthropic-ai/claude-code',
    '--',
    'smolvm-branch-ready',
  ]
  const startArgs = ['machine', 'start', '--name', name, '--branchable']

  const createStatus = runSmolvm(createArgs, dryRun)
  if (createStatus !== 0) {
    if (json) {
      console.log(
        JSON.stringify({ ok: false, step: 'create', status: createStatus }),
      )
    }
    return createStatus
  }
  const startStatus = runSmolvm(startArgs, dryRun)
  if (json) {
    console.log(
      JSON.stringify({
        ok: startStatus === 0,
        name,
        dryRun,
        status: startStatus,
      }),
    )
  }
  return startStatus
}

if (isMainModule(import.meta.url)) {
  runMain(main, scriptMeta)
}
