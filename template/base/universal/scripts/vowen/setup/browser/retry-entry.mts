import process from 'node:process'

import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'

import { retryBrowserBridgePendingUpdate } from './retry.mts'

export function describeBrowserBridgeRetryEntry(): Record<string, unknown> {
  return {
    name: 'browser-bridge-retry',
    options: ['--describe', '--json', '--once'],
    summary: 'Retry a verified pending browser bridge update.',
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'retry a verified pending browser bridge update',
  help: 'Usage: browser-bridge-retry --once',
  json: 'native',
}

export async function runBrowserBridgeRetryEntry(
  args: readonly string[],
): Promise<number> {
  if (args.length === 1 && args[0] === '--describe') {
    process.stdout.write(`${describeBrowserBridgeRetryEntry()['summary']}\n`)
    return 0
  }
  if (args.length === 1 && args[0] === '--json') {
    process.stdout.write(
      `${JSON.stringify(describeBrowserBridgeRetryEntry())}\n`,
    )
    return 0
  }
  if (args.length !== 1 || args[0] !== '--once') {
    process.stderr.write(
      'Browser bridge retry requires --describe, --json, or --once.\n',
    )
    return 2
  }
  const outcome = await retryBrowserBridgePendingUpdate()
  if (outcome !== 'busy' && outcome !== 'none') {
    process.stdout.write(`${outcome}\n`)
  }
  return outcome === 'blocked' ? 1 : 0
}

async function main(): Promise<void> {
  const code = await runBrowserBridgeRetryEntry(process.argv.slice(2))
  process.exitCode = code
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
