import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

interface MockState {
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<unknown>; meta: unknown }>
  setRepoRoot?: ((root: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.authenticatedBrowserPlane')

const state: MockState = {
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
}

;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const hooks = registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.includes(
        '/.vowen/scripts/check/authenticated-browser-plane-is-absent.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:auth-plane-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:auth-plane-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:auth-plane-run-main' }
      }
    }
    return nextResolve(specifier, ctx)
  },
  load(url, ctx, nextLoad) {
    if (url === 'mock:auth-plane-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.authenticatedBrowserPlane')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:auth-plane-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.authenticatedBrowserPlane')].isMain
          }
        `,
      }
    }
    if (url === 'mock:auth-plane-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function runMain(fn, meta) {
            globalThis[Symbol.for('vowen.test.authenticatedBrowserPlane')].runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, ctx)
  },
})

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const mod =
  await import('../../../../.vowen/scripts/check/authenticated-browser-plane-is-absent.mts')
const {
  collectAuthenticatedBrowserPlaneSourceFiles,
  collectAuthenticatedBrowserPlaneViolations,
  isAuthenticatedBrowserOwnerViolation,
  isAuthenticatedBrowserPlaneViolation,
} = mod

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'auth-browser-plane-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('collectAuthenticatedBrowserPlaneSourceFiles walks nested script files and handles errors', t => {
  const dir = createTempDir(t)
  assert.deepEqual(
    collectAuthenticatedBrowserPlaneSourceFiles(path.join(dir, 'missing')),
    [],
  )

  const fileAsRoot = path.join(dir, 'not-a-dir.txt')
  writeFileSync(fileAsRoot, 'hello')
  assert.throws(() => collectAuthenticatedBrowserPlaneSourceFiles(fileAsRoot), {
    code: 'ENOTDIR',
  })

  const root = path.join(dir, 'tree')
  mkdirSync(path.join(root, 'nested'), { recursive: true })
  writeFileSync(path.join(root, 'a.js'), '')
  writeFileSync(path.join(root, 'b.mjs'), '')
  writeFileSync(path.join(root, 'nested', 'c.mts'), '')
  writeFileSync(path.join(root, 'nested', 'd.ts'), '')
  writeFileSync(path.join(root, 'nested', 'ignored.md'), '')

  const found = collectAuthenticatedBrowserPlaneSourceFiles(root).toSorted()
  assert.deepEqual(found, [
    path.join(root, 'a.js'),
    path.join(root, 'b.mjs'),
    path.join(root, 'nested', 'c.mts'),
    path.join(root, 'nested', 'd.ts'),
  ])
})

test('violation helpers classify debugger, persistent profile, npm auth openers, and scratch owners', () => {
  assert.equal(
    isAuthenticatedBrowserPlaneViolation(
      {
        path: 'scripts/a.mts',
        source: 'await client.debugger.sendCommand("x")',
      },
      'scripts/a.mts',
    ),
    true,
  )
  assert.equal(
    isAuthenticatedBrowserPlaneViolation(
      {
        path: 'scripts/a.mts',
        source: 'const flag = "--user-data-dir=/tmp/x"',
      },
      'scripts/a.mts',
    ),
    true,
  )
  assert.equal(
    isAuthenticatedBrowserPlaneViolation(
      { path: 'scripts/npm/auth/run.mts', source: 'spawn("xdg-open", [url])' },
      'scripts/npm/auth/run.mts',
    ),
    true,
  )
  assert.equal(
    isAuthenticatedBrowserPlaneViolation(
      { path: 'scripts/npm/auth/run.mts', source: 'console.log("safe")' },
      'scripts/npm/auth/run.mts',
    ),
    false,
  )
  assert.equal(
    isAuthenticatedBrowserPlaneViolation(
      { path: 'scripts/other.mts', source: 'spawn("open", [url])' },
      'scripts/other.mts',
    ),
    false,
  )

  // Scratch owners allow raw playwright-core / launchPersistentContext, but not CDP or bridge patterns.
  assert.equal(
    isAuthenticatedBrowserOwnerViolation(
      "import { Page } from 'playwright-core'\nlaunchPersistentContext()",
      'scripts/vowen/browser/scratch-renderer.mts',
    ),
    false,
  )
  assert.equal(
    isAuthenticatedBrowserOwnerViolation(
      'chromium.connectOverCDP(url)',
      'scripts/vowen/browser/scratch-renderer.mts',
    ),
    true,
  )
  assert.equal(
    isAuthenticatedBrowserOwnerViolation(
      "import { BrowserContext } from 'playwright-core'",
      'scripts/vowen/regular.mts',
    ),
    true,
  )
  assert.equal(
    isAuthenticatedBrowserOwnerViolation(
      "import { open } from './browser-session.mts'",
      'scripts/vowen/regular.mts',
    ),
    true,
  )

  const sortedViolations = collectAuthenticatedBrowserPlaneViolations([
    {
      path: '.vowen/scripts/check/authenticated-browser-plane-is-absent.mts',
      source: 'chromium.connectOverCDP(x)',
    },
    {
      path: 'scripts\\z\\bad.mts',
      source: 'const k = "sharedAuth"',
    },
    {
      path: 'scripts/a/bad.mts',
      source: 'const x = BROWSER_BRIDGE_PORT',
    },
    {
      path: 'scripts/clean.mts',
      source: 'export const ok = true',
    },
  ])
  assert.deepEqual(sortedViolations, ['scripts/a/bad.mts', 'scripts/z/bad.mts'])
})

test('main entrypoint passes on clean tree and throws descriptive error on violations', async t => {
  assert.equal(state.runMainCalls.length, 1)

  const cleanRoot = createTempDir(t)
  mkdirSync(path.join(cleanRoot, 'scripts/vowen'), { recursive: true })
  writeFileSync(
    path.join(cleanRoot, 'scripts/vowen/clean.mts'),
    'export const x = 1\n',
  )

  state.setRepoRoot!(cleanRoot)
  await state.runMainCalls[0]!.fn()

  const dirtyRoot = createTempDir(t)
  mkdirSync(path.join(dirtyRoot, 'scripts/repo'), { recursive: true })
  writeFileSync(
    path.join(dirtyRoot, 'scripts/repo/dirty.mts'),
    "const bridge = 'ai:drive:run'\n",
  )

  state.setRepoRoot!(dirtyRoot)
  await assert.rejects(
    () => state.runMainCalls[0]!.fn(),
    /Unsupported browser automation found\. Where: scripts\/repo\/dirty\.mts\./,
  )
})
