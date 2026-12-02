import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockLoggerCall {
  level: 'error' | 'fail' | 'warn'
  message: string
}

interface IsolatedMockState {
  debugs: Array<[string, string]>
  isMain: boolean
  loggerCalls: MockLoggerCall[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const initRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-test-spawns-isolated-init-'),
)

const MOCK_KEY = Symbol.for('vowen.test.testSpawnsAreIsolated')
const state: IsolatedMockState = {
  debugs: [],
  isMain: true,
  loggerCalls: [],
  repoRoot: initRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/test-spawns-are-isolated.mts',
  ),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:tsi-paths' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:tsi-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:tsi-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:tsi-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:tsi-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:tsi-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testSpawnsAreIsolated')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:tsi-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testSpawnsAreIsolated')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:tsi-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.testSpawnsAreIsolated')].isMain
          }
        `,
      }
    }
    if (url === 'mock:tsi-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testSpawnsAreIsolated')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:tsi-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testSpawnsAreIsolated')]
          export function getScriptLogger() {
            return {
              warn(message) { s.loggerCalls.push({ level: 'warn', message }) },
              fail(message) { s.loggerCalls.push({ level: 'fail', message }) },
              error(message) { s.loggerCalls.push({ level: 'error', message }) },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { TEST_GLOBS, applyHoists, hoistScrubCall, main, scanTestTree } =
  await import('../../../../.vowen/scripts/check/test-spawns-are-isolated.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tsi-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeText(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

describe('test-spawns-are-isolated', () => {
  const originalArgv = process.argv
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.argv = originalArgv
    process.exitCode = originalExitCode
    state.debugs = []
    state.loggerCalls = []
    state.setRepoRoot?.(initRoot)
  })

  after(() => {
    delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
    hooks.deregister()
    rmSync(initRoot, { recursive: true, force: true })
  })

  it('wires main entrypoint via runMain when executed as main module', t => {
    assert.equal(state.runMainCalls.length, 1)
    const entry = state.runMainCalls[0]!
    assert.equal(entry.meta.json, 'result')
    assert.match(entry.meta.help, /--fix/)
    assert.match(entry.meta.help, /--quiet/)
    assert.equal(TEST_GLOBS.length, 4)

    const root = makeTempDir(t)
    state.setRepoRoot?.(root)
    process.argv = ['node', 'script.mts', '--quiet']
    entry.fn()
    assert.equal(state.debugs.length, 0)
  })

  it('hoistScrubCall handles non-scrub rules, invalid lines, missing functions, ordering, mid-chain sets, and clean hoists', () => {
    assert.equal(
      hoistScrubCall('fn a() {}', {
        detail: 'probe',
        line: 1,
        rule: 'probes-are-isolated',
        where: 'a',
      }),
      undefined,
    )

    assert.equal(
      hoistScrubCall('fn a() {}\n', {
        detail: 'out of bounds',
        line: 99,
        rule: 'scrub-before-override',
        where: 'a',
      }),
      undefined,
    )

    // Non-bare call statement (chained or assignment) is left alone.
    assert.equal(
      hoistScrubCall(
        [
          'fn a() {',
          '  cmd.env("NPM_CONFIG_CACHE", dir);',
          '  cmd.env("X", "1").env_remove("NPM_CONFIG_CACHE");',
          '}',
        ].join('\n'),
        {
          detail: 'chained',
          line: 3,
          rule: 'scrub-before-override',
          where: 'a',
        },
      ),
      undefined,
    )

    // Line outside any function is left alone.
    assert.equal(
      hoistScrubCall('scrub_env();', {
        detail: 'top-level',
        line: 1,
        rule: 'scrub-before-override',
        where: 'top',
      }),
      undefined,
    )

    // Function with no envSetKey or where scrub is already before first set.
    assert.equal(
      hoistScrubCall(['fn a() {', '  scrub_env();', '}'].join('\n'), {
        detail: 'no set',
        line: 2,
        rule: 'scrub-before-override',
        where: 'a',
      }),
      undefined,
    )
    assert.equal(
      hoistScrubCall(
        [
          'fn a() {',
          '  scrub_env();',
          '  cmd.env("NPM_CONFIG_CACHE", dir);',
          '}',
        ].join('\n'),
        {
          detail: 'already before',
          line: 2,
          rule: 'scrub-before-override',
          where: 'a',
        },
      ),
      undefined,
    )

    // Mid-chain env write cannot be hoisted safely.
    assert.equal(
      hoistScrubCall(
        [
          'fn a() {',
          '  Command::new("npm")',
          '    .env("NPM_CONFIG_CACHE", dir);',
          '  scrub_env();',
          '}',
        ].join('\n'),
        {
          detail: 'mid-chain',
          line: 4,
          rule: 'scrub-before-override',
          where: 'a',
        },
      ),
      undefined,
    )

    // Mechanical hoist moves bare scrub call above statement-level env write.
    const source = [
      'fn a() {',
      '  let mut cmd = Command::new("npm");',
      '  cmd.env("NPM_CONFIG_CACHE", dir);',
      '  cache_env::scrub(&mut cmd);',
      '}',
    ].join('\n')
    const rewritten = hoistScrubCall(source, {
      detail: 'hoistable',
      line: 4,
      rule: 'scrub-before-override',
      where: 'a',
    })
    assert.equal(
      rewritten,
      [
        'fn a() {',
        '  let mut cmd = Command::new("npm");',
        '  cache_env::scrub(&mut cmd);',
        '  cmd.env("NPM_CONFIG_CACHE", dir);',
        '}',
      ].join('\n'),
    )
  })

  it('scanTestTree finds smells sorted by file and skips ignored directories', t => {
    const root = makeTempDir(t)
    assert.deepEqual(scanTestTree(root), [])

    // Ignored fixtures tree should not be reported.
    writeText(
      path.join(root, 'test/fixtures/bad.test.mts'),
      'function bad() { spawn("npm", ["--version"]); }\n',
    )
    // Clean isolated test should not be reported.
    writeText(
      path.join(root, 'test/clean.test.mts'),
      'function ok() { isolate(cmd); spawn("npm", ["install"]); }\n',
    )
    // Two dirty files in reverse lexicographical order to verify sorting.
    writeText(
      path.join(root, 'tests/zeta_test.rs'),
      'fn z() {\n  Command::new("npm");\n}\n',
    )
    writeText(
      path.join(root, 'test/alpha.test.mts'),
      'function a() {\n  spawn("pnpm", ["--version"]);\n}\n',
    )

    const reports = scanTestTree(root)
    assert.deepEqual(
      reports.map(r => r.file),
      ['test/alpha.test.mts', 'tests/zeta_test.rs'],
    )
    assert.equal(reports[0]!.smells[0]!.rule, 'probes-are-isolated')
    assert.equal(reports[1]!.smells[0]!.rule, 'probes-are-isolated')
  })

  it('applyHoists rewrites mechanical scrub-order smells and leaves unfixable files untouched', t => {
    const root = makeTempDir(t)

    const unfixableRel = 'tests/unfixable_test.rs'
    const unfixableSrc = [
      'fn scrub_npm(cmd: &mut Command) {',
      '  cmd.env_remove("YARN_CACHE_FOLDER");',
      '}',
      'fn unfixable() {',
      '  let mut cmd = Command::new("npm");',
      '  isolate(&mut cmd);',
      '  cmd',
      '    .env("YARN_CACHE_FOLDER", dir);',
      '  scrub_npm(&mut cmd);',
      '}',
      '',
    ].join('\n')
    writeText(path.join(root, unfixableRel), unfixableSrc)

    const mixedRel = 'tests/mixed_test.rs'
    const mixedSrc = [
      'fn scrub_npm(cmd: &mut Command) {',
      '  cmd.env_remove("YARN_CACHE_FOLDER");',
      '}',
      'fn unfixable() {',
      '  let mut cmd = Command::new("npm");',
      '  isolate(&mut cmd);',
      '  cmd',
      '    .env("YARN_CACHE_FOLDER", dir);',
      '  scrub_npm(&mut cmd);',
      '}',
      'fn fixable() {',
      '  let mut cmd = Command::new("npm");',
      '  isolate(&mut cmd);',
      '  cmd.env("YARN_CACHE_FOLDER", dir);',
      '  scrub_npm(&mut cmd);',
      '}',
      '',
    ].join('\n')
    writeText(path.join(root, mixedRel), mixedSrc)

    const reports = scanTestTree(root)
    assert.equal(reports.length, 2)

    const mixedReport = reports.find(r => r.file === mixedRel)!
    const unfixableReport = reports.find(r => r.file === unfixableRel)!

    assert.equal(applyHoists(root, unfixableReport), 0)
    assert.equal(
      readFileSync(path.join(root, unfixableRel), 'utf8'),
      unfixableSrc,
    )

    assert.equal(applyHoists(root, mixedReport), 1)
    const afterMixed = readFileSync(path.join(root, mixedRel), 'utf8')
    assert.match(
      afterMixed,
      /fn fixable\(\) \{\n  let mut cmd = Command::new\("npm"\);\n  isolate\(&mut cmd\);\n  scrub_npm\(&mut cmd\);\n  cmd\.env\("YARN_CACHE_FOLDER", dir\);\n\}/,
    )
  })

  it('main handles clean, quiet, warn-only, partial --fix, and full --fix modes', t => {
    const cleanRoot = makeTempDir(t)
    writeText(
      path.join(cleanRoot, 'test/ok.test.mts'),
      'function ok() { isolate(cmd); spawn("npm", ["install"]); }\n',
    )
    state.setRepoRoot?.(cleanRoot)

    process.argv = ['node', 'script.mts']
    main()
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        'test-spawns-are-isolated: every spawning test isolates its children.',
      ],
    ])
    assert.equal(state.loggerCalls.length, 0)

    state.debugs = []
    process.argv = ['node', 'script.mts', '--quiet']
    main()
    assert.equal(state.debugs.length, 0)

    // Report-only mode with findings.
    const dirtyRoot = makeTempDir(t)
    writeText(
      path.join(dirtyRoot, 'tests/probe_test.rs'),
      ['fn probe() {', '  Command::new("npm");', '}', ''].join('\n'),
    )
    state.setRepoRoot?.(dirtyRoot)
    process.argv = ['node', 'script.mts']
    main()
    assert.equal(process.exitCode, originalExitCode)
    assert.equal(state.loggerCalls[0]!.level, 'warn')
    assert.match(
      state.loggerCalls[0]!.message,
      /1 finding\(s\) across 1 test file/,
    )
    assert.equal(state.loggerCalls[1]!.message, '  tests/probe_test.rs')
    assert.match(state.loggerCalls[2]!.message, /2 \[probes-are-isolated\]/)
    assert.match(state.loggerCalls[4]!.message, /Re-run with --fix/)

    // --fix that fixes everything exits cleanly after logging hoisted count.
    state.loggerCalls = []
    state.debugs = []
    const fullyFixableRoot = makeTempDir(t)
    writeText(
      path.join(fullyFixableRoot, 'tests/fix_all_test.rs'),
      [
        'fn scrub_npm(cmd: &mut Command) {',
        '  cmd.env_remove("YARN_CACHE_FOLDER");',
        '}',
        'fn fixable() {',
        '  let mut cmd = Command::new("npm");',
        '  isolate(&mut cmd);',
        '  cmd.env("YARN_CACHE_FOLDER", dir);',
        '  scrub_npm(&mut cmd);',
        '}',
        '',
      ].join('\n'),
    )
    state.setRepoRoot?.(fullyFixableRoot)
    process.argv = ['node', 'script.mts', '--fix']
    main()
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        'test-spawns-are-isolated: hoisted 1 scrub call(s) above the environment they were wiping.',
      ],
    ])
    assert.equal(state.loggerCalls.length, 0)

    // --fix with unfixable findings still reports remaining findings.
    state.loggerCalls = []
    state.debugs = []
    state.setRepoRoot?.(dirtyRoot)
    process.argv = ['node', 'script.mts', '--fix']
    main()
    assert.equal(state.debugs.length, 0)
    assert.equal(state.loggerCalls[0]!.level, 'warn')
  })
})
