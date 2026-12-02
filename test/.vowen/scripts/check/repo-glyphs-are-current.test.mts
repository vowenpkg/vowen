import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface GlyphCheckMockState {
  calls: Array<{
    checkout: string
    options: { checkMode?: boolean | undefined } | undefined
  }>
  drift?: number | undefined
  failMessages: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.repo-glyphs-are-current.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/repo-glyphs-are-current.mts'),
).href
const GLYPH_STORE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'gen/glyph-store.mts'),
).href

const initialRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-repo-glyphs-init-'),
)
const mockState: GlyphCheckMockState = {
  calls: [],
  failMessages: [],
  repoRoot: initialRepo,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:repo-glyphs-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.repo-glyphs-are-current.test.mocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:repo-glyphs-store') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(GLYPH_STORE_URL)}
          const state = globalThis[Symbol.for('vowen.repo-glyphs-are-current.test.mocks')]
          export async function generateRepoGlyphs(checkout, options) {
            state.calls.push({ checkout, options })
            if (state.drift !== undefined) {
              return state.drift
            }
            return real.generateRepoGlyphs(checkout, options)
          }
        `,
      }
    }
    if (url === 'mock:repo-glyphs-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.repo-glyphs-are-current.test.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.failMessages.push(msg),
              fail: msg => state.failMessages.push(msg),
              info: () => {},
              log: () => {},
              warn: msg => state.failMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:repo-glyphs-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:repo-glyphs-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.repo-glyphs-are-current.test.mocks')]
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
        return { shortCircuit: true, url: 'mock:repo-glyphs-paths' }
      }
      if (specifier === '../gen/glyph-store.mts') {
        return { shortCircuit: true, url: 'mock:repo-glyphs-store' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:repo-glyphs-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:repo-glyphs-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:repo-glyphs-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { checkRepoGlyphs } =
  await import('../../../../.vowen/scripts/check/repo-glyphs-are-current.mts')

afterEach(() => {
  mockState.calls.length = 0
  mockState.drift = undefined
  mockState.failMessages.length = 0
  mockState.repoRoot = initialRepo
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRepo, { recursive: true, force: true })
})

describe('repo-glyphs-are-current', () => {
  it('registers the entrypoint with SCRIPT_META', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    assert.match(
      mockState.runMainCalls[0]?.meta.help ?? '',
      /repo-glyphs-are-current/,
    )
  })

  it('delegates checkRepoGlyphs with checkMode enabled on an empty checkout', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-repo-glyphs-empty-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const drift = await checkRepoGlyphs(dir)
    assert.equal(drift, 0)
    assert.deepEqual(mockState.calls, [
      { checkout: dir, options: { checkMode: true } },
    ])
  })

  it('returns 0 from main when no glyph drift is detected', async () => {
    mockState.drift = 0
    const exitCode = await mockState.runMainCalls[0]!.fn()
    assert.equal(exitCode, 0)
    assert.deepEqual(mockState.failMessages, [])
  })

  it('logs failure and returns 1 from main when glyph assets drift', async () => {
    mockState.drift = 2
    const exitCode = await mockState.runMainCalls[0]!.fn()
    assert.equal(exitCode, 1)
    assert.equal(mockState.failMessages.length, 1)
    assert.match(
      mockState.failMessages[0]!,
      /^2 repo glyph assets differ from scripts\/repo\/gen\/glyph\.mts/,
    )
  })
})
