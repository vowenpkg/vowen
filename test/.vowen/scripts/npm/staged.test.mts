import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

const MOCK_KEY = Symbol.for('vowen.test.npmStagedMocks')

interface StagedMockState {
  isMain: boolean
  isMainCalls: string[]
  runMainCalls: Array<{ main: unknown; meta: ScriptMeta | undefined }>
  runNpmStagedCalls: number
}

const mockState: StagedMockState = {
  isMain: true,
  isMainCalls: [],
  runMainCalls: [],
  runNpmStagedCalls: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (relativePath: string) =>
  pathToFileURL(fileURLToPath(new URL(relativePath, import.meta.url))).href

const STAGED_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/npm/staged.mts', import.meta.url),
)
const STAGED_URL = pathToFileURL(STAGED_PATH).href
const IS_MAIN_URL = resolveUrl(
  '../../../../.vowen/scripts/process/is-main-module.mts',
)
const RUN_MAIN_URL = resolveUrl(
  '../../../../.vowen/scripts/process/main/run.mts',
)
const UTIL_URL = resolveUrl('../../../../.vowen/scripts/npm/util.mts')

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:npm-staged-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmStagedMocks')]
          export function isMainModule(importMetaUrl) {
            state.isMainCalls.push(importMetaUrl)
            return state.isMain
          }
        `,
      }
    }
    if (url === 'mock:npm-staged-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmStagedMocks')]
          export function runMain(main, meta) {
            state.runMainCalls.push({ main, meta })
          }
        `,
      }
    }
    if (url === 'mock:npm-staged-util') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmStagedMocks')]
          export async function runNpmStaged() {
            state.runNpmStagedCalls += 1
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === STAGED_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === IS_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:npm-staged-is-main' }
      }
      if (resolved.url === RUN_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:npm-staged-run-main' }
      }
      if (resolved.url === UTIL_URL) {
        return { shortCircuit: true, url: 'mock:npm-staged-util' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('registers runMain with runNpmStaged and script metadata when invoked as main', async () => {
  mockState.isMain = true
  mockState.isMainCalls.length = 0
  mockState.runMainCalls.length = 0
  mockState.runNpmStagedCalls = 0

  await import('../../../../.vowen/scripts/npm/staged.mts')

  assert.equal(mockState.isMainCalls.length, 1)
  assert.equal(mockState.isMainCalls[0], STAGED_URL)
  assert.equal(mockState.runMainCalls.length, 1)

  const call = mockState.runMainCalls[0]!
  assert.equal(typeof call.main, 'function')
  assert.equal(
    call.meta?.describe,
    "lists this repository's unpublished staged npm packages",
  )
  assert.equal(call.meta?.json, 'result')
  assert.equal(call.meta?.help, 'Usage: pnpm run npm:staged [--json]')

  await (call.main as () => Promise<void>)()
  assert.equal(mockState.runNpmStagedCalls, 1)
})

test('answers --describe --json and --help via CLI entrypoint without running staged listing', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-staged-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context)
    if (resolved.url.endsWith('/.vowen/scripts/npm/util.mts')) {
      return { shortCircuit: true, url: 'mock:npm-util-cli' }
    }
    return resolved
  },
  load(url, context, nextLoad) {
    if (url === 'mock:npm-util-cli') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export async function runNpmStaged() { throw new Error("unexpected runNpmStaged") }',
      }
    }
    return nextLoad(url, context)
  },
})
`,
    'utf8',
  )

  const describeResult = spawnSync(
    process.execPath,
    ['--import', hookPath, STAGED_PATH, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0)
  const manifest = JSON.parse(describeResult.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'staged.mts')
  assert.equal(
    manifest.description,
    "lists this repository's unpublished staged npm packages",
  )

  const helpResult = spawnSync(
    process.execPath,
    ['--import', hookPath, STAGED_PATH, '--help'],
    { encoding: 'utf8' },
  )
  assert.equal(helpResult.status, 0)
  assert.match(helpResult.stdout, /Usage: pnpm run npm:staged \[--json\]/)
})
