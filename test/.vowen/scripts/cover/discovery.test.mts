import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

import {
  BUILD_ENTRY_CANDIDATES,
  COVERAGE_METRICS,
  SUITE_DEFAULTS,
  coverConfigPath,
  readCoverConfig,
  resolveBuildEntry,
  resolveConfig,
  resolveSuites,
} from '../../../../.vowen/scripts/cover/discovery.mts'

function makeRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cover-discovery-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeRepoFile(repoDir: string, rel: string, content = ''): string {
  const abs = path.join(repoDir, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

function captureStderr(t: { mock: { method: Function } }): string[] {
  const chunks: string[] = []
  t.mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array): boolean => {
      chunks.push(
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
      )
      return true
    },
  )
  return chunks
}

describe('cover discovery helpers', () => {
  it('exports expected constants', () => {
    assert.deepEqual(BUILD_ENTRY_CANDIDATES, [
      'scripts/build.mts',
      'scripts/bundle.mts',
      'scripts/repo/build.mts',
      'scripts/repo/bundle.mts',
    ])
    assert.deepEqual(SUITE_DEFAULTS, [
      { name: 'shared', configBasename: 'vitest.config.mts' },
      { name: 'isolated', configBasename: 'vitest.config.isolated.mts' },
    ])
    assert.deepEqual(COVERAGE_METRICS, [
      'branches',
      'functions',
      'lines',
      'statements',
    ])
  })

  it('resolves coverConfigPath and reads valid cover config from vowen.json', t => {
    const repoDir = makeRepo(t)
    assert.equal(coverConfigPath(repoDir), undefined)
    assert.deepEqual(readCoverConfig(repoDir), {})

    const expectedPath = writeRepoFile(
      repoDir,
      '.config/repo/vowen.json',
      JSON.stringify({
        cover: {
          runner: 'bun',
          cumulativeCoverageThreshold: 90,
          suites: {
            shared: { runExclude: ['test/slow.test.ts'] },
          },
        },
      }),
    )

    assert.equal(coverConfigPath(repoDir), expectedPath)
    assert.deepEqual(readCoverConfig(repoDir), {
      runner: 'bun',
      cumulativeCoverageThreshold: 90,
      suites: {
        shared: { runExclude: ['test/slow.test.ts'] },
      },
    })
  })

  it('returns empty config and warns when vowen.json is invalid JSON or non-object', t => {
    const repoDir = makeRepo(t)
    const stderr = captureStderr(t)

    writeRepoFile(repoDir, '.config/repo/vowen.json', '{bad json')
    assert.deepEqual(readCoverConfig(repoDir), {})
    assert.match(stderr.join(''), /Failed to parse \.config\/repo\/vowen\.json/)

    stderr.length = 0
    writeRepoFile(repoDir, '.config/repo/vowen.json', 'null')
    assert.deepEqual(readCoverConfig(repoDir), {})
    assert.match(
      stderr.join(''),
      /\.config\/repo\/vowen\.json must be a JSON object/,
    )

    writeRepoFile(repoDir, '.config/repo/vowen.json', '42')
    assert.deepEqual(readCoverConfig(repoDir), {})

    writeRepoFile(
      repoDir,
      '.config/repo/vowen.json',
      JSON.stringify({ cover: 'not-an-object' }),
    )
    assert.deepEqual(readCoverConfig(repoDir), {})

    writeRepoFile(repoDir, '.config/repo/vowen.json', JSON.stringify({}))
    assert.deepEqual(readCoverConfig(repoDir), {})
  })

  it('resolves build entry candidates in precedence order', t => {
    const repoDir = makeRepo(t)
    assert.equal(resolveBuildEntry(repoDir), undefined)

    writeRepoFile(repoDir, 'scripts/repo/bundle.mts')
    assert.equal(resolveBuildEntry(repoDir), 'scripts/repo/bundle.mts')

    writeRepoFile(repoDir, 'scripts/repo/build.mts')
    assert.equal(resolveBuildEntry(repoDir), 'scripts/repo/build.mts')

    writeRepoFile(repoDir, 'scripts/bundle.mts')
    assert.equal(resolveBuildEntry(repoDir), 'scripts/bundle.mts')

    writeRepoFile(repoDir, 'scripts/build.mts')
    assert.equal(resolveBuildEntry(repoDir), 'scripts/build.mts')
  })

  it('resolves config repo-first with legacy fallback', t => {
    const repoDir = makeRepo(t)
    assert.equal(resolveConfig(repoDir, 'vitest.config.mts'), undefined)

    writeRepoFile(repoDir, '.config/vitest.config.mts')
    assert.equal(
      resolveConfig(repoDir, 'vitest.config.mts'),
      path.join('.config', 'vitest.config.mts'),
    )

    writeRepoFile(repoDir, '.config/repo/vitest.config.mts')
    assert.equal(
      resolveConfig(repoDir, 'vitest.config.mts'),
      path.join('.config', 'repo', 'vitest.config.mts'),
    )
  })

  it('resolves suites from repo config files and explicit coverConfig overrides', t => {
    const repoDir = makeRepo(t)
    assert.deepEqual(resolveSuites(repoDir, {}), [])

    writeRepoFile(repoDir, '.config/repo/vitest.config.mts')
    assert.deepEqual(resolveSuites(repoDir, {}), [
      {
        name: 'shared',
        config: path.join('.config', 'repo', 'vitest.config.mts'),
        runExclude: [],
      },
    ])

    assert.deepEqual(
      resolveSuites(repoDir, {
        suites: {
          shared: {
            config: 'custom/vitest.shared.mts',
            runExclude: ['**/*.slow.test.mts'],
          },
          isolated: {
            config: 'custom/vitest.isolated.mts',
          },
        },
      }),
      [
        {
          name: 'shared',
          config: 'custom/vitest.shared.mts',
          runExclude: ['**/*.slow.test.mts'],
        },
        {
          name: 'isolated',
          config: 'custom/vitest.isolated.mts',
          runExclude: [],
        },
      ],
    )
  })
})
