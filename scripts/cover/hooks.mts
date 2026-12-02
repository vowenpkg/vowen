import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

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
        if (entry.name === '_dist' || entry.name === 'node_modules') {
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
      '--test-coverage-exclude=**/_dist/**',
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
  process.exitCode = runHooksCoverage()
}
