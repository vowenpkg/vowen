import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  countPatternHits,
  walkDirFiles,
} from '../../../../.vowen/scripts/lockstep/scan.mts'
import { getDefaultLogger } from '../../../../.vowen/scripts/logger/default.mts'

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lockstep-scan-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('walkDirFiles returns empty array for non-existent directory', t => {
  const dir = createTempDir(t)
  assert.deepEqual(walkDirFiles(path.join(dir, 'missing'), /\.mts$/), [])
})

test('walkDirFiles collects matching files recursively and skips ignored directories', t => {
  const dir = createTempDir(t)

  mkdirSync(path.join(dir, 'nested'), { recursive: true })
  mkdirSync(path.join(dir, '.git'), { recursive: true })
  mkdirSync(path.join(dir, 'dist'), { recursive: true })
  mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true })

  const rootMatch = path.join(dir, 'index.mts')
  const nestedMatch = path.join(dir, 'nested', 'helper.mts')
  writeFileSync(rootMatch, 'export const a = 1\n')
  writeFileSync(nestedMatch, 'export const b = 2\n')
  writeFileSync(path.join(dir, 'README.md'), '# readme\n')
  writeFileSync(path.join(dir, '.git', 'ignored.mts'), '')
  writeFileSync(path.join(dir, 'dist', 'ignored.mts'), '')
  writeFileSync(path.join(dir, 'node_modules', 'pkg', 'ignored.mts'), '')

  const files = walkDirFiles(dir, /\.mts$/).toSorted()
  assert.deepEqual(files, [rootMatch, nestedMatch].toSorted())
})

test('walkDirFiles skips unreadable directories and broken symlinks', t => {
  const dir = createTempDir(t)

  const fileAsDir = path.join(dir, 'not-a-dir.txt')
  writeFileSync(fileAsDir, 'not a directory\n')
  assert.deepEqual(walkDirFiles(fileAsDir, /\.mts$/), [])

  const validFile = path.join(dir, 'valid.mts')
  writeFileSync(validFile, 'export const ok = true\n')
  symlinkSync(path.join(dir, 'does-not-exist'), path.join(dir, 'broken.mts'))

  assert.deepEqual(walkDirFiles(dir, /\.mts$/), [validFile])
})

test('countPatternHits returns 0 for empty patterns', () => {
  assert.equal(countPatternHits(['/nonexistent.mts'], []), 0)
})

test('countPatternHits counts unique pattern matches, skips missing files, and warns on invalid regex', t => {
  const dir = createTempDir(t)
  const fileA = path.join(dir, 'a.mts')
  const fileB = path.join(dir, 'b.mts')
  const missing = path.join(dir, 'missing.mts')
  writeFileSync(fileA, 'export function alpha() {}\n')
  writeFileSync(fileB, 'export function alpha() {}\nexport const beta = 1\n')

  const warnings: string[] = []
  const logger = getDefaultLogger()
  t.mock.method(logger, 'warn', (message?: unknown) => {
    warnings.push(String(message ?? ''))
    return logger
  })

  const hits = countPatternHits(
    [missing, fileA, fileB],
    ['function alpha', 'const beta', 'missingSymbol', '[unclosed'],
  )

  assert.equal(hits, 2)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0]!, /skipping invalid regex "\[unclosed"/)
})
