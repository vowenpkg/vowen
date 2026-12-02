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

import { resolveShardCoverageSources } from '../../../../../.vowen/scripts/cover/shard/sources.mts'

function createTempRoot(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-shard-sources-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('resolveShardCoverageSources resolves files from .config/repo/vowen.json and filters excludes, dirs, and broken symlinks', t => {
  const root = createTempRoot(t)
  mkdirSync(path.join(root, '.config/repo'), { recursive: true })
  writeFileSync(
    path.join(root, '.config/repo/vowen.json'),
    JSON.stringify({
      coverage: {
        include: ['src/**'],
        exclude: {
          remove: ['**/{dist,build,out}/**'],
          add: ['src/ignored'],
        },
      },
    }),
  )
  mkdirSync(path.join(root, 'src/nested'), { recursive: true })
  mkdirSync(path.join(root, 'src/ignored'), { recursive: true })
  writeFileSync(path.join(root, 'src/a.mts'), 'export const a = 1\n')
  writeFileSync(path.join(root, 'src/nested/b.ts'), 'export const b = 2\n')
  writeFileSync(path.join(root, 'src/ignored/skip.mts'), 'export const s = 0\n')
  symlinkSync(
    path.join(root, 'src/missing-target.mts'),
    path.join(root, 'src/broken.mts'),
  )

  const sources = resolveShardCoverageSources(root).toSorted()
  assert.deepEqual(sources, ['src/a.mts', 'src/nested/b.ts'])
})

test('resolveShardCoverageSources falls back to .vowen.json when .config/repo/vowen.json is absent', t => {
  const root = createTempRoot(t)
  writeFileSync(
    path.join(root, '.vowen.json'),
    JSON.stringify({
      coverage: {
        include: ['lib/**/*.mts'],
      },
    }),
  )
  mkdirSync(path.join(root, 'lib'), { recursive: true })
  writeFileSync(path.join(root, 'lib/index.mts'), 'export const ok = true\n')

  assert.deepEqual(resolveShardCoverageSources(root), ['lib/index.mts'])
})

test('resolveShardCoverageSources throws descriptive error when no sources match', t => {
  const emptyRoot = createTempRoot(t)
  assert.throws(
    () => resolveShardCoverageSources(emptyRoot),
    /Coverage source inventory is empty\. Where: \.config\/repo\/vowen\.json/u,
  )

  const dotVowenRoot = createTempRoot(t)
  writeFileSync(
    path.join(dotVowenRoot, '.vowen.json'),
    JSON.stringify({
      coverage: {
        include: ['missing/**/*.mts'],
      },
    }),
  )
  assert.throws(
    () => resolveShardCoverageSources(dotVowenRoot),
    /Coverage source inventory is empty\. Where: \.vowen\.json/u,
  )
})
