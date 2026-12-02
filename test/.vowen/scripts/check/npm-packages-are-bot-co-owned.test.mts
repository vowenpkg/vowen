import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface BotCoOwnedMockState {
  errors: string[]
  gitSyncResult: { status: number; stdout: string | null | undefined }
  httpHandler: (
    url: string,
    options?: unknown,
  ) => Promise<{ json: () => unknown; ok: boolean; status: number }>
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<unknown>; meta: ScriptMeta }>
  warns: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.npmPackagesAreBotCoOwned')
const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-bot-co-owned-root-'),
)

const state: BotCoOwnedMockState = {
  errors: [],
  gitSyncResult: { status: 0, stdout: '' },
  httpHandler: async () => ({ json: () => ({}), ok: true, status: 200 }),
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
  path.join(SCRIPTS_DIR, 'check/npm-packages-are-bot-co-owned.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const LOGGER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const HTTP_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'http-request.mts')).href
const GIT_EXEC_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'git/exec.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?bot-co-owned-mock=1'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === PATHS_URL ||
        resolved.url === LOGGER_URL ||
        resolved.url === HTTP_URL ||
        resolved.url === GIT_EXEC_URL ||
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
          const s = globalThis[Symbol.for('vowen.test.npmPackagesAreBotCoOwned')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === `${LOGGER_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.npmPackagesAreBotCoOwned')]
          const logger = {
            error: msg => s.errors.push(String(msg)),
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
          const s = globalThis[Symbol.for('vowen.test.npmPackagesAreBotCoOwned')]
          export function httpRequest(url, options) {
            return s.httpHandler(url, options)
          }
        `,
      }
    }
    if (url === `${GIT_EXEC_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.npmPackagesAreBotCoOwned')]
          export function gitSync() {
            return s.gitSyncResult
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.npmPackagesAreBotCoOwned')].isMain
          }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.npmPackagesAreBotCoOwned')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  CO_OWNER,
  collectDeclaredPublishedNames,
  collectPublishableNames,
  collectTrackedManifestNames,
  isPlatformSplitDepOf,
  main,
  readRegistryMaintainers,
} =
  await import('../../../../.vowen/scripts/check/npm-packages-are-bot-co-owned.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRepoRoot, { force: true, recursive: true })
})

describe('npm-packages-are-bot-co-owned', () => {
  const originalArgv = process.argv
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.argv = originalArgv
    process.exitCode = originalExitCode
    state.errors.length = 0
    state.logs.length = 0
    state.warns.length = 0
    state.gitSyncResult = { status: 0, stdout: '' }
    rmSync(path.join(tempRepoRoot, '.config'), { force: true, recursive: true })
    rmSync(path.join(tempRepoRoot, 'packages'), {
      force: true,
      recursive: true,
    })
  })

  it('recognizes platform-split optional dependency siblings', () => {
    assert.equal(isPlatformSplitDepOf('@vowen/linux-x64', 'vowen'), true)
    assert.equal(isPlatformSplitDepOf('vowen-darwin-arm64', 'vowen'), true)
    assert.equal(isPlatformSplitDepOf('vowen.win32', 'vowen'), true)
    assert.equal(isPlatformSplitDepOf('unrelated-pkg', 'vowen'), false)
  })

  it('collects tracked manifest names and declared publishedPackages cleanly', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-co-own-collect-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    state.gitSyncResult = { status: 1, stdout: 'package.json\n' }
    assert.deepEqual(collectTrackedManifestNames(dir), [])
    assert.deepEqual(collectDeclaredPublishedNames(dir), [])

    mkdirSync(path.join(dir, '.config/repo'), { recursive: true })
    writeFileSync(
      path.join(dir, '.config/repo/vowen.json'),
      JSON.stringify({ release: { publishedPackages: 'bad' } }),
      'utf8',
    )
    assert.deepEqual(collectDeclaredPublishedNames(dir), [])

    writeFileSync(
      path.join(dir, '.config/repo/vowen.json'),
      JSON.stringify({
        release: { publishedPackages: ['extra-pkg', 42, 'alpha'] },
      }),
      'utf8',
    )
    assert.deepEqual(collectDeclaredPublishedNames(dir), ['extra-pkg', 'alpha'])

    mkdirSync(path.join(dir, 'packages/a'), { recursive: true })
    mkdirSync(path.join(dir, 'packages/b'), { recursive: true })
    mkdirSync(path.join(dir, 'packages/c'), { recursive: true })
    mkdirSync(path.join(dir, 'packages/d'), { recursive: true })
    writeFileSync(
      path.join(dir, 'packages/a/package.json'),
      JSON.stringify({
        name: 'alpha',
        optionalDependencies: {
          '@alpha/linux-x64': '1.0.0',
          'alpha-darwin-arm64': '1.0.0',
          'other-dep': '1.0.0',
        },
      }),
      'utf8',
    )
    writeFileSync(
      path.join(dir, 'packages/b/package.json'),
      JSON.stringify({ name: 'priv', private: true }),
      'utf8',
    )
    writeFileSync(
      path.join(dir, 'packages/c/package.json'),
      '{not-json',
      'utf8',
    )
    writeFileSync(
      path.join(dir, 'packages/d/package.json'),
      JSON.stringify({ name: 'beta' }),
      'utf8',
    )

    state.gitSyncResult = {
      status: 0,
      stdout:
        'packages/a/package.json\r\npackages/b/package.json\npackages/c/package.json\npackages/d/package.json\n',
    }
    assert.deepEqual(collectPublishableNames(dir), [
      '@alpha/linux-x64',
      'alpha',
      'alpha-darwin-arm64',
      'beta',
      'extra-pkg',
    ])

    state.gitSyncResult = { status: 0, stdout: undefined }
    assert.deepEqual(collectTrackedManifestNames(dir), [])
  })

  it('reads sorted maintainer names from registry and handles 404, non-ok, and missing lists', async () => {
    const urls: string[] = []
    state.httpHandler = async url => {
      urls.push(url)
      return { json: () => ({}), ok: false, status: 404 }
    }
    assert.equal(await readRegistryMaintainers('@vowen/odai'), undefined)
    assert.deepEqual(urls, ['https://registry.npmjs.org/@vowen%2fodai'])

    state.httpHandler = async () => ({
      json: () => ({}),
      ok: false,
      status: 500,
    })
    await assert.rejects(
      () => readRegistryMaintainers('vowen'),
      /registry answered 500 for vowen/,
    )

    state.httpHandler = async () => ({
      json: () => ({ maintainers: 'invalid' }),
      ok: true,
      status: 200,
    })
    assert.equal(await readRegistryMaintainers('vowen'), undefined)

    state.httpHandler = async () => ({
      json: () => ({
        maintainers: [
          { name: 'zoe' },
          { email: 'noname@example.com' },
          { name: CO_OWNER },
          { name: 'alice' },
        ],
      }),
      ok: true,
      status: 200,
    })
    assert.deepEqual(await readRegistryMaintainers('vowen'), [
      'alice',
      CO_OWNER,
      'zoe',
    ])
  })

  it('main handles empty repos, unreachable registry, co-owned/unpublished packages, and missing co-owner', async () => {
    process.argv = ['node', 'script.mts']
    await main()
    assert.deepEqual(state.logs, [
      '[npm-packages-are-bot-co-owned] no publishable package names here (not applicable).',
    ])

    state.logs.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.deepEqual(state.logs, [])

    mkdirSync(path.join(tempRepoRoot, '.config/repo'), { recursive: true })
    writeFileSync(
      path.join(tempRepoRoot, '.config/repo/vowen.json'),
      JSON.stringify({
        release: { publishedPackages: ['pkg-a', 'pkg-b'] },
      }),
      'utf8',
    )

    state.httpHandler = async () => {
      throw new Error('offline')
    }
    await main()
    assert.deepEqual(state.warns, [
      '[npm-packages-are-bot-co-owned] registry unreachable — NOT VERIFIED (an unread source is never a pass).',
    ])

    state.httpHandler = async url => {
      if (url.endsWith('/pkg-a')) {
        return {
          json: () => ({ maintainers: [{ name: CO_OWNER }] }),
          ok: true,
          status: 200,
        }
      }
      return { json: () => ({}), ok: false, status: 404 }
    }
    process.argv = ['node', 'script.mts']
    await main()
    assert.deepEqual(state.logs, [
      '[npm-packages-are-bot-co-owned] 1 name(s) not yet published — skipped: pkg-b',
      `[npm-packages-are-bot-co-owned] 1 published package(s) all carry ${CO_OWNER}.`,
    ])

    state.logs.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.deepEqual(state.logs, [])

    state.httpHandler = async () => ({
      json: () => ({ maintainers: [{ name: 'solo-human' }] }),
      ok: true,
      status: 200,
    })
    await main()
    assert.equal(process.exitCode, 1)
    assert.match(state.errors[0]!, /published package\(s\) missing/)
    assert.ok(state.errors.some(line => line.includes('pkg-a')))
    assert.ok(
      state.errors.some(line =>
        line.includes('--pkg pkg-a --pkg pkg-b --drive'),
      ),
    )

    state.errors.length = 0
    process.exitCode = undefined
    await main({ mode: 'report' })
    assert.equal(process.exitCode, undefined)
    assert.match(
      state.errors[0]!,
      /\(report-only\) published package\(s\) missing/,
    )
    assert.match(
      state.errors.at(-1)!,
      /report-only mode: exiting 0 with 2 finding\(s\)/,
    )
  })

  it('registers CLI entrypoint with runMain when executed as main module', async () => {
    assert.equal(state.runMainCalls.length, 1)
    const [{ fn, meta }] = state.runMainCalls
    assert.match(meta.describe, /vowen bot as a maintainer/)
    assert.equal(meta.json, 'result')
    await fn()
  })
})
