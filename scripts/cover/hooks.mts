import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { isMainModule } from '../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../.vowen/scripts/process/main/run.mts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

export function collectTestFiles(roots: readonly string[]): string[] {
  const files: string[] = []
  for (const relRoot of roots) {
    const absRoot = path.join(ROOT, relRoot)
    if (!existsSync(absRoot)) {
      continue
    }
    const stack = [absRoot]
    while (stack.length > 0) {
      const current = stack.pop()!
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        if (entry.name === 'dist' || entry.name === 'node_modules') {
          continue
        }
        const full = path.join(current, entry.name)
        if (entry.isDirectory()) {
          stack.push(full)
        } else if (entry.isFile() && entry.name.endsWith('.test.mts')) {
          files.push(path.relative(ROOT, full))
        }
      }
    }
  }
  return files.toSorted()
}

export function runHooksCoverage(minLines = 99): number {
  const tests = collectTestFiles([
    'test/.claude/hooks/vowen',
    'test/packages/check/git/hooks',
    'test/template/base',
  ])
  const result = spawnSync(
    process.execPath,
    [
      '--experimental-test-coverage',
      `--test-coverage-lines=${minLines}`,
      '--test-coverage-include=.claude/hooks/vowen/**',
      '--test-coverage-include=packages/check/git/hooks/**',
      '--test-coverage-include=template/base/**',
      '--test-coverage-exclude=**/dist/**',
      '--test',
      ...tests,
    ],
    { cwd: ROOT, stdio: 'inherit' },
  )
  return result.status ?? 1
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Run Node test coverage over Vowen git/agent hooks with a 99% line threshold',
  help: 'Usage: node scripts/cover/hooks.mts [--json]',
  json: 'result',
  intents: ['run hooks coverage', 'check hook test coverage'],
}

if (isMainModule(import.meta.url)) {
  runMain(() => runHooksCoverage(), SCRIPT_META)
}
