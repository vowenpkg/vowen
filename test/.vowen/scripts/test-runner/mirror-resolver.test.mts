import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as MirrorResolverModule from '../../../../.vowen/scripts/test-runner/mirror-resolver.mts'

interface MockState {
  gitFilesImpl?: ((args: string[], cwd?: string) => string[]) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test-runner.mirror-resolver.test.mocks')
const mockState: MockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const MIRROR_PATH = path.join(SCRIPTS_DIR, 'test-runner/mirror-resolver.mts')
const MIRROR_URL = pathToFileURL(MIRROR_PATH).href
const MOCK_GIT_FILES_URL = 'mock:mirror-resolver-git-files?mirror-test=1'

registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_GIT_FILES_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.test-runner.mirror-resolver.test.mocks')]
export function gitFiles(args, cwd) {
  if (state.gitFilesImpl) {
    return state.gitFilesImpl(args, cwd)
  }
  return []
}
`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === MIRROR_URL && specifier === './git-files.mts') {
      return { shortCircuit: true, url: MOCK_GIT_FILES_URL }
    }
    return nextResolve(specifier, context)
  },
})

const mirror = (await import(MIRROR_URL)) as typeof MirrorResolverModule

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mirror-resolver-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function touchFile(root: string, relPath: string, content = ''): void {
  const abs = path.join(root, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content)
}

function resetMocks(t: test.TestContext): void {
  mockState.gitFilesImpl = undefined
  t.after(() => {
    mockState.gitFilesImpl = undefined
  })
}

test('isTestFile and isFuzzFile match expected filename shapes', () => {
  assert.equal(mirror.TEST_EXTENSIONS, '{mts,ts,mjs,cjs,js,tsx,jsx}')
  assert.equal(mirror.isTestFile('test/unit/foo.test.mts'), true)
  assert.equal(mirror.isTestFile('test/unit/foo.spec.jsx'), true)
  assert.equal(mirror.isTestFile('src/foo.mts'), false)

  assert.equal(mirror.isFuzzFile('test/fuzz/parser.fuzz.test.mts'), true)
  assert.equal(mirror.isFuzzFile('test/fuzz/parser.fuzz.mts'), true)
  assert.equal(mirror.isFuzzFile('test/unit/parser.test.mts'), false)
})

test('mirrorTestsFor and buildStagedTestFiles resolve, filter untracked, and drop fuzz tests', () => {
  assert.deepEqual(
    mirror.mirrorTestsFor('', () => ['should-not-run']),
    [],
  )
  assert.deepEqual(
    mirror.mirrorTestsFor('src/a.mts', s => [`test/${s}.test.mts`]),
    ['test/src/a.mts.test.mts'],
  )

  const staged = mirror.buildStagedTestFiles(
    [
      'test/direct.test.mts',
      'test/untracked.test.mts',
      'src/widget.mts',
      'src/fuzzed.mts',
    ],
    ['test/untracked.test.mts', 'test/widget-untracked.test.mts'],
    sourcePath => {
      if (sourcePath === 'src/widget.mts') {
        return ['test/widget.test.mts', 'test/widget-untracked.test.mts']
      }
      if (sourcePath === 'src/fuzzed.mts') {
        return ['test/fuzzed.fuzz.test.mts']
      }
      return []
    },
  )
  assert.deepEqual(staged, ['test/direct.test.mts', 'test/widget.test.mts'])
})

test('findMirrorTests handles empty basename and resolves git-tracked mirrors, shards, check-by-name, and direct importers', t => {
  resetMocks(t)
  const root = makeTempDir(t)

  touchFile(root, 'src/widget.mts', 'export const widget = 1\n')
  touchFile(root, 'scripts/repo/check/widget.mts', 'export const ok = true\n')

  touchFile(root, 'test/unit/widget.test.mts', '')
  touchFile(
    root,
    'test/unit/widget-edge.test.mts',
    "import { widget } from '../../src/widget.mts'\n",
  )
  touchFile(root, 'test/unit/widget-unrelated.test.mts', '')
  touchFile(root, 'test/unit/check-widget.test.mts', '')
  touchFile(
    root,
    'test/unit/integration-like.test.mts',
    "import { widget } from '../../src/widget.mts'\n",
  )
  touchFile(
    root,
    'test/unit/widget.spec.mts',
    "import { widget } from '../../src/widget.mts'\n",
  )

  mockState.gitFilesImpl = () => [
    'src/widget.mts',
    'test/unit/widget.test.mts',
    'test/unit/widget-edge.test.mts',
    'test/unit/widget-unrelated.test.mts',
    'test/unit/check-widget.test.mts',
    'test/unit/integration-like.test.mts',
    'test/unit/widget.spec.mts',
    'test/unit/deleted-on-disk.test.mts',
  ]

  assert.deepEqual(mirror.findMirrorTests('.mts', root), [])

  const first = mirror.findMirrorTests('src/widget.mts', root)
  assert.deepEqual(first, [
    'test/unit/check-widget.test.mts',
    'test/unit/integration-like.test.mts',
    'test/unit/widget-edge.test.mts',
    'test/unit/widget.spec.mts',
    'test/unit/widget.test.mts',
  ])

  // Second call hits the per-repo index cache even if gitFiles changes.
  mockState.gitFilesImpl = () => {
    throw new Error('should not be called when cached')
  }
  const second = mirror.findMirrorTests('src/widget.mts', root)
  assert.deepEqual(second, first)
})

test('findMirrorTests falls back to globSync when git ls-files returns empty', t => {
  resetMocks(t)
  const root = makeTempDir(t)

  touchFile(root, 'src/alpha.mts', 'export const a = 1\n')
  touchFile(root, 'packages/sub/test/alpha.test.mts', '')
  touchFile(
    root,
    'packages/sub/test/alpha-shard.test.mts',
    "import { a } from '../../../src/alpha.mts'\n",
  )
  touchFile(root, 'packages/sub/test/plain.spec.mts', '')

  mockState.gitFilesImpl = () => []

  assert.deepEqual(mirror.findMirrorTests('src/alpha.mts', root), [
    'packages/sub/test/alpha-shard.test.mts',
    'packages/sub/test/alpha.test.mts',
  ])
})
