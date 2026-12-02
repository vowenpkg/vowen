import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface ContainedMockState {
  errorMessages: string[]
  logMessages: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
  trackedFiles?: string[] | undefined
}

const MOCK_KEY = Symbol.for('vowen.repository-paths-are-contained.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/repository-paths-are-contained.mts'),
).href
const TRACKED_GLOBS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'fs/tracked-globs.mts'),
).href

const initialRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-repo-contained-init-'),
)

const mockState: ContainedMockState = {
  errorMessages: [],
  logMessages: [],
  repoRoot: initialRepo,
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:repo-contained-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.repository-paths-are-contained.test.mocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:repo-contained-tracked-globs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(TRACKED_GLOBS_URL)}
          const state = globalThis[Symbol.for('vowen.repository-paths-are-contained.test.mocks')]
          export async function collectTrackedFiles(patterns, config) {
            if (state.trackedFiles !== undefined) {
              return state.trackedFiles
            }
            return real.collectTrackedFiles(patterns, config)
          }
        `,
      }
    }
    if (url === 'mock:repo-contained-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.repository-paths-are-contained.test.mocks')]
          export function getScriptArgs() {
            return [...state.scriptArgs]
          }
          export function getScriptLogger() {
            return {
              error: msg => state.errorMessages.push(msg),
              fail: msg => state.errorMessages.push(msg),
              info: msg => state.logMessages.push(msg),
              log: msg => state.logMessages.push(msg),
              warn: msg => state.errorMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:repo-contained-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:repo-contained-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.repository-paths-are-contained.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:repo-contained-paths' }
      }
      if (specifier === '../fs/tracked-globs.mts') {
        return { shortCircuit: true, url: 'mock:repo-contained-tracked-globs' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:repo-contained-script-output' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:repo-contained-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:repo-contained-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { isRepositorySourceScanFile, main, scanRepositorySourceFiles } =
  await import('../../../../.vowen/scripts/check/repository-paths-are-contained.mts')

function writeFixtureFile(
  root: string,
  relPath: string,
  content: string,
): void {
  const fullPath = path.join(root, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
}

afterEach(() => {
  mockState.errorMessages.length = 0
  mockState.logMessages.length = 0
  mockState.scriptArgs = []
  mockState.trackedFiles = undefined
  rmSync(path.join(initialRepo, 'src'), { recursive: true, force: true })
  rmSync(path.join(initialRepo, 'test'), { recursive: true, force: true })
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRepo, { recursive: true, force: true })
})

describe('repository-paths-are-contained', () => {
  it('registers the entrypoint with SCRIPT_META', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('filters out test directories and test/spec files', () => {
    assert.equal(isRepositorySourceScanFile('src/index.mts'), true)
    assert.equal(isRepositorySourceScanFile('src\\nested\\file.ts'), true)
    assert.equal(isRepositorySourceScanFile('test/example.mts'), false)
    assert.equal(isRepositorySourceScanFile('pkg/tests/helper.ts'), false)
    assert.equal(isRepositorySourceScanFile('pkg/__tests__/helper.js'), false)
    assert.equal(isRepositorySourceScanFile('src/index.test.mts'), false)
    assert.equal(isRepositorySourceScanFile('src/index.spec.tsx'), false)
  })

  it('throws when an input path escapes the repository root', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-contained-escape-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.throws(
      () => scanRepositorySourceFiles(dir, ['../outside.mts']),
      /Source input escapes at \.\.\/outside\.mts/,
    )
  })

  it('reports hits and unproven dynamic expressions in scanned files', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-contained-scan-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    writeFixtureFile(dir, 'src/clean.mts', "import './helper.mts'\n")
    writeFixtureFile(dir, 'src/helper.mts', 'export const ok = 1\n')
    writeFixtureFile(dir, 'src/escape.mts', "import '../../outside.mts'\n")
    writeFixtureFile(
      dir,
      'src/dynamic.mts',
      "import { readFileSync } from 'node:fs'\nexport function f(p: string) { return readFileSync(p, 'utf8') }\n",
    )

    const cleanResult = scanRepositorySourceFiles(dir, ['src/clean.mts'])
    assert.equal(cleanResult.escapes.length, 0)
    assert.equal(cleanResult.unproven, 0)

    const mixedResult = scanRepositorySourceFiles(dir, [
      'src/escape.mts',
      'src/dynamic.mts',
    ])
    assert.deepEqual(mixedResult.escapes, [
      { file: 'src/escape.mts', line: 1, target: '../../outside.mts' },
    ])
    assert.equal(mixedResult.unproven, 1)
  })

  it('scans requested files or falls back to collectTrackedFiles in main()', async () => {
    writeFixtureFile(initialRepo, 'src/clean.mts', "import './other.mts'\n")
    writeFixtureFile(initialRepo, 'src/other.mts', 'export const ok = 1\n')
    writeFixtureFile(
      initialRepo,
      'test/ignored.mts',
      "import '../../outside.mts'\n",
    )
    writeFixtureFile(
      initialRepo,
      'src/escape.mts',
      "import '../../outside.mts'\n",
    )
    writeFixtureFile(
      initialRepo,
      'src/dynamic.mts',
      "import { readFileSync } from 'node:fs'\nexport function f(p: string) { return readFileSync(p, 'utf8') }\n",
    )

    mockState.trackedFiles = ['src/clean.mts', 'test/ignored.mts']
    mockState.scriptArgs = ['--flag']
    assert.equal(await mockState.runMainCalls[0]!.fn(), 0)
    assert.deepEqual(mockState.errorMessages, [])
    assert.deepEqual(mockState.logMessages, [])

    mockState.scriptArgs = ['src/escape.mts', 'src/dynamic.mts']
    assert.equal(await main(), 1)
    assert.equal(mockState.errorMessages.length, 1)
    assert.match(
      mockState.errorMessages[0]!,
      /^Repository path escapes at src\/escape\.mts:1: \.\.\/\.\.\/outside\.mts\./,
    )
    assert.equal(mockState.logMessages.length, 1)
    assert.match(
      mockState.logMessages[0]!,
      /left 1 dynamic or unresolved expressions unproven/,
    )
  })
})
