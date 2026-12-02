import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface PageVisibleMockState {
  debugs: Array<[string, string]>
  httpHandler: (
    url: string,
    options?: unknown,
  ) => Promise<{ ok: boolean; status: number }>
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<unknown>; meta: ScriptMeta }>
  warns: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.npmPackagePageIsVisible')
const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-npm-page-visible-root-'),
)

const state: PageVisibleMockState = {
  debugs: [],
  httpHandler: async () => ({ ok: true, status: 200 }),
  isMain: true,
  logs: [],
  repoRoot: tempRepoRoot,
  runMainCalls: [],
  warns: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/npm-package-page-is-visible.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const LOGGER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const HTTP_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'http-request.mts')).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?npm-page-visible-mock=1'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === PATHS_URL ||
        resolved.url === LOGGER_URL ||
        resolved.url === HTTP_URL ||
        resolved.url === DEBUG_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.npmPackagePageIsVisible')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === `${LOGGER_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.npmPackagePageIsVisible')]
          const logger = {
            log: msg => s.logs.push(String(msg)),
            warn: msg => s.warns.push(String(msg)),
          }
          export function getScriptLogger() { return logger }
        `,
      }
    }
    if (url === `${HTTP_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.npmPackagePageIsVisible')]
          export function httpRequest(url, options) {
            return s.httpHandler(url, options)
          }
        `,
      }
    }
    if (url === `${DEBUG_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.npmPackagePageIsVisible')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.npmPackagePageIsVisible')].isMain
          }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.npmPackagePageIsVisible')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { classifyPageVisibility, main } =
  await import('../../../../.vowen/scripts/check/npm-package-page-is-visible.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRepoRoot, { force: true, recursive: true })
})

describe('npm-package-page-is-visible', () => {
  const originalArgv = process.argv

  afterEach(() => {
    process.argv = originalArgv
    state.debugs.length = 0
    state.logs.length = 0
    state.warns.length = 0
  })

  it('classifies registry and npmjs.com page visibility combinations', () => {
    assert.equal(
      classifyPageVisibility({ pageStatus: 200, registryHasPackage: false }),
      'not-published',
    )
    assert.equal(
      classifyPageVisibility({ pageStatus: 200, registryHasPackage: true }),
      'visible',
    )
    assert.equal(
      classifyPageVisibility({ pageStatus: 403, registryHasPackage: true }),
      'held-for-review',
    )
    assert.equal(
      classifyPageVisibility({ pageStatus: 404, registryHasPackage: true }),
      'held-for-review',
    )
    assert.equal(
      classifyPageVisibility({ pageStatus: 500, registryHasPackage: true }),
      'unreadable',
    )
  })

  it('skips private or nameless manifests and respects --quiet', async () => {
    writeFileSync(
      path.join(tempRepoRoot, 'package.json'),
      JSON.stringify({ name: '@vowen/private-pkg', private: true }),
      'utf8',
    )
    process.argv = ['node', 'script.mts']
    await main()
    assert.deepEqual(state.logs, [
      'npm-package-page-is-visible: private or nameless package — nothing published to probe.',
    ])

    state.logs.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.deepEqual(state.logs, [])
  })

  it('warns when the registry is unreachable and logs when unpublished', async () => {
    writeFileSync(
      path.join(tempRepoRoot, 'package.json'),
      JSON.stringify({ name: '@vowen/odai' }),
      'utf8',
    )
    state.httpHandler = async () => {
      throw new Error('network down')
    }
    await main()
    assert.equal(state.warns.length, 1)
    assert.match(state.warns[0]!, /registry unreachable/)

    state.warns.length = 0
    const requestedUrls: string[] = []
    state.httpHandler = async url => {
      requestedUrls.push(url)
      if (url.startsWith('https://registry.npmjs.org/')) {
        return { ok: false, status: 404 }
      }
      throw new Error('page fetch failed')
    }
    process.argv = ['node', 'script.mts']
    await main()
    assert.deepEqual(requestedUrls, [
      'https://registry.npmjs.org/@vowen%2fodai',
      'https://www.npmjs.com/package/@vowen/odai',
    ])
    assert.deepEqual(state.logs, [
      'npm-package-page-is-visible: @vowen/odai is not on the registry — nothing to probe.',
    ])

    state.logs.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.deepEqual(state.logs, [])
  })

  it('warns on review hold and unreadable page, and logs debug when visible', async () => {
    writeFileSync(
      path.join(tempRepoRoot, 'package.json'),
      JSON.stringify({ name: 'vowen-cli' }),
      'utf8',
    )

    state.httpHandler = async url =>
      url.startsWith('https://registry.npmjs.org/')
        ? { ok: true, status: 200 }
        : { ok: false, status: 403 }
    await main()
    assert.equal(state.warns.length, 1)
    assert.match(state.warns[0]!, /PUBLISH-TIME REVIEW HOLD.*HTTP 403/)

    state.warns.length = 0
    state.httpHandler = async url =>
      url.startsWith('https://registry.npmjs.org/')
        ? { ok: true, status: 200 }
        : { ok: false, status: 503 }
    await main()
    assert.deepEqual(state.warns, [
      'npm-package-page-is-visible: page probe inconclusive (HTTP 503) — NOT VERIFIED.',
    ])

    state.httpHandler = async () => ({ ok: true, status: 200 })
    process.argv = ['node', 'script.mts']
    await main()
    assert.deepEqual(state.debugs, [
      ['vowen:check', 'vowen-cli: package page is publicly visible.'],
    ])

    state.debugs.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.deepEqual(state.debugs, [])
  })

  it('registers CLI entrypoint with runMain when executed as main module', async () => {
    assert.equal(state.runMainCalls.length, 1)
    const [{ fn, meta }] = state.runMainCalls
    assert.match(meta.describe, /publish-time review hold/)
    assert.equal(meta.json, 'result')
    writeFileSync(
      path.join(tempRepoRoot, 'package.json'),
      JSON.stringify({ private: true }),
      'utf8',
    )
    await fn()
  })
})
