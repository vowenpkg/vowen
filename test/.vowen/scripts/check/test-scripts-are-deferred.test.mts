import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { collectTrackedFiles as realCollectTrackedFiles } from '../../../../.vowen/scripts/fs/tracked-globs.mts'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockLoggerCall {
  level: 'fail' | 'group' | 'groupEnd' | 'log' | 'warn'
  message?: string | undefined
}

interface DeferredMockState {
  debugs: Array<[string, string]>
  isMain: boolean
  loggerCalls: MockLoggerCall[]
  manifests: string[] | undefined
  realCollectTrackedFiles: typeof realCollectTrackedFiles
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const initRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-test-scripts-deferred-init-'),
)

const MOCK_KEY = Symbol.for('vowen.test.testScriptsAreDeferred')
const state: DeferredMockState = {
  debugs: [],
  isMain: true,
  loggerCalls: [],
  manifests: undefined,
  realCollectTrackedFiles,
  repoRoot: initRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/test-scripts-are-deferred.mts',
  ),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:tsd-paths' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:tsd-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:tsd-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:tsd-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:tsd-script-output' }
      }
      if (specifier === '../fs/tracked-globs.mts') {
        return { shortCircuit: true, url: 'mock:tsd-tracked-globs' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:tsd-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testScriptsAreDeferred')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:tsd-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testScriptsAreDeferred')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:tsd-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.testScriptsAreDeferred')].isMain
          }
        `,
      }
    }
    if (url === 'mock:tsd-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testScriptsAreDeferred')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:tsd-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testScriptsAreDeferred')]
          export function getScriptLogger() {
            return {
              warn(message) { s.loggerCalls.push({ level: 'warn', message }) },
              fail(message) { s.loggerCalls.push({ level: 'fail', message }) },
              log(message) { s.loggerCalls.push({ level: 'log', message }) },
              group() { s.loggerCalls.push({ level: 'group' }) },
              groupEnd() { s.loggerCalls.push({ level: 'groupEnd' }) },
            }
          }
        `,
      }
    }
    if (url === 'mock:tsd-tracked-globs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testScriptsAreDeferred')]
          export function collectTrackedFiles(patterns, config) {
            if (s.manifests !== undefined) {
              return Promise.resolve(s.manifests)
            }
            return s.realCollectTrackedFiles(patterns, config)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { classifyTestScript, isNodeTestTierPath, main, scanRepo } =
  await import('../../../../.vowen/scripts/check/test-scripts-are-deferred.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tsd-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeJson(filePath: string, data: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8')
}

describe('test-scripts-are-deferred', () => {
  const originalArgv = process.argv
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.argv = originalArgv
    process.exitCode = originalExitCode
    state.debugs = []
    state.loggerCalls = []
    state.manifests = undefined
    state.setRepoRoot?.(initRoot)
  })

  after(() => {
    delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
    hooks.deregister()
    rmSync(initRoot, { recursive: true, force: true })
  })

  it('wires main entrypoint via runMain when executed as main module', async t => {
    assert.equal(state.runMainCalls.length, 1)
    const entry = state.runMainCalls[0]!
    assert.equal(entry.meta.json, 'result')
    assert.match(entry.meta.help, /--strict/)
    assert.match(entry.meta.help, /--quiet/)

    const root = makeTempDir(t)
    writeJson(path.join(root, 'package.json'), {
      scripts: { test: 'node .vowen/scripts/test.mts' },
    })
    state.setRepoRoot?.(root)
    process.argv = ['node', 'script.mts', '--quiet']
    const code = await entry.fn()
    assert.equal(code, 0)
    assert.equal(state.debugs.length, 0)
  })

  it('isNodeTestTierPath recognizes exempt hook, lint-plugin, and git-hook paths', () => {
    assert.equal(isNodeTestTierPath('.claude/hooks/package.json'), true)
    assert.equal(
      isNodeTestTierPath('packages/a/.claude/hooks/sub/package.json'),
      true,
    )
    assert.equal(
      isNodeTestTierPath('.config/vowen/oxlint-plugin/package.json'),
      true,
    )
    assert.equal(
      isNodeTestTierPath('sub/.config/vowen/oxlint-plugin/package.json'),
      true,
    )
    assert.equal(isNodeTestTierPath('.git-hooks/package.json'), true)
    assert.equal(isNodeTestTierPath('sub\\.git-hooks\\package.json'), true)

    assert.equal(isNodeTestTierPath('package.json'), false)
    assert.equal(isNodeTestTierPath('packages/cli/package.json'), false)
  })

  it('classifyTestScript distinguishes exempt, compliant, and raw-runner values', () => {
    assert.equal(
      classifyTestScript(
        '.claude/hooks/package.json',
        'node --test test/*.test.mts',
      ),
      'exempt',
    )
    assert.equal(
      classifyTestScript('.git-hooks/package.json', 'vitest run'),
      'exempt',
    )

    assert.equal(classifyTestScript('package.json', ''), 'compliant')
    assert.equal(classifyTestScript('package.json', '   '), 'compliant')
    assert.equal(
      classifyTestScript(
        'package.json',
        'node .vowen/scripts/test.mts --watch',
      ),
      'compliant',
    )
    assert.equal(
      classifyTestScript('package.json', 'oxlint . && tsgo --noEmit'),
      'compliant',
    )
    assert.equal(
      classifyTestScript('package.json', 'node scripts/custom.js'),
      'compliant',
    )

    assert.equal(classifyTestScript('package.json', 'vitest run'), 'raw-runner')
    assert.equal(
      classifyTestScript('packages/a/package.json', 'jest --ci'),
      'raw-runner',
    )
    assert.equal(
      classifyTestScript('packages/a/package.json', 'mocha test/'),
      'raw-runner',
    )
    assert.equal(
      classifyTestScript('packages/a/package.json', 'ava'),
      'raw-runner',
    )
    assert.equal(
      classifyTestScript('packages/a/package.json', 'tap test/*.js'),
      'raw-runner',
    )
    assert.equal(
      classifyTestScript(
        'packages/a/package.json',
        'node --experimental-strip-types --test test/*.test.mts',
      ),
      'raw-runner',
    )
  })

  it('scanRepo skips missing/invalid/non-script manifests and reports raw-runner scripts', async t => {
    const root = makeTempDir(t)
    writeJson(path.join(root, 'package.json'), {
      scripts: {
        build: 'node scripts/build.mts',
        cover: 'vitest run --coverage',
        fmt: 'oxfmt --check .',
        nonString: 123,
        start: 'vitest',
        test: 'node .vowen/scripts/test.mts',
        'test:unit': 'node --test test/*.test.mts',
      },
    })
    writeJson(path.join(root, 'packages/no-scripts/package.json'), {
      name: 'no-scripts',
    })
    writeJson(path.join(root, 'packages/bad-scripts/package.json'), {
      scripts: 'not-an-object',
    })
    mkdirSync(path.join(root, 'packages/invalid-json'), { recursive: true })
    writeFileSync(
      path.join(root, 'packages/invalid-json/package.json'),
      '{not json',
      'utf8',
    )
    writeJson(path.join(root, '.claude/hooks/package.json'), {
      scripts: { test: 'node --test test/*.test.mts' },
    })

    const findings = await scanRepo(root)
    assert.deepEqual(findings, [
      {
        file: 'package.json',
        scriptKey: 'cover',
        value: 'vitest run --coverage',
      },
      {
        file: 'package.json',
        scriptKey: 'test:unit',
        value: 'node --test test/*.test.mts',
      },
    ])

    // Missing manifest returned by collector is silently skipped.
    state.manifests = ['does-not-exist/package.json', 'package.json']
    const withMissing = await scanRepo(root)
    assert.equal(withMissing.length, 2)
  })

  it('main handles clean, quiet, warn, and --strict modes', async t => {
    const cleanRoot = makeTempDir(t)
    writeJson(path.join(cleanRoot, 'package.json'), {
      scripts: { test: 'node .vowen/scripts/test.mts' },
    })
    state.setRepoRoot?.(cleanRoot)

    process.argv = ['node', 'script.mts']
    assert.equal(await main(), 0)
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        '[test-scripts-are-deferred] every test* package.json script defers to a .mts wrapper.',
      ],
    ])
    assert.equal(state.loggerCalls.length, 0)

    state.debugs = []
    process.argv = ['node', 'script.mts', '--quiet']
    assert.equal(await main(), 0)
    assert.equal(state.debugs.length, 0)

    const dirtyRoot = makeTempDir(t)
    writeJson(path.join(dirtyRoot, 'package.json'), {
      scripts: {
        test: 'vitest run',
        'test:node': 'node --test test/*.test.mts',
      },
    })
    state.setRepoRoot?.(dirtyRoot)

    process.argv = ['node', 'script.mts']
    assert.equal(await main(), 0)
    assert.equal(process.exitCode, originalExitCode)
    assert.deepEqual(
      state.loggerCalls.map(c => c.level),
      ['warn', 'group', 'warn', 'warn', 'groupEnd', 'log'],
    )
    assert.match(
      state.loggerCalls[0]!.message!,
      /2 test\* script\(s\) invoke a raw runner/,
    )
    assert.match(
      state.loggerCalls[2]!.message!,
      /package\.json\s+"test": "vitest run"/,
    )
    assert.match(
      state.loggerCalls[5]!.message!,
      /Fix: route through the vowen-canonical wrapper/,
    )

    state.loggerCalls = []
    process.argv = ['node', 'script.mts', '--strict']
    assert.equal(await main(), 1)
    assert.equal(process.exitCode, 1)
    assert.deepEqual(
      state.loggerCalls.map(c => c.level),
      ['fail', 'group', 'fail', 'fail', 'groupEnd', 'log'],
    )
  })
})
