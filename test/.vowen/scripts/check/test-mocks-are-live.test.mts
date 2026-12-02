import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MocksLiveMockState {
  fails: string[]
  groupDepth: number
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<void>; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.testMocksAreLive')
const state: MocksLiveMockState = {
  fails: [],
  groupDepth: 0,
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
  path.join(SCRIPTS_DIR, 'check/test-mocks-are-live.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:mocks-live-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:mocks-live-output' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:mocks-live-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:mocks-live-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:mocks-live-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testMocksAreLive')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:mocks-live-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testMocksAreLive')]
          export function getScriptLogger() {
            return {
              info: msg => s.logs.push(msg),
              log: msg => s.logs.push(msg),
              warn: msg => s.fails.push(msg),
              error: msg => s.fails.push(msg),
              fail: msg => s.fails.push(msg),
              group: () => { s.groupDepth += 1 },
              groupEnd: () => { s.groupDepth -= 1 },
            }
          }
        `,
      }
    }
    if (url === 'mock:mocks-live-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.testMocksAreLive')].isMain
          }
        `,
      }
    }
    if (url === 'mock:mocks-live-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testMocksAreLive')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  collectTestFiles,
  deadMocksIn,
  importedSpecifiers,
  isInsideStringLiteral,
  isMockReached,
  mockedSpecifiers,
  reachableSpecifiers,
} = await import('../../../../.vowen/scripts/check/test-mocks-are-live.mts')

const ORIGINAL_ARGV = process.argv.slice()

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mocks-live-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeTestFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

afterEach(() => {
  state.fails = []
  state.groupDepth = 0
  state.logs = []
  state.setRepoRoot?.('')
  process.argv = ORIGINAL_ARGV.slice()
  process.exitCode = undefined
})

describe('test-mocks-are-live string and specifier helpers', () => {
  it('registers main with runMain when loaded as main module', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')
  })

  it('detects string literal context with quotes and escapes in isInsideStringLiteral', () => {
    const insideSingle = "const text = 'escaped \\' vi.mock(\"x\")'"
    assert.equal(
      isInsideStringLiteral(insideSingle, insideSingle.indexOf('vi.mock')),
      true,
    )

    const insideTemplate = 'const text = `prefix vi.mock("x")`'
    assert.equal(
      isInsideStringLiteral(insideTemplate, insideTemplate.indexOf('vi.mock')),
      true,
    )

    const outsideAfterClosed =
      'const text = "ok";\nconst y = "done"; vi.mock("x")'
    assert.equal(
      isInsideStringLiteral(
        outsideAfterClosed,
        outsideAfterClosed.indexOf('vi.mock'),
      ),
      false,
    )
  })

  it('extracts mockedSpecifiers while ignoring matches inside string literals', () => {
    const source = [
      `const sample = "vi.mock('fixture-ignored')"`,
      `vi.mock('pkg-alpha')`,
      `vi . mock ( import ( "pkg-beta" ) )`,
      `vi.mock(\`@example/pkg-gamma\`)`,
    ].join('\n')

    assert.deepEqual(mockedSpecifiers(source), [
      'pkg-alpha',
      'pkg-beta',
      '@example/pkg-gamma',
    ])
  })

  it('extracts static, side-effect, and dynamic importedSpecifiers', () => {
    const source = [
      `import alpha from 'pkg-alpha'`,
      `import 'pkg-side-effect'`,
      `const mod = await import('./helper.mts')`,
    ].join('\n')

    assert.deepEqual(importedSpecifiers(source), [
      'pkg-alpha',
      'pkg-side-effect',
      './helper.mts',
    ])
  })

  it('matches package boundaries in isMockReached', () => {
    const reachable = new Set(['@example/pkg/sub', '@example/core'])
    assert.equal(isMockReached('@example/pkg', reachable), true)
    assert.equal(isMockReached('@example/core/utils', reachable), true)
    assert.equal(isMockReached('@example/core', reachable), true)
    assert.equal(isMockReached('@example/pkg-other', reachable), false)
    assert.equal(isMockReached('unrelated', reachable), false)
  })
})

describe('reachableSpecifiers, deadMocksIn, and collectTestFiles', () => {
  it('walks relative imports up to MAX_DEPTH, handles cycles, and ignores missing files', t => {
    const root = makeTempDir(t)
    const testFile = path.join(root, 'test/sample.test.mts')
    writeTestFile(
      testFile,
      [
        `import { hopOne } from './hop-one'`,
        `import { exact } from './exact.mts'`,
        `import 'bare-depth-0'`,
      ].join('\n'),
    )
    writeTestFile(path.join(root, 'test/exact.mts'), `export const exact = 1\n`)
    writeTestFile(
      path.join(root, 'test/hop-one.mts'),
      `import { hopTwo } from './hop-two'\nimport 'bare-depth-1'\n`,
    )
    writeTestFile(
      path.join(root, 'test/hop-two.ts'),
      `import { hopThree } from './hop-three'\nimport 'bare-depth-2'\n`,
    )
    writeTestFile(
      path.join(root, 'test/hop-three.mjs'),
      [
        `import { sub } from './sub'`,
        `import './hop-one.mts'`,
        `import './missing-relative'`,
        `import 'bare-depth-3'`,
      ].join('\n'),
    )
    writeTestFile(
      path.join(root, 'test/sub/index.mts'),
      `import 'bare-depth-4'\nexport const sub = true\n`,
    )

    const reachable = reachableSpecifiers(testFile)
    assert.deepEqual([...reachable].toSorted(), [
      'bare-depth-0',
      'bare-depth-1',
      'bare-depth-2',
      'bare-depth-3',
    ])

    const missingReachable = reachableSpecifiers(
      path.join(root, 'test/does-not-exist.test.mts'),
    )
    assert.equal(missingReachable.size, 0)
  })

  it('ignores node builtins and relative mocks in deadMocksIn', t => {
    const root = makeTempDir(t)
    state.setRepoRoot?.(root)
    const testFile = path.join(root, 'test/unit/check.test.mts')
    const source = [
      `vi.mock('node:fs')`,
      `vi.mock('./helper.mts')`,
      `vi.mock('live-pkg')`,
      `vi.mock('dead-pkg')`,
    ].join('\n')

    const dead = deadMocksIn(testFile, source, new Set(['live-pkg']))
    assert.deepEqual(dead, [
      { file: 'test/unit/check.test.mts', specifier: 'dead-pkg' },
    ])
  })

  it('collects sorted test files while skipping ignored dirs and missing roots', t => {
    const root = makeTempDir(t)
    writeTestFile(path.join(root, 'test/zeta.test.mts'), '')
    writeTestFile(path.join(root, 'test/alpha.spec.ts'), '')
    writeTestFile(path.join(root, 'test/helper.mts'), '')
    writeTestFile(path.join(root, 'node_modules/pkg/ignored.test.mts'), '')
    writeTestFile(path.join(root, '.git/ignored.test.mts'), '')
    writeTestFile(path.join(root, 'dist/ignored.test.mts'), '')

    assert.deepEqual(collectTestFiles(root), [
      path.join(root, 'test/alpha.spec.ts'),
      path.join(root, 'test/zeta.test.mts'),
    ])
    assert.deepEqual(collectTestFiles(path.join(root, 'missing-dir')), [])
  })
})

describe('main entrypoint execution', () => {
  it('passes when all mocks are live, logs unless --quiet, and skips unreadable test files', async t => {
    const root = makeTempDir(t)
    state.setRepoRoot?.(root)
    writeTestFile(
      path.join(root, 'test/no-mocks.test.mts'),
      `import 'node:path'\n`,
    )
    writeTestFile(
      path.join(root, 'test/live.test.mts'),
      `import 'live-pkg'\nvi.mock('live-pkg')\n`,
    )
    symlinkSync(
      path.join(root, 'nonexistent-target.mts'),
      path.join(root, 'test/broken.test.mts'),
    )

    const runMainFn = state.runMainCalls[0]!.fn
    process.argv = ['node', 'test-mocks-are-live.mts']
    await runMainFn()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(state.logs, [
      'test-mocks-are-live: every vi.mock names a reachable module.',
    ])

    state.logs = []
    process.argv = ['node', 'test-mocks-are-live.mts', '--quiet']
    await runMainFn()
    assert.equal(process.exitCode, 0)
    assert.equal(state.logs.length, 0)
  })

  it('fails and logs details when dead mocks exist', async t => {
    const root = makeTempDir(t)
    state.setRepoRoot?.(root)
    writeTestFile(
      path.join(root, 'test/dead.test.mts'),
      `vi.mock('stale-pkg')\n`,
    )

    const runMainFn = state.runMainCalls[0]!.fn
    process.argv = ['node', 'test-mocks-are-live.mts']
    await runMainFn()

    assert.equal(process.exitCode, 1)
    assert.equal(state.groupDepth, 0)
    assert.equal(state.fails.length, 5)
    assert.match(state.fails[0]!, /1 dead mock\(s\)/)
    assert.equal(state.fails[1], 'test/dead.test.mts: stale-pkg')
  })
})
