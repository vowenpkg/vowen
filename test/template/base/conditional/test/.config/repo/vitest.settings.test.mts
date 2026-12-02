import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'

import {
  discoverSharedTestFiles,
  readBunTestFiles,
  readConformanceExcludeGlobs,
  readNonIsolatedGlobs,
  readVitestLanes,
  readVitestSettings,
  repoNodeTestExcludeGlobs,
  SETTINGS_FILES,
  stringArray,
} from '../../../../../../../template/base/conditional/test/.config/repo/vitest.settings.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vitest-settings-'))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

function withCwd<T>(dir: string, fn: () => T): T {
  const previous = process.cwd()
  process.chdir(dir)
  try {
    return fn()
  } finally {
    process.chdir(previous)
  }
}

function writeSettings(dir: string, relFile: string, content: string): void {
  const fullPath = path.join(dir, relFile)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
}

test('SETTINGS_FILES lists canonical path before fallback', () => {
  assert.deepEqual(SETTINGS_FILES, ['.config/repo/vowen.json', '.vowen.json'])
})

test('stringArray returns only string elements or empty array', () => {
  assert.deepEqual(stringArray(['a', 1, null, undefined, 'b', true]), [
    'a',
    'b',
  ])
  assert.deepEqual(stringArray(undefined), [])
  assert.deepEqual(stringArray(null), [])
  assert.deepEqual(stringArray('not-an-array'), [])
  assert.deepEqual(stringArray({ 0: 'a' }), [])
})

test('readVitestSettings returns empty object when no settings files exist', t => {
  const dir = makeTempDir(t)
  withCwd(dir, () => {
    assert.deepEqual(readVitestSettings(), {})
  })
})

test('readVitestSettings reads canonical file first and falls back to .vowen.json', t => {
  const dir = makeTempDir(t)
  writeSettings(
    dir,
    '.vowen.json',
    JSON.stringify({ vitest: { pool: 'forks' } }),
  )
  withCwd(dir, () => {
    assert.deepEqual(readVitestSettings(), { pool: 'forks' })
  })

  writeSettings(
    dir,
    '.config/repo/vowen.json',
    JSON.stringify({ vitest: { pool: 'threads', maxWorkers: 2 } }),
  )
  withCwd(dir, () => {
    assert.deepEqual(readVitestSettings(), { maxWorkers: 2, pool: 'threads' })
  })
})

test('readVitestSettings returns empty object for invalid JSON or non-object sections', t => {
  for (const raw of [
    '{bad json',
    'null',
    '[]',
    JSON.stringify({ vitest: null }),
    JSON.stringify({ vitest: ['a'] }),
    JSON.stringify({ vitest: 'bad' }),
    JSON.stringify({}),
  ]) {
    const dir = makeTempDir(t)
    writeSettings(dir, '.config/repo/vowen.json', raw)
    withCwd(dir, () => {
      assert.deepEqual(readVitestSettings(), {})
    })
  }
})

test('settings readers extract conformance, nonIsolated, nodeTestExclude, lanes, and bunTests', t => {
  const dir = makeTempDir(t)
  writeSettings(
    dir,
    '.config/repo/vowen.json',
    JSON.stringify({
      vitest: {
        bunTests: ['test/b.test.mts', 'test/a.test.mts'],
        conformanceExclude: ['test/conf/**', 42],
        lanes: {
          fast: ['test/fast/**', 1],
          mid: ['test/mid/**'],
          slow: ['test/slow/**'],
        },
        nodeTestExclude: ['tools/**/test/**'],
        nonIsolated: ['test/pure/**'],
      },
    }),
  )

  withCwd(dir, () => {
    assert.deepEqual(readConformanceExcludeGlobs(), ['test/conf/**'])
    assert.deepEqual(readNonIsolatedGlobs(), ['test/pure/**'])
    assert.deepEqual(repoNodeTestExcludeGlobs(), ['tools/**/test/**'])
    assert.deepEqual(readVitestLanes(), {
      fast: ['test/fast/**'],
      mid: ['test/mid/**'],
      slow: ['test/slow/**'],
    })
    assert.deepEqual(readBunTestFiles(), ['test/a.test.mts', 'test/b.test.mts'])
    assert.deepEqual(readBunTestFiles(dir), [
      'test/a.test.mts',
      'test/b.test.mts',
    ])
  })
})

test('readVitestLanes omits fast when absent and returns empty object when lanes is non-object', t => {
  const withoutFast = makeTempDir(t)
  writeSettings(
    withoutFast,
    '.config/repo/vowen.json',
    JSON.stringify({
      vitest: {
        lanes: {
          mid: ['test/mid/**'],
        },
      },
    }),
  )
  withCwd(withoutFast, () => {
    assert.deepEqual(readVitestLanes(), {
      mid: ['test/mid/**'],
      slow: [],
    })
  })

  for (const lanesValue of [undefined, null, ['fast'], 'invalid']) {
    const dir = makeTempDir(t)
    writeSettings(
      dir,
      '.config/repo/vowen.json',
      JSON.stringify({ vitest: { lanes: lanesValue } }),
    )
    withCwd(dir, () => {
      assert.deepEqual(readVitestLanes(), {})
    })
  }
})

test('discoverSharedTestFiles handles literal file exclusions, missing literal paths, directories, and glob excludes', t => {
  const dir = makeTempDir(t)
  mkdirSync(path.join(dir, 'test/sub/dir.test.mts'), { recursive: true })
  writeFileSync(path.join(dir, 'test/keep.test.mts'), '', 'utf8')
  writeFileSync(path.join(dir, 'test/exact-skip.test.mts'), '', 'utf8')
  writeFileSync(path.join(dir, 'test/sub/glob-skip.test.mts'), '', 'utf8')
  writeFileSync(path.join(dir, 'test/other.spec.mts'), '', 'utf8')

  const discovered = discoverSharedTestFiles(['test/**/*.mts'], {
    cwd: dir,
    exclude: [
      './test/exact-skip.test.mts',
      'test/missing.test.mts',
      'test/sub/dir.test.mts',
      '**/glob-skip.test.mts',
    ],
    include: ['**/*.test.mts'],
  }).toSorted()

  assert.deepEqual(discovered, ['test/keep.test.mts'])

  // Exercise the default `options.cwd ?? '.'` branch when cwd is omitted.
  withCwd(dir, () => {
    const fromCwd = discoverSharedTestFiles(['test/**/*.mts'], {
      exclude: [
        'test/exact-skip.test.mts',
        'test/sub/dir.test.mts',
        '**/glob-skip.test.mts',
      ],
      include: ['**/*.test.mts'],
    }).toSorted()
    assert.deepEqual(fromCwd, ['test/keep.test.mts'])
  })
})
