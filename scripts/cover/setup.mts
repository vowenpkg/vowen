import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { collectTestFiles } from './hooks.mts'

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

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = runSetupCoverage()
}
