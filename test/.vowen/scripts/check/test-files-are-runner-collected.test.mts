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

interface RunnerCollectedMockState {
  fails: string[]
  isMain: boolean
  listRepoTestFilesOverride?: ((root: string) => Promise<string[]>) | undefined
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

const MOCK_KEY = Symbol.for('vowen.test.testFilesAreRunnerCollected')
const state: RunnerCollectedMockState = {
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
  path.join(SCRIPTS_DIR, 'check/test-files-are-runner-collected.mts'),
).href
const COLLECTION_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'test-support/collection.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:tfrc-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:tfrc-logger' }
      }
      if (specifier === '../test-support/collection.mts') {
        return { shortCircuit: true, url: 'mock:tfrc-collection' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:tfrc-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:tfrc-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:tfrc-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testFilesAreRunnerCollected')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:tfrc-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testFilesAreRunnerCollected')]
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
    if (url === 'mock:tfrc-collection') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realCollection from ${JSON.stringify(COLLECTION_URL)}
          const s = globalThis[Symbol.for('vowen.test.testFilesAreRunnerCollected')]
          export const detectTestFileRunner = realCollection.detectTestFileRunner
          export const RUNNER_LABELS = realCollection.RUNNER_LABELS
          export function readDeclaredTestCommands(root) {
            return s.readDeclaredTestCommandsOverride
              ? s.readDeclaredTestCommandsOverride(root)
              : realCollection.readDeclaredTestCommands(root)
          }
          export function listRepoTestFiles(root) {
            return s.listRepoTestFilesOverride
              ? s.listRepoTestFilesOverride(root)
              : realCollection.listRepoTestFiles(root)
          }
          export function resolveCommandCollection(root, command) {
            return s.resolveCommandCollectionOverride
              ? s.resolveCommandCollectionOverride(root, command)
              : realCollection.resolveCommandCollection(root, command)
          }
        `,
      }
    }
    if (url === 'mock:tfrc-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.testFilesAreRunnerCollected')].isMain
          }
        `,
      }
    }
    if (url === 'mock:tfrc-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testFilesAreRunnerCollected')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  findBarrenCommand,
  findUnreachedFiles,
  main,
  OPT_IN_LANE_MARKER,
  sortCollectionFindings,
} =
  await import('../../../../.vowen/scripts/check/test-files-are-runner-collected.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-runner-collected-'))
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

describe('test-files-are-runner-collected', () => {
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.exitCode = originalExitCode
    state.fails = []
    state.logs = []
    state.listRepoTestFilesOverride = undefined
    state.readDeclaredTestCommandsOverride = undefined
    state.resolveCommandCollectionOverride = undefined
  })

  it('registers entrypoint with runMain', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')
  })

  it('findBarrenCommand flags empty collections with root or non-root base', () => {
    const rootCmd = makeCommand({ runner: 'vitest', script: 'test' })
    const emptyRoot = findBarrenCommand(
      rootCmd,
      {
        base: '.',
        collected: [],
        exclude: [],
        include: ['test/**/*.test.mts'],
      },
      new Map(),
    )
    assert.deepEqual(emptyRoot, {
      detail:
        'drives vitest over include ["test/**/*.test.mts"], which matches no file on disk',
      kind: 'barren-command',
      subject: 'test',
    })

    const subCmd = makeCommand({
      packageDir: 'packages/core',
      runner: 'node',
      script: 'test:unit',
    })
    const emptySub = findBarrenCommand(
      subCmd,
      {
        base: 'packages/core',
        collected: [],
        exclude: [],
        include: ['**/*.test.mts'],
      },
      new Map(),
    )
    assert.match(emptySub!.detail, /\(rooted at packages\/core\)/)
  })

  it('findBarrenCommand flags mismatched-runner collections and allows globals or matching files', () => {
    const cmd = makeCommand({ runner: 'vitest', script: 'cover' })
    const collection: RunnerCollection = {
      base: '.',
      collected: ['test/alpha.test.mts', 'test/beta.test.mts'],
      exclude: [],
      include: ['test/**/*.test.mts'],
    }

    const mismatched = findBarrenCommand(
      cmd,
      collection,
      new Map([
        ['test/alpha.test.mts', 'node'],
        ['test/beta.test.mts', 'custom-runner'],
      ]),
    )
    assert.deepEqual(mismatched, {
      detail:
        'drives vitest and collects 2 file(s), none of which register with it (they import custom-runner, node:test)',
      kind: 'barren-command',
      subject: 'cover',
    })

    assert.equal(
      findBarrenCommand(
        cmd,
        collection,
        new Map([
          ['test/alpha.test.mts', 'node'],
          ['test/beta.test.mts', undefined],
        ]),
      ),
      undefined,
    )
    assert.equal(
      findBarrenCommand(
        cmd,
        collection,
        new Map([
          ['test/alpha.test.mts', 'node'],
          ['test/beta.test.mts', 'vitest'],
        ]),
      ),
      undefined,
    )
  })

  it('findUnreachedFiles classifies orphan and gate-dark files while skipping opted-out files', () => {
    const findings = findUnreachedFiles(
      [
        'test/ok.test.mts',
        'test/orphan.test.mts',
        'test/dark.test.mts',
        'test/opt-in.test.mts',
      ],
      new Set(['test/ok.test.mts', 'test/dark.test.mts']),
      new Set(['test/ok.test.mts']),
      new Set(['test/opt-in.test.mts']),
    )

    assert.deepEqual(findings, [
      {
        detail: 'no declared test or coverage script collects this file',
        kind: 'orphan-file',
        subject: 'test/orphan.test.mts',
      },
      {
        detail:
          'only an opt-in lane script collects this file; the `test` / `cover` gate does not',
        kind: 'gate-dark-file',
        subject: 'test/dark.test.mts',
      },
    ])
  })

  it('sortCollectionFindings orders by kind rank then subject', () => {
    const sorted = sortCollectionFindings([
      { detail: 'd', kind: 'gate-dark-file', subject: 'b.test.mts' },
      { detail: 'd', kind: 'orphan-file', subject: 'z.test.mts' },
      { detail: 'd', kind: 'barren-command', subject: 'test' },
      { detail: 'd', kind: 'orphan-file', subject: 'a.test.mts' },
      { detail: 'd', kind: 'barren-command', subject: 'cover' },
    ])

    assert.deepEqual(
      sorted.map(f => `${f.kind}:${f.subject}`),
      [
        'barren-command:cover',
        'barren-command:test',
        'orphan-file:a.test.mts',
        'orphan-file:z.test.mts',
        'gate-dark-file:b.test.mts',
      ],
    )
  })

  it('main handles repos with no declared commands (scaffolding vs failing)', async t => {
    const root = makeTempDir(t)
    state.setRepoRoot!(root)
    state.readDeclaredTestCommandsOverride = () => []
    state.listRepoTestFilesOverride = async () => []

    await state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.match(state.logs[0]!, /no test files and no test script/)

    state.logs = []
    state.listRepoTestFilesOverride = async () => ['test/orphan.test.mts']
    await main()
    assert.equal(process.exitCode, 1)
    assert.match(
      state.fails[0]!,
      /1 test file\(s\) exist but package\.json declares no script/,
    )
  })

  it('main passes when all test files are gate-collected or opted out', async t => {
    const root = makeTempDir(t)
    writeFile(
      path.join(root, 'test/unit.test.mts'),
      "import { test } from 'vitest'\n",
    )
    writeFile(
      path.join(root, 'test/live.test.mts'),
      `// ${OPT_IN_LANE_MARKER}\nimport { test } from 'vitest'\n`,
    )
    state.setRepoRoot!(root)
    state.readDeclaredTestCommandsOverride = () => [
      makeCommand({ isGate: true, runner: 'vitest', script: 'test' }),
    ]
    state.listRepoTestFilesOverride = async () => [
      'test/unit.test.mts',
      'test/live.test.mts',
    ]
    state.resolveCommandCollectionOverride = async () => ({
      base: '.',
      collected: ['test/unit.test.mts', 'test/helper-not-in-testFiles.mts'],
      exclude: [],
      include: ['test/**/*.test.mts'],
    })

    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(state.fails.length, 0)
    assert.match(
      state.logs[0]!,
      /2 test file\(s\) reachable from 1 declared command\(s\)\./,
    )
  })

  it('main fails and reports barren commands, orphan files, and gate-dark files', async t => {
    const root = makeTempDir(t)
    writeFile(
      path.join(root, 'test/dark.test.mts'),
      "import { test } from 'vitest'\n",
    )
    writeFile(
      path.join(root, 'test/orphan.test.mts'),
      "import { test } from 'vitest'\n",
    )
    state.setRepoRoot!(root)
    state.readDeclaredTestCommandsOverride = () => [
      makeCommand({ isGate: true, runner: 'vitest', script: 'test' }),
      makeCommand({ isGate: false, runner: 'vitest', script: 'test:e2e' }),
    ]
    state.listRepoTestFilesOverride = async () => [
      'test/dark.test.mts',
      'test/orphan.test.mts',
    ]
    state.resolveCommandCollectionOverride = async (_root, cmd) => ({
      base: '.',
      collected: cmd.isGate ? [] : ['test/dark.test.mts'],
      exclude: [],
      include: ['test/**/*.test.mts'],
    })

    await main()
    assert.equal(process.exitCode, 1)
    assert.match(state.fails[0]!, /3 collection defect\(s\)/)
    assert.match(state.fails[1]!, /\[barren-command\] script `test`/)
    assert.match(state.fails[2]!, /\[orphan-file\] test\/orphan\.test\.mts/)
    assert.match(state.fails[3]!, /\[gate-dark-file\] test\/dark\.test\.mts/)
    assert.match(state.fails[4]!, /Fix, per kind:/)
  })
})
