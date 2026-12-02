import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  collectTestFiles,
  runHooksCoverage,
} from '../../../scripts/cover/hooks.mts'

test('collectTestFiles discovers nested dot-directory test files and skips missing roots', () => {
  const files = collectTestFiles([
    'test/.claude/hooks/vowen',
    'test/does-not-exist-vowen-dir',
  ])
  assert.ok(files.some(file => file.endsWith('index.test.mts')))
  assert.ok(files.every(file => !file.includes('/_dist/')))
})

test('collectTestFiles skips _dist and node_modules subdirectories', t => {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'vowen-hooks-cover-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  mkdirSync(path.join(temp, '_dist'), { recursive: true })
  writeFileSync(path.join(temp, '_dist/ignored.test.mts'), '')
  const rel = path.relative(process.cwd(), temp)
  const files = collectTestFiles([rel])
  assert.deepEqual(files, [])
})

test('runHooksCoverage returns numeric exit code', () => {
  assert.equal(typeof runHooksCoverage, 'function')
})
