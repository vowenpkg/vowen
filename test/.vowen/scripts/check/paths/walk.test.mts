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
import { describe, it } from 'node:test'
import type { TestContext } from 'node:test'

import {
  SKIP_DIRS,
  walk,
} from '../../../../../.vowen/scripts/check/paths/walk.mts'

function makeTempDir(t: TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-paths-walk-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

describe('check/paths/walk', () => {
  it('defines the expected set of skipped directory names', () => {
    assert.deepEqual([...SKIP_DIRS].toSorted(), [
      '.cache',
      '.git',
      'build',
      'dist',
      'node_modules',
      'out',
      'target',
      'upstream',
    ])
  })

  it('recursively yields repo-relative files matching the filter', t => {
    const repoRoot = makeTempDir(t)
    mkdirSync(path.join(repoRoot, 'src', 'nested'), { recursive: true })
    mkdirSync(path.join(repoRoot, 'docs'), { recursive: true })
    writeFileSync(path.join(repoRoot, 'root.mts'), '')
    writeFileSync(path.join(repoRoot, 'src', 'index.mts'), '')
    writeFileSync(path.join(repoRoot, 'src', 'nested', 'helper.mts'), '')
    writeFileSync(path.join(repoRoot, 'src', 'nested', 'notes.md'), '')
    writeFileSync(path.join(repoRoot, 'docs', 'guide.mts'), '')

    const allSrc = [
      ...walk(repoRoot, path.join(repoRoot, 'src'), rel =>
        rel.endsWith('.mts'),
      ),
    ].toSorted()
    assert.deepEqual(allSrc, [
      path.join('src', 'index.mts'),
      path.join('src', 'nested', 'helper.mts'),
    ])

    const allRoot = [
      ...walk(repoRoot, repoRoot, rel => rel.endsWith('.mts')),
    ].toSorted()
    assert.deepEqual(allRoot, [
      path.join('docs', 'guide.mts'),
      'root.mts',
      path.join('src', 'index.mts'),
      path.join('src', 'nested', 'helper.mts'),
    ])
  })

  it('skips directories and entries listed in SKIP_DIRS and non-regular files', t => {
    const repoRoot = makeTempDir(t)
    for (const skipDir of SKIP_DIRS) {
      mkdirSync(path.join(repoRoot, skipDir, 'sub'), { recursive: true })
      writeFileSync(path.join(repoRoot, skipDir, 'ignored.mts'), '')
      writeFileSync(path.join(repoRoot, skipDir, 'sub', 'deep.mts'), '')
    }
    mkdirSync(path.join(repoRoot, 'keep'), { recursive: true })
    const keptFile = path.join(repoRoot, 'keep', 'valid.mts')
    writeFileSync(keptFile, '')
    symlinkSync(keptFile, path.join(repoRoot, 'keep', 'link.mts'))

    const results = [...walk(repoRoot, repoRoot, () => true)]
    assert.deepEqual(results, [path.join('keep', 'valid.mts')])
  })

  it('returns nothing when dir is missing or unreadable as a directory', t => {
    const repoRoot = makeTempDir(t)
    const filePath = path.join(repoRoot, 'file.mts')
    writeFileSync(filePath, '')

    assert.deepEqual(
      [...walk(repoRoot, path.join(repoRoot, 'missing'), () => true)],
      [],
    )
    assert.deepEqual([...walk(repoRoot, filePath, () => true)], [])
  })

  it('supports early termination as a generator', t => {
    const repoRoot = makeTempDir(t)
    writeFileSync(path.join(repoRoot, 'a.mts'), '')
    writeFileSync(path.join(repoRoot, 'b.mts'), '')

    const gen = walk(repoRoot, repoRoot, () => true)
    const first = gen.next()
    assert.equal(first.done, false)
    assert.equal(typeof first.value, 'string')
    const closed = gen.return(undefined)
    assert.equal(closed.done, true)
  })
})
