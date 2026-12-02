import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface ValidMockState {
  debugs: Array<[string, string]>
  errors: string[]
  fails: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
  trackedFilesOverride?: string[] | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.externalToolsAreValid')
const state: ValidMockState = {
  debugs: [],
  errors: [],
  fails: [],
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/external-tools-are-valid.mts'),
).href
const TRACKED_GLOBS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'fs/tracked-globs.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:valid-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:valid-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:valid-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:valid-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:valid-run-main' }
      }
      if (specifier === '../fs/tracked-globs.mts') {
        return { shortCircuit: true, url: 'mock:valid-tracked-globs' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:valid-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalToolsAreValid')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:valid-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalToolsAreValid')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(msg),
              error: msg => s.errors.push(msg),
              warn: () => {},
              info: () => {},
              log: () => {},
            }
          }
        `,
      }
    }
    if (url === 'mock:valid-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalToolsAreValid')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:valid-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.externalToolsAreValid')].isMain
          }
        `,
      }
    }
    if (url === 'mock:valid-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalToolsAreValid')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:valid-tracked-globs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { collectTrackedFiles as realCollectTrackedFiles } from ${JSON.stringify(TRACKED_GLOBS_URL)}
          const s = globalThis[Symbol.for('vowen.test.externalToolsAreValid')]
          export async function collectTrackedFiles(patterns, config) {
            if (s.trackedFilesOverride !== undefined) {
              return s.trackedFilesOverride
            }
            return await realCollectTrackedFiles(patterns, config)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { findToolFiles, main, scanRepo } =
  await import('../../../../.vowen/scripts/check/external-tools-are-valid.mts')

const VALID_MANIFEST = {
  tools: {
    binutils: {
      description: 'Sample tool',
      version: '2.44-3',
      origin: 'node-dist',
      platforms: {
        'linux-x64': {
          asset: 'https://example.com/binutils-2.44-3.deb',
          integrity:
            'sha256-e6741ce95ff0f7a131c8d9faa3528ccbbc453078bbc62a97da81340ed7462c53',
        },
      },
    },
  },
}

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-valid-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function writeText(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

describe('external-tools-are-valid', () => {
  const originalArgv = [...process.argv]
  const originalExitCode = process.exitCode

  afterEach(() => {
    state.debugs = []
    state.errors = []
    state.fails = []
    state.trackedFilesOverride = undefined
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
  })

  it('findToolFiles discovers manifests and ignores vendored/output trees', async t => {
    const repoRoot = makeTempDir(t)
    writeText(
      path.join(repoRoot, 'tools/external-tools.json'),
      JSON.stringify(VALID_MANIFEST),
    )
    writeText(
      path.join(repoRoot, 'packages/cli/bundle-tools.json'),
      JSON.stringify(VALID_MANIFEST),
    )
    writeText(
      path.join(repoRoot, 'node_modules/pkg/external-tools.json'),
      '{invalid',
    )
    writeText(path.join(repoRoot, 'dist/bundle-tools.json'), '{invalid')
    writeText(path.join(repoRoot, 'build/external-tools.json'), '{invalid')
    writeText(path.join(repoRoot, 'upstream/external-tools.json'), '{invalid')
    writeText(path.join(repoRoot, 'vendor/external-tools.json'), '{invalid')

    const files = (await findToolFiles(repoRoot)).toSorted()
    assert.deepEqual(files, [
      'packages/cli/bundle-tools.json',
      'tools/external-tools.json',
    ])
  })

  it('scanRepo reports invalid JSON and schema violations, and skips missing files', async t => {
    const repoRoot = makeTempDir(t)
    writeText(
      path.join(repoRoot, 'tools/external-tools.json'),
      JSON.stringify(VALID_MANIFEST),
    )
    writeText(path.join(repoRoot, 'bad/external-tools.json'), '{ not json')
    writeText(
      path.join(repoRoot, 'packages/cli/bundle-tools.json'),
      JSON.stringify({ tools: { badtool: { origin: 'not-real' } } }),
    )

    const issues = await scanRepo(repoRoot)
    assert.equal(
      issues.some(
        issue =>
          issue.file === 'bad/external-tools.json' &&
          issue.path === '(file)' &&
          issue.message.startsWith('not valid JSON:'),
      ),
      true,
    )
    assert.equal(
      issues.some(
        issue =>
          issue.file === 'packages/cli/bundle-tools.json' &&
          issue.path.includes('badtool'),
      ),
      true,
    )

    state.trackedFilesOverride = ['missing/external-tools.json']
    assert.deepEqual(await scanRepo(repoRoot), [])
  })

  it('main() registers with runMain and handles valid, --quiet, and invalid runs', async t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    const cleanRoot = makeTempDir(t)
    writeText(
      path.join(cleanRoot, 'tools/external-tools.json'),
      JSON.stringify(VALID_MANIFEST),
    )
    state.setRepoRoot!(cleanRoot)
    process.argv = ['node', 'external-tools-are-valid.mts']
    process.exitCode = undefined
    await state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(state.fails, [])
    assert.equal(state.debugs.length, 1)
    assert.equal(state.debugs[0]![0], 'vowen:check')
    assert.match(state.debugs[0]![1], /every tool-data file matches/)

    state.debugs = []
    process.argv = ['node', 'external-tools-are-valid.mts', '--quiet']
    await main()
    assert.equal(state.debugs.length, 0)
    assert.deepEqual(state.fails, [])

    const dirtyRoot = makeTempDir(t)
    writeText(
      path.join(dirtyRoot, 'packages/cli/bundle-tools.json'),
      '{ broken',
    )
    state.setRepoRoot!(dirtyRoot)
    process.argv = ['node', 'external-tools-are-valid.mts']
    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 2)
    assert.match(state.fails[0]!, /violate the schema/)
    assert.match(state.fails[1]!, /not valid JSON/)
    assert.equal(state.errors.length, 1)
    assert.match(state.errors[0]!, /external-tools-schema\.mts/)
  })
})

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})
