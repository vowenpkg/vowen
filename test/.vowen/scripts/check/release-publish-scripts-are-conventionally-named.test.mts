import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  collectTrackedFiles?:
    | ((
        patterns: readonly string[],
        config: { cwd: string; expectMatches?: boolean | undefined },
      ) => Promise<string[]>)
    | undefined
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  loggerCalls: Array<{ level: string; message?: string | undefined }>
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<number>; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for(
  'vowen.test.releasePublishScriptsAreConventionallyNamed.mocks',
)
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(
    SCRIPTS_DIR,
    'check/release-publish-scripts-are-conventionally-named.mts',
  ),
).href
const TRACKED_GLOBS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'fs/tracked-globs.mts'),
).href

const initialRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-release-publish-scripts-init-'),
)
const mockState: MockState = {
  debugCalls: [],
  loggerCalls: [],
  repoRoot: initialRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:rps-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releasePublishScriptsAreConventionallyNamed.mocks')]
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = value => {
            state.repoRoot = value
            REPO_ROOT = value
          }
        `,
      }
    }
    if (url === 'mock:rps-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releasePublishScriptsAreConventionallyNamed.mocks')]
          export function getScriptLogger() {
            return {
              info(message) { state.loggerCalls.push({ level: 'info', message }) },
              log(message) { state.loggerCalls.push({ level: 'log', message }) },
              warn(message) { state.loggerCalls.push({ level: 'warn', message }) },
              error(message) { state.loggerCalls.push({ level: 'error', message }) },
              fail(message) { state.loggerCalls.push({ level: 'fail', message }) },
              group() { state.loggerCalls.push({ level: 'group' }) },
              groupEnd() { state.loggerCalls.push({ level: 'groupEnd' }) },
            }
          }
        `,
      }
    }
    if (url === 'mock:rps-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releasePublishScriptsAreConventionallyNamed.mocks')]
          export function debugNs(namespaces, ...args) {
            state.debugCalls.push({ namespaces, args })
          }
        `,
      }
    }
    if (url === 'mock:rps-tracked-globs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(TRACKED_GLOBS_URL)}
          const state = globalThis[Symbol.for('vowen.test.releasePublishScriptsAreConventionallyNamed.mocks')]
          export async function collectTrackedFiles(patterns, config) {
            if (state.collectTrackedFiles) {
              return state.collectTrackedFiles(patterns, config)
            }
            return real.collectTrackedFiles(patterns, config)
          }
        `,
      }
    }
    if (url === 'mock:rps-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:rps-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releasePublishScriptsAreConventionallyNamed.mocks')]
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
        return { shortCircuit: true, url: 'mock:rps-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:rps-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:rps-debug' }
      }
      if (specifier === '../fs/tracked-globs.mts') {
        return { shortCircuit: true, url: 'mock:rps-tracked-globs' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:rps-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:rps-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { classifyReleasePublishScript, main, scanRepo } =
  await import('../../../../.vowen/scripts/check/release-publish-scripts-are-conventionally-named.mts')

const savedArgv = [...process.argv]
const savedExitCode = process.exitCode

afterEach(() => {
  mockState.collectTrackedFiles = undefined
  mockState.debugCalls.length = 0
  mockState.loggerCalls.length = 0
  mockState.setRepoRoot?.(initialRoot)
  process.argv = [...savedArgv]
  process.exitCode = savedExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRoot, { recursive: true, force: true })
})

describe('classifyReleasePublishScript', () => {
  it('returns null for empty, whitespace, unrelated, or ambiguous bodies', () => {
    assert.equal(classifyReleasePublishScript('release', ''), null)
    assert.equal(classifyReleasePublishScript('release', '   \t\n '), null)
    assert.equal(classifyReleasePublishScript('test', 'vitest run'), null)
    assert.equal(
      classifyReleasePublishScript('all', 'cargo publish && uv publish'),
      null,
    )
    assert.equal(
      classifyReleasePublishScript(
        'remote:all',
        'node release/github/remote.mts && node remote-npm-publish.mts && cargo publish',
      ),
      null,
    )
  })

  it('classifies remote GitHub and npm dispatcher scripts', () => {
    assert.deepEqual(
      classifyReleasePublishScript(
        'release:github',
        'node .vowen/scripts/release/github/remote.mts',
      ),
      { expectedName: 'release:github', ok: true, target: 'github' },
    )
    assert.deepEqual(
      classifyReleasePublishScript(
        'release:github:ci',
        'node .vowen/scripts/release/github/remote.mts',
      ),
      { expectedName: 'release:github', ok: true, target: 'github' },
    )
    assert.deepEqual(
      classifyReleasePublishScript(
        'deploy:gh',
        'node .vowen/scripts/release/github/remote.mts',
      ),
      { expectedName: 'release:github', ok: false, target: 'github' },
    )
    assert.deepEqual(
      classifyReleasePublishScript(
        'publish:npm',
        'node .vowen/scripts/remote-npm-publish.mts',
      ),
      { expectedName: 'publish:npm', ok: true, target: 'npm' },
    )
    assert.deepEqual(
      classifyReleasePublishScript(
        'npm:dispatch',
        'node .vowen/scripts/remote-npm-publish.mts',
      ),
      { expectedName: 'publish:npm', ok: true, target: 'npm' },
    )
    assert.deepEqual(
      classifyReleasePublishScript(
        'release:npm',
        'node .vowen/scripts/remote-npm-publish.mts',
      ),
      { expectedName: 'publish:npm', ok: false, target: 'npm' },
    )
  })

  it('classifies local github, npm, cargo, go, and python signatures', () => {
    assert.deepEqual(
      classifyReleasePublishScript(
        'release:github',
        'node .vowen/scripts/release/pipeline/run.mts',
      ),
      { expectedName: 'release:github', ok: true, target: 'github' },
    )
    assert.deepEqual(
      classifyReleasePublishScript(
        'release',
        'node .vowen/scripts/github-release.mts',
      ),
      { expectedName: 'release:github', ok: false, target: 'github' },
    )

    for (const [name, body, ok] of [
      ['publish:npm', 'node .vowen/scripts/npm/publish/run.mts', true],
      ['publish:npm', 'node .vowen/scripts/npm/publish/run-cli.mts', true],
      ['npm:approve', 'node .vowen/scripts/npm/approve.mts', true],
      ['npm:staged', 'node .vowen/scripts/npm/staged.mts', true],
      ['npm:dispatch', 'node .vowen/scripts/npm/publish-npm.mts', true],
      ['publish', 'node .vowen/scripts/npm-publish.mts', false],
    ] as const) {
      assert.deepEqual(classifyReleasePublishScript(name, body), {
        expectedName: 'publish:npm',
        ok,
        target: 'npm',
      })
    }

    assert.deepEqual(
      classifyReleasePublishScript('publish:cargo', 'cargo publish --locked'),
      { expectedName: 'publish:cargo', ok: true, target: 'cargo' },
    )
    assert.deepEqual(
      classifyReleasePublishScript(
        'cargo:release',
        'node .vowen/scripts/cargo-publish.mts',
      ),
      { expectedName: 'publish:cargo', ok: false, target: 'cargo' },
    )

    assert.deepEqual(
      classifyReleasePublishScript(
        'go:publish',
        'node .vowen/scripts/go-publish.mts',
      ),
      { expectedName: 'go:publish', ok: true, target: 'go' },
    )
    assert.deepEqual(
      classifyReleasePublishScript(
        'publish:go',
        'node .vowen/scripts/go-publish.mts',
      ),
      { expectedName: 'go:publish', ok: false, target: 'go' },
    )

    assert.deepEqual(
      classifyReleasePublishScript('python:publish', 'uv publish'),
      { expectedName: 'python:publish', ok: true, target: 'python' },
    )
    assert.deepEqual(
      classifyReleasePublishScript('publish:pypi', 'twine upload dist/*'),
      { expectedName: 'python:publish', ok: false, target: 'python' },
    )
  })
})

describe('scanRepo', () => {
  it('ignores non-existent manifests, malformed JSON, non-object scripts, and non-string values', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rps-scan-clean-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'fixture',
        scripts: {
          build: 'tsc -b',
          invalidType: 42,
          'publish:npm': 'node .vowen/scripts/npm/publish/run.mts',
          'release:github': 'node .vowen/scripts/release/pipeline/run.mts',
        },
      }),
      'utf8',
    )
    mkdirSync(path.join(dir, 'packages', 'bad-json'), { recursive: true })
    writeFileSync(
      path.join(dir, 'packages', 'bad-json', 'package.json'),
      '{not-json',
      'utf8',
    )
    mkdirSync(path.join(dir, 'packages', 'no-scripts'), { recursive: true })
    writeFileSync(
      path.join(dir, 'packages', 'no-scripts', 'package.json'),
      JSON.stringify({ name: 'no-scripts', scripts: null }),
      'utf8',
    )

    const findings = await scanRepo(dir)
    assert.deepEqual(findings, [])

    mockState.collectTrackedFiles = async () => ['missing/package.json']
    assert.deepEqual(await scanRepo(dir), [])
  })

  it('reports misnamed release/publish scripts with file, key, value, and expectedName', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rps-scan-bad-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'fixture',
        scripts: {
          deploy: 'node .vowen/scripts/npm-publish.mts',
          release: 'cargo publish',
        },
      }),
      'utf8',
    )

    const findings = await scanRepo(dir)
    assert.deepEqual(findings, [
      {
        expectedName: 'publish:npm',
        file: 'package.json',
        scriptKey: 'deploy',
        value: 'node .vowen/scripts/npm-publish.mts',
      },
      {
        expectedName: 'publish:cargo',
        file: 'package.json',
        scriptKey: 'release',
        value: 'cargo publish',
      },
    ])
  })
})

describe('main', () => {
  it('returns 0 and logs debugNs when clean and not quiet, or stays silent with --quiet', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rps-main-clean-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'clean',
        scripts: { 'go:publish': 'node .vowen/scripts/go-publish.mts' },
      }),
      'utf8',
    )

    mockState.setRepoRoot?.(dir)
    process.argv = ['node', 'script.mts']
    const code = await main()
    assert.equal(code, 0)
    assert.equal(process.exitCode, savedExitCode)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.namespaces, 'vowen:check')

    mockState.debugCalls.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    const quietCode = await main()
    assert.equal(quietCode, 0)
    assert.equal(mockState.debugCalls.length, 0)
  })

  it('logs grouped findings, sets process.exitCode = 1, and returns 1 on violations', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rps-main-fail-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'bad',
        scripts: { release: 'uv publish' },
      }),
      'utf8',
    )

    mockState.setRepoRoot?.(dir)
    process.argv = ['node', 'script.mts']
    const code = await main()
    assert.equal(code, 1)
    assert.equal(process.exitCode, 1)
    assert.deepEqual(
      mockState.loggerCalls.map(entry => entry.level),
      ['fail', 'group', 'fail', 'groupEnd', 'log'],
    )
    assert.match(
      mockState.loggerCalls[2]?.message ?? '',
      /package\.json\s+"release": "uv publish" → rename to "python:publish"/,
    )
  })

  it('registers entrypoint with runMain when isMainModule is true', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rps-entrypoint-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'entry', scripts: { test: 'node --test' } }),
      'utf8',
    )
    mockState.setRepoRoot?.(dir)
    process.argv = ['node', 'script.mts', '--quiet']

    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    assert.equal(await mockState.runMainCalls[0]?.fn(), 0)
  })

  it('accepts publish:brew and flags misnamed brew-publish scripts', () => {
    assert.deepEqual(
      classifyReleasePublishScript(
        'publish:brew',
        'node .vowen/scripts/brew-publish.mts',
      ),
      { target: 'brew', expectedName: 'publish:brew', ok: true },
    )
    assert.deepEqual(
      classifyReleasePublishScript(
        'release:brew',
        'node .vowen/scripts/brew-publish.mts',
      ),
      { target: 'brew', expectedName: 'publish:brew', ok: false },
    )
  })
})
