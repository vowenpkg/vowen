import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  debugCalls: Array<{ ns: string; args: unknown[] }>
  errors: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  spawnImpl: (
    cmd: string,
    args: readonly string[],
    opts: unknown,
  ) => Promise<{ stdout?: string | undefined }>
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-release-pins-test-'))

const MOCK_KEY = Symbol.for('vowen.test.releasePinsAreCanonical')

const state: MockState = {
  debugCalls: [],
  errors: [],
  isMain: true,
  repoRoot: tempRoot,
  runMainCalls: [],
  spawnImpl: async () => ({ stdout: '' }),
}

const globals = globalThis as Record<PropertyKey, unknown>
globals[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/release-pins-are-canonical.mts'),
).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

const MOCK_QUERY = '?release-pins-mock=1'
const MOCKED_URLS = new Set([
  DEBUG_URL,
  CHILD_PROCESS_URL,
  PATHS_URL,
  SCRIPT_OUTPUT_URL,
  IS_MAIN_URL,
  RUN_MAIN_URL,
])

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (MOCKED_URLS.has(resolved.url)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${DEBUG_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.releasePinsAreCanonical')]
          export function debugNs(ns, ...args) {
            s.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === `${CHILD_PROCESS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.releasePinsAreCanonical')]
          export function spawn(cmd, args, opts) {
            return s.spawnImpl(cmd, args, opts)
          }
        `,
      }
    }
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.releasePinsAreCanonical')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.releasePinsAreCanonical')]
          const logger = {
            error: msg => s.errors.push(String(msg)),
            fail: () => {},
            info: () => {},
            log: () => {},
            warn: () => {},
          }
          export function getScriptLogger() { return logger }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.releasePinsAreCanonical')]
          export function isMainModule() { return s.isMain }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.releasePinsAreCanonical')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/release-pins-are-canonical.mts')

after(() => {
  hooks.deregister()
  delete globals[MOCK_KEY]
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('release-pins-are-canonical', () => {
  beforeEach(() => {
    state.debugCalls.length = 0
    state.errors.length = 0
    state.spawnImpl = async () => ({ stdout: '' })
  })

  it('registers entrypoint via runMain when imported as main module', async () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')
    await state.runMainCalls[0]!.fn()
    assert.equal(state.debugCalls.length, 1)
  })

  it('classifyManifestTemplateSha validates plain objects and 40-hex lowercase SHAs', () => {
    assert.deepEqual(mod.classifyManifestTemplateSha('a.json', null), [])
    assert.deepEqual(mod.classifyManifestTemplateSha('a.json', []), [])
    assert.deepEqual(mod.classifyManifestTemplateSha('a.json', 'str'), [])
    assert.deepEqual(mod.classifyManifestTemplateSha('a.json', {}), [])
    assert.deepEqual(
      mod.classifyManifestTemplateSha('a.json', { templateSha: 123 }),
      [],
    )
    assert.deepEqual(
      mod.classifyManifestTemplateSha('a.json', {
        templateSha: '0123456789abcdef0123456789abcdef01234567',
      }),
      [],
    )

    assert.deepEqual(
      mod.classifyManifestTemplateSha('a.json', { templateSha: 'main' }),
      [
        {
          field: 'a.json.templateSha',
          reason:
            'persisted templateSha is not a bare lowercase 40-hex git SHA',
          value: 'main',
        },
      ],
    )
    assert.deepEqual(
      mod.classifyManifestTemplateSha('a.json', {
        templateSha: '0123456789ABCDEF0123456789abcdef01234567',
      }),
      [
        {
          field: 'a.json.templateSha',
          reason:
            'persisted templateSha is not a bare lowercase 40-hex git SHA',
          value: '0123456789ABCDEF0123456789abcdef01234567',
        },
      ],
    )
  })

  it('main passes silently when manifests are canonical, missing, invalid JSON, or git fails', async () => {
    const validRel = 'packages/a/publish-bundle-manifest.json'
    const badJsonRel = 'packages/b/publish-bundle-manifest.json'
    const missingRel = 'packages/c/publish-bundle-manifest.json'
    mkdirSync(path.join(tempRoot, 'packages/a'), { recursive: true })
    mkdirSync(path.join(tempRoot, 'packages/b'), { recursive: true })
    writeFileSync(
      path.join(tempRoot, validRel),
      JSON.stringify({
        templateSha: 'abcdef0123456789abcdef0123456789abcdef01',
      }),
    )
    writeFileSync(path.join(tempRoot, badJsonRel), '{not-valid-json')

    state.spawnImpl = async () => ({
      stdout: `${validRel}\n${badJsonRel}\n${missingRel}\n`,
    })
    const prevExitCode = process.exitCode
    try {
      process.exitCode = undefined
      await mod.main()
      assert.equal(process.exitCode, undefined)
      assert.equal(state.debugCalls.length, 1)
      assert.equal(state.errors.length, 0)

      state.debugCalls.length = 0
      state.spawnImpl = async () => ({ stdout: undefined })
      await mod.main()
      assert.equal(state.debugCalls.length, 1)

      state.debugCalls.length = 0
      state.spawnImpl = async () => {
        throw new Error('git unavailable')
      }
      await mod.main()
      assert.equal(state.debugCalls.length, 1)
    } finally {
      process.exitCode = prevExitCode
    }
  })

  it('main reports findings and sets exitCode = 1 for non-canonical templateSha', async () => {
    const badPinRel = 'packages/bad/publish-bundle-manifest.json'
    mkdirSync(path.join(tempRoot, 'packages/bad'), { recursive: true })
    writeFileSync(
      path.join(tempRoot, badPinRel),
      JSON.stringify({ templateSha: 'v1.2.3' }),
    )
    state.spawnImpl = async () => ({ stdout: `${badPinRel}\n` })

    const prevExitCode = process.exitCode
    try {
      process.exitCode = undefined
      await mod.main()
      assert.equal(process.exitCode, 1)
      assert.equal(state.debugCalls.length, 0)
      const output = state.errors.join('\n')
      assert.match(output, /1 non-canonical release manifest value\(s\)/)
      assert.match(
        output,
        /packages\/bad\/publish-bundle-manifest\.json\.templateSha = "v1\.2\.3"/,
      )
      assert.match(
        output,
        /Wanted: templateSha = a bare lowercase 40-hex git SHA/,
      )
    } finally {
      process.exitCode = prevExitCode
    }
  })
})
