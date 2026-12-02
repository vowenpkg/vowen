import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MirrorNamedMockState {
  debugs: Array<[string, string]>
  fails: string[]
  groupDepth: number
  isMain: boolean
  logs: string[]
  mirrorWrites: Array<[string, string]>
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
  warns: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.testsAreMirrorNamed')
const state: MirrorNamedMockState = {
  debugs: [],
  fails: [],
  groupDepth: 0,
  isMain: true,
  logs: [],
  mirrorWrites: [],
  repoRoot: '',
  runMainCalls: [],
  warns: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/tests-are-mirror-named.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:mirror-named-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:mirror-named-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:mirror-named-debug' }
      }
      if (specifier === '../fs/mirror-lock.mts') {
        return { shortCircuit: true, url: 'mock:mirror-named-mirror-lock' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:mirror-named-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:mirror-named-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:mirror-named-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testsAreMirrorNamed')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:mirror-named-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testsAreMirrorNamed')]
          export function getScriptLogger() {
            return {
              error: msg => s.fails.push(msg),
              fail: msg => s.fails.push(msg),
              group: () => { s.groupDepth += 1 },
              groupEnd: () => { s.groupDepth -= 1 },
              info: msg => s.logs.push(msg),
              log: msg => s.logs.push(msg),
              warn: msg => s.warns.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:mirror-named-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testsAreMirrorNamed')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:mirror-named-mirror-lock') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testsAreMirrorNamed')]
          export function writeThroughMirrorLock(filePath, content) {
            s.mirrorWrites.push([filePath, content])
          }
        `,
      }
    }
    if (url === 'mock:mirror-named-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.testsAreMirrorNamed')].isMain
          }
        `,
      }
    }
    if (url === 'mock:mirror-named-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testsAreMirrorNamed')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  classifyTest,
  collectTestMirrorViolations,
  firstPartyImports,
  hasMirrorExemptMarker,
  isBlessedVariant,
  isCheckByName,
  main,
  matchesShard,
  scanRepo,
  scanTestMirrors,
} = await import('../../../../.vowen/scripts/check/tests-are-mirror-named.mts')

function writeFile(filePath: string, content = ''): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mirror-named-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe('tests-are-mirror-named', () => {
  const originalExitCode = process.exitCode
  const originalArgv = [...process.argv]

  afterEach(() => {
    state.debugs = []
    state.fails = []
    state.groupDepth = 0
    state.logs = []
    state.mirrorWrites = []
    state.warns = []
    process.exitCode = originalExitCode
    process.argv = [...originalArgv]
  })

  it('registers entrypoint with runMain when loaded as main module', t => {
    const dir = makeTempDir(t)
    state.setRepoRoot?.(dir)
    process.argv = ['node', 'tests-are-mirror-named.mts', '--quiet']
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')
    const res = state.runMainCalls[0]?.fn() as { exitCode: number }
    assert.equal(res.exitCode, 0)
  })

  it('detects file-level mirror exempt markers on the first line', () => {
    assert.equal(
      hasMirrorExemptMarker(
        '// oxlint-disable socket/tests-are-mirror-named -- exercises cross-cutting feature\nimport "./a"',
      ),
      true,
    )
    assert.equal(
      hasMirrorExemptMarker(
        '// oxlint-disable socket/tests-are-mirror-named -- reason\r\n',
      ),
      true,
    )
    assert.equal(
      hasMirrorExemptMarker(
        '// oxlint-disable socket/tests-are-mirror-named --   \n',
      ),
      false,
    )
    assert.equal(
      hasMirrorExemptMarker(
        '\n// oxlint-disable socket/tests-are-mirror-named -- second-line\n',
      ),
      false,
    )
    assert.equal(hasMirrorExemptMarker(''), false)
  })

  it('extracts runtime first-party imports and filters mocks, types, externals, and out-of-repo paths', t => {
    const dir = makeTempDir(t)
    const testDir = path.join(dir, 'test/repo/unit/src')
    const content = [
      "import assert from 'node:assert/strict'",
      "import type { Foo } from '../../../../src/types-only.mts'",
      "import { type Bar, type Baz } from '../../../../src/spec-types.mts'",
      "import { type Mixed, realFn } from '../../../../src/real-a.mts'",
      "import '../../../../src/real-a.mts'",
      "export { helper } from '../../../../src/real-b.mts'",
      "export * from '../../../../tools/tool-a.mts'",
      "export type { T } from '../../../../src/export-type.mts'",
      'export const local = 1',
      "const dyn = await import('../../../../.config/cfg.mts')",
      "import outside from '../../../../../../outside-repo/x.mts'",
      "import docs from '../../../../docs/guide.md'",
      "vi.mock('../../../../src/mocked-only.mts', () => ({}))",
      "vi.doMock(await import('../../../../src/do-mocked-dyn.mts'))",
      'vi.unmock()',
      'other.mock()',
    ].join('\n')

    const imports = firstPartyImports(content, testDir, dir)
    assert.deepEqual(imports, [
      'src/real-a.mts',
      'src/real-b.mts',
      'tools/tool-a.mts',
      '.config/cfg.mts',
    ])
  })

  it('parses JSX test files via tsx fallback and throws SyntaxError on invalid syntax', t => {
    const dir = makeTempDir(t)
    const testDir = path.join(dir, 'test/repo/unit/src')
    const jsxContent = [
      "import { Widget } from '../../../../src/widget.tsx'",
      'const el = <Widget />',
      'export default el',
    ].join('\n')
    assert.deepEqual(firstPartyImports(jsxContent, testDir, dir), [
      'src/widget.tsx',
    ])

    assert.throws(
      () => firstPartyImports('const broken = (;', testDir, dir),
      SyntaxError,
    )
  })

  it('matches shards, blessed variants, and check-by-name files', t => {
    const dir = makeTempDir(t)
    assert.equal(matchesShard('foo', ['foo', 'bar']), true)
    assert.equal(matchesShard('foo-edge', ['foo']), true)
    assert.equal(matchesShard('other', ['foo']), false)

    assert.equal(isBlessedVariant('my-rule', ['tools/my-rule/index.mts']), true)
    assert.equal(
      isBlessedVariant('my-rule-extra', ['tools/my-rule/index.mts']),
      true,
    )
    assert.equal(
      isBlessedVariant('my-hook', ['.claude/hooks/my-hook/install.mts']),
      true,
    )
    assert.equal(isBlessedVariant('root-index', ['src/index.mts']), false)
    assert.equal(isBlessedVariant('install', ['src/install.mts']), false)

    writeFile(path.join(dir, '.vowen/scripts/check/alpha.mts'), '')
    writeFile(path.join(dir, 'scripts/repo/check/beta.mts'), '')
    assert.equal(isCheckByName('alpha', dir), false)
    assert.equal(isCheckByName('check-alpha', dir), true)
    assert.equal(isCheckByName('check-beta', dir), true)
    assert.equal(isCheckByName('check-gamma', dir), false)
  })

  it('classifies tests across exempt, subject-owned, direct-check, shard, blessed, rename, and split paths', t => {
    const dir = makeTempDir(t)
    writeFile(path.join(dir, '.vowen/scripts/check/by-name.mts'), '')

    assert.equal(
      classifyTest('test/repo/integration/src/a.test.mts', ['src/a.mts'], dir)
        .kind,
      'exempt',
    )
    assert.equal(
      classifyTest('test/repo/e2e/src/a.test.mts', ['src/a.mts'], dir).kind,
      'exempt',
    )
    assert.equal(
      classifyTest('test/repo/unit/src/a.test.mts', [], dir).kind,
      'exempt',
    )

    // Subject sources routed through classifyTestPath
    assert.equal(
      classifyTest('test/repo/unit/a.test.mts', ['src/a.mts'], dir).kind,
      'conforming',
    )
    const moveRes = classifyTest(
      'test/repo/unit/other/a.test.mts',
      ['src/a.mts'],
      dir,
    )
    assert.equal(moveRes.kind, 'rename')
    assert.equal(moveRes.detail, 'test/repo/unit/a.test.mts')

    const exactMatchWithIncidental = classifyTest(
      'test/repo/unit/a.test.mts',
      ['src/a.mts', 'src/b.mts'],
      dir,
    )
    assert.equal(exactMatchWithIncidental.kind, 'conforming')

    // directCheckMirror fallback when subjectSources is empty (e.g. .mtsx extension)
    assert.equal(
      classifyTest(
        'test/vowen/unit/check/foo.test.mts',
        ['scripts/vowen/check/foo.mtsx'],
        dir,
      ).kind,
      'conforming',
    )
    assert.equal(
      classifyTest(
        'test/vowen/unit/check/foo-extra.test.mts',
        ['scripts/vowen/check/foo.mtsx'],
        dir,
      ).kind,
      'conforming',
    )
    const checkPrefixed = classifyTest(
      'test/unit/check/check-foo-extra.test.mts',
      ['scripts/repo/check/foo.mtsx'],
      dir,
    )
    assert.equal(checkPrefixed.kind, 'rename')
    assert.equal(
      checkPrefixed.detail,
      'test/unit/check/check-foo-extra.test.mts → test/unit/check/foo-extra.test.mts',
    )
    const wrongCheckName = classifyTest(
      'test/unit/check/bar.test.mts',
      ['scripts/vowen/check/foo.mtsx'],
      dir,
    )
    assert.equal(wrongCheckName.kind, 'rename')
    assert.equal(
      wrongCheckName.detail,
      'test/unit/check/bar.test.mts → test/unit/check/foo.test.mts',
    )

    // Non-subject SOURCE_ROOTS (tools, .claude, .config, .git-hooks)
    assert.equal(
      classifyTest('test/unit/tool-a.test.mts', ['tools/tool-a.mts'], dir).kind,
      'conforming',
    )
    assert.equal(
      classifyTest(
        'test/unit/check-lint.test.mts',
        ['tools/check/lint.mts'],
        dir,
      ).kind,
      'conforming',
    )
    assert.equal(
      classifyTest(
        'test/unit/my-rule.test.mts',
        ['.claude/rules/my-rule/index.mts'],
        dir,
      ).kind,
      'conforming',
    )
    assert.equal(
      classifyTest(
        'test/unit/check-by-name.test.mts',
        ['.config/helper.mts'],
        dir,
      ).kind,
      'conforming',
    )

    const singleRename = classifyTest(
      'test/unit/wrong.test.mts',
      ['.config/helper.mts'],
      dir,
    )
    assert.deepEqual(singleRename, {
      kind: 'rename',
      detail: 'wrong → helper',
      sources: ['.config/helper.mts'],
    })

    const multiSplit = classifyTest(
      'test/unit/wrong.test.mts',
      ['.config/a.mts', '.git-hooks/b.mts'],
      dir,
    )
    assert.deepEqual(multiSplit, {
      kind: 'split',
      detail: '.config/a.mts, .git-hooks/b.mts',
      sources: ['.config/a.mts', '.git-hooks/b.mts'],
    })
  })

  it('scans repo mirrors, handles unreadable files, exempt markers, and baselines', t => {
    const dir = makeTempDir(t)
    writeFile(path.join(dir, 'tools/alpha.mts'), 'export const a = 1\n')
    writeFile(path.join(dir, 'tools/beta.mts'), 'export const b = 1\n')
    writeFile(
      path.join(dir, 'test/unit/wrong-alpha.test.mts'),
      "import { a } from '../../tools/alpha.mts'\n",
    )
    writeFile(
      path.join(dir, 'test/unit/wrong-split.test.mts'),
      [
        "import { a } from '../../tools/alpha.mts'",
        "import { b } from '../../tools/beta.mts'",
      ].join('\n'),
    )
    writeFile(
      path.join(dir, 'test/unit/exempt-marker.test.mts'),
      [
        '// oxlint-disable socket/tests-are-mirror-named -- intentional shared helper test',
        "import { a } from '../../tools/alpha.mts'",
      ].join('\n'),
    )
    // Directory named *.test.mts triggers readFileSync EISDIR catch branch in scanTestMirrors
    mkdirSync(path.join(dir, 'test/unit/dir-entry.test.mts'), {
      recursive: true,
    })

    const defaultScan = scanTestMirrors(dir)
    assert.equal(defaultScan.violations.length, 2)
    assert.deepEqual(scanRepo(dir), defaultScan.violations)

    const pathScan = scanTestMirrors(dir, { enforcePaths: true })
    assert.equal(pathScan.violations.length, 2)

    // Baseline missing -> all violations returned
    assert.equal(collectTestMirrorViolations(dir).length, 2)

    // Baseline non-array JSON -> falls back to empty set
    writeFile(path.join(dir, '.config/repo/tests-mirror-baseline.json'), '{}')
    assert.equal(collectTestMirrorViolations(dir).length, 2)

    // Baseline filters matching violation
    writeFile(
      path.join(dir, '.config/repo/tests-mirror-baseline.json'),
      JSON.stringify(['test/unit/wrong-alpha.test.mts']),
    )
    const filtered = collectTestMirrorViolations(dir)
    assert.equal(filtered.length, 1)
    assert.equal(filtered[0]?.testPath, 'test/unit/wrong-split.test.mts')

    // Invalid JSON baseline -> falls back to empty set
    writeFile(path.join(dir, '.config/repo/tests-mirror-baseline.json'), '{bad')
    assert.equal(collectTestMirrorViolations(dir).length, 2)
  })

  it('runs main across default, --quiet, --strict, --update, and --paths modes', t => {
    const dir = makeTempDir(t)
    state.setRepoRoot?.(dir)

    // Clean repo: default mode logs debug success; --quiet suppresses it
    process.argv = ['node', 'tests-are-mirror-named.mts']
    assert.equal(main().exitCode, 0)
    assert.equal(state.debugs.length, 1)

    state.debugs = []
    process.argv = ['node', 'tests-are-mirror-named.mts', '--quiet']
    assert.equal(main().exitCode, 0)
    assert.equal(state.debugs.length, 0)

    // Clean repo with --paths
    process.argv = ['node', 'tests-are-mirror-named.mts', '--paths']
    assert.equal(main().exitCode, 0)

    // --paths --update throws
    process.argv = ['node', 'tests-are-mirror-named.mts', '--paths', '--update']
    assert.throws(() => main(), /Cannot update a test-path baseline/)

    // Add a misplaced test + stale baseline entry
    writeFile(path.join(dir, 'src/mod.mts'), 'export const x = 1\n')
    writeFile(
      path.join(dir, 'test/repo/unit/wrong-dir/mod.test.mts'),
      "import { x } from '../../../../src/mod.mts'\n",
    )
    writeFile(
      path.join(dir, '.config/repo/tests-mirror-baseline.json'),
      JSON.stringify(['test/repo/unit/stale.test.mts']),
    )

    // Non-strict warns and returns 0
    process.argv = ['node', 'tests-are-mirror-named.mts']
    assert.equal(main().exitCode, 0)
    assert.ok(state.warns.some(w => w.includes('stale baseline')))
    assert.ok(state.warns.some(w => w.includes('off-convention')))
    assert.equal(state.groupDepth, 0)
    assert.ok(state.logs.some(l => l.includes('Mirror source directories')))

    // Strict fails and sets exitCode = 1
    state.fails = []
    state.warns = []
    process.argv = ['node', 'tests-are-mirror-named.mts', '--strict', '--quiet']
    assert.equal(main().exitCode, 1)
    assert.equal(process.exitCode, 1)
    assert.ok(state.fails.some(f => f.includes('off-convention')))

    // --update writes baseline via writeThroughMirrorLock
    state.debugs = []
    process.argv = ['node', 'tests-are-mirror-named.mts', '--update']
    assert.equal(main().exitCode, 0)
    assert.equal(state.mirrorWrites.length, 1)
    assert.equal(
      state.mirrorWrites[0]?.[0],
      '.config/repo/tests-mirror-baseline.json',
    )
    assert.ok(state.mirrorWrites[0]?.[1].includes('wrong-dir/mod.test.mts'))
    assert.ok(state.debugs.some(([, msg]) => msg.includes('baseline updated')))

    // --paths fails on misplaced src test (with and without --quiet)
    state.fails = []
    process.argv = ['node', 'tests-are-mirror-named.mts', '--paths']
    assert.equal(main().exitCode, 1)
    assert.ok(state.fails.some(f => f.includes('Test path policy failed')))

    state.fails = []
    process.argv = ['node', 'tests-are-mirror-named.mts', '--paths', '--quiet']
    assert.equal(main().exitCode, 1)
    assert.equal(state.fails.length, 0)
  })
})
