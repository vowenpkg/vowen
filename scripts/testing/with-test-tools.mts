import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { isMainModule } from '../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../.vowen/scripts/process/main/run.mts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const sourceFallbackHook = pathToFileURL(
  path.join(root, 'scripts/testing/node-modules-source-fallback.mts'),
).href

export function runWithTestTools(args = process.argv.slice(2)): number {
  if (args.length === 0) {
    throw new Error('Provide a Node test command')
  }

  const rollDown = path.resolve(
    process.env.VOWEN_ROLLDOWN_MODULE ||
      path.join(root, 'node_modules/rolldown/dist/index.mjs'),
  )
  const vitest = path.resolve(
    process.env.VOWEN_VITEST_DIR || path.join(root, 'node_modules/vitest'),
  )
  const requiredPaths = [
    rollDown,
    path.join(vitest, 'vitest.mjs'),
    path.resolve(vitest, '../@vitest/coverage-v8/dist/provider.js'),
  ]
  for (const requiredPath of requiredPaths) {
    if (!existsSync(requiredPath)) {
      throw new Error(`Missing test tool file: ${requiredPath}`)
    }
  }

  const hasSourceCondition =
    args.some(
      (arg, index) =>
        arg === '--conditions=source' ||
        arg === '-C=source' ||
        ((arg === '--conditions' || arg === '-C') &&
          args[index + 1] === 'source'),
    ) ||
    /(?:^|\s)(?:--conditions|-C)(?:=|\s+)source(?:\s|$)/u.test(
      process.env.NODE_OPTIONS ?? '',
    )
  const hasSourceFallbackHook =
    args.some(arg => arg.includes('node-modules-source-fallback.mts')) ||
    (process.env.NODE_OPTIONS ?? '').includes(
      'node-modules-source-fallback.mts',
    )
  const nodeArgs = [
    ...(hasSourceCondition ? [] : ['--conditions=source']),
    ...(hasSourceFallbackHook ? [] : [`--import=${sourceFallbackHook}`]),
    ...args,
  ]

  const result = spawnSync(process.execPath, nodeArgs, {
    cwd: root,
    env: {
      ...process.env,
      VOWEN_ROLLDOWN_MODULE: rollDown,
      VOWEN_VITEST_DIR: vitest,
    },
    stdio: 'inherit',
  })
  if (result.error) {
    throw result.error
  }
  return result.status ?? 1
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Run a Node test or coverage script with Vowen source-condition and rolldown/vitest tool paths preconfigured',
  help: 'Usage: node scripts/testing/with-test-tools.mts <node-args...>',
  passthroughArgs: true,
  json: 'result',
  intents: ['run node tests with test tools', 'wrap test command with tools'],
}

if (isMainModule(import.meta.url)) {
  runMain(() => runWithTestTools(process.argv.slice(2)), SCRIPT_META)
}
