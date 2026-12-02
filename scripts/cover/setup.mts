import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { collectTestFiles } from './hooks.mts'
import { isMainModule } from '../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../.vowen/scripts/process/main/run.mts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

export function runSetupCoverage(minLines = 99): number {
  const tests = collectTestFiles([
    'test/scripts/setup',
    'test/.vowen/scripts/setup',
    'test/src/vowen/wizard',
  ])
  const result = spawnSync(
    process.execPath,
    [
      '--experimental-ffi',
      '--experimental-test-coverage',
      `--test-coverage-lines=${minLines}`,
      '--test-coverage-include=scripts/setup/**',
      '--test-coverage-include=.vowen/scripts/setup/**',
      '--test-coverage-include=src/vowen/wizard/**',
      '--test',
      ...tests,
    ],
    { cwd: ROOT, stdio: 'inherit' },
  )
  return result.status ?? 1
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Run Node test coverage over Vowen setup and wizard modules with a 99% line threshold',
  help: 'Usage: node scripts/cover/setup.mts [--json]',
  json: 'result',
  intents: ['run setup coverage', 'check setup wizard coverage'],
}

if (isMainModule(import.meta.url)) {
  runMain(() => runSetupCoverage(), SCRIPT_META)
}
