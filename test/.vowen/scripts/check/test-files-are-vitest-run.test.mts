import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'
import type {
  RunnerCollection,
  TestCommand,
} from '../../../../.vowen/scripts/test-support/collection.mts'

interface VitestRunMockState {
  fails: string[]
  isMain: boolean
  logs: string[]
  readDeclaredTestCommandsOverride?:
    | ((root: string) => TestCommand[])
    | undefined
  repoRoot: string
  resolveCommandCollectionOverride?:
    | ((root: string, command: TestCommand) => Promise<RunnerCollection>)
    | undefined
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.testFilesAreVitestRun')
const state: VitestRunMockState = {
  fails: [],
  isMain: true,
  logs: [],
  repoRoot: '',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/test-files-are-vitest-run.mts'),
).href
const COLLECTION_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'test-support/collection.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:tfvr-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:tfvr-logger' }
      }
      if (specifier === '../test-support/collection.mts') {
        return { shortCircuit: true, url: 'mock:tfvr-collection' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:tfvr-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:tfvr-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:tfvr-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testFilesAreVitestRun')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:tfvr-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testFilesAreVitestRun')]
          export function getScriptLogger() {
            return {
              error: msg => s.fails.push(msg),
              fail: msg => s.fails.push(msg),
              info: msg => s.logs.push(msg),
              log: msg => s.logs.push(msg),
              warn: msg => s.fails.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:tfvr-collection') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realCollection from ${JSON.stringify(COLLECTION_URL)}
          const s = globalThis[Symbol.for('vowen.test.testFilesAreVitestRun')]
          export const detectTestFileRunner = realCollection.detectTestFileRunner
          export const RUNNER_LABELS = realCollection.RUNNER_LABELS
          export function readDeclaredTestCommands(root) {
            return s.readDeclaredTestCommandsOverride
              ? s.readDeclaredTestCommandsOverride(root)
              : realCollection.readDeclaredTestCommands(root)
          }
          export function resolveCommandCollection(root, command) {
            return s.resolveCommandCollectionOverride
              ? s.resolveCommandCollectionOverride(root, command)
              : realCollection.resolveCommandCollection(root, command)
          }
        `,
      }
    }
    if (url === 'mock:tfvr-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.testFilesAreVitestRun')].isMain
          }
        `,
      }
    }
    if (url === 'mock:tfvr-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testFilesAreVitestRun')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { EXEMPT_MARKER, main, scanFile } =
  await import('../../../../.vowen/scripts/check/test-files-are-vitest-run.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vitest-run-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function makeCommand(overrides: Partial<TestCommand> = {}): TestCommand {
  return {
    command: 'vitest run',
    configPath: undefined,
    isGate: true,
    packageDir: '.',
    runner: 'vitest',
    script: 'test',
    ...overrides,
  }
}

describe('test-files-are-vitest-run', () => {
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.exitCode = originalExitCode
    state.fails = []
    state.logs = []
    state.readDeclaredTestCommandsOverride = undefined
    state.resolveCommandCollectionOverride = undefined
  })

  it('registers entrypoint with runMain', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')
  })

  it('scanFile allows vitest, globals/helpers, and exempt fixtures, and flags other runners', () => {
    assert.deepEqual(
      scanFile('test/vitest.test.mts', "import { it } from 'vitest'\n"),
      [],
    )
    assert.deepEqual(
      scanFile('test/globals.test.mts', 'describe("globals", () => {})\n'),
      [],
    )
    assert.deepEqual(
      scanFile(
        'test/fixture.test.mts',
        `// ${EXEMPT_MARKER}\nimport { it } from 'node:test'\n`,
      ),
      [],
    )
    assert.deepEqual(
      scanFile('test/node.test.mts', "import { it } from 'node:test'\n"),
      [{ file: 'test/node.test.mts', runner: 'node' }],
    )
    assert.deepEqual(
      scanFile('test/bun.test.mts', "import { test } from 'bun:test'\n"),
      [{ file: 'test/bun.test.mts', runner: 'bun' }],
    )
  })

  it('main returns 0 immediately when no vitest command is declared', async t => {
    const root = makeTempDir(t)
    state.setRepoRoot!(root)
    state.readDeclaredTestCommandsOverride = () => [
      makeCommand({ runner: 'node', script: 'test' }),
    ]

    await state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.equal(
      state.logs[0],
      '[test-files-are-vitest-run] no vitest command declared.',
    )
  })

  it('main passes when all vitest-collected files register through vitest or are exempt', async t => {
    const root = makeTempDir(t)
    writeFile(
      path.join(root, 'test/alpha.test.mts'),
      "import { it } from 'vitest'\n",
    )
    writeFile(
      path.join(root, 'test/beta.test.mts'),
      `// ${EXEMPT_MARKER}\nimport { it } from 'node:test'\n`,
    )
    state.setRepoRoot!(root)
    state.readDeclaredTestCommandsOverride = () => [
      makeCommand({ runner: 'vitest', script: 'test' }),
    ]
    state.resolveCommandCollectionOverride = async () => ({
      base: '.',
      collected: ['test/beta.test.mts', 'test/alpha.test.mts'],
      exclude: [],
      include: ['test/**/*.test.mts'],
    })

    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(state.fails.length, 0)
    assert.equal(
      state.logs[0],
      '[test-files-are-vitest-run] all test files use the vitest runner.',
    )
  })

  it('main fails with sorted findings when vitest collects files importing other runners', async t => {
    const root = makeTempDir(t)
    writeFile(
      path.join(root, 'test/zeta.test.mts'),
      "import { it } from 'node:test'\n",
    )
    writeFile(
      path.join(root, 'test/alpha.test.mts'),
      "import { test } from 'bun:test'\n",
    )
    state.setRepoRoot!(root)
    state.readDeclaredTestCommandsOverride = () => [
      makeCommand({ runner: 'vitest', script: 'test' }),
      makeCommand({ runner: 'vitest', script: 'cover' }),
    ]
    state.resolveCommandCollectionOverride = async (_root, cmd) => ({
      base: '.',
      collected:
        cmd.script === 'test'
          ? ['test/zeta.test.mts']
          : ['test/alpha.test.mts', 'test/zeta.test.mts'],
      exclude: [],
      include: ['test/**/*.test.mts'],
    })

    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 4)
    assert.match(state.fails[0]!, /2 test file\(s\) register through another/)
    assert.equal(state.fails[1], '  test/alpha.test.mts — imports bun:test')
    assert.equal(state.fails[2], '  test/zeta.test.mts — imports node:test')
    assert.match(
      state.fails[3]!,
      /Fix: import \{ describe, test \} from 'vitest'/,
    )
  })
})
