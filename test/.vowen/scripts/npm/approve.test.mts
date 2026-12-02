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

const MOCK_KEY = Symbol.for('vowen.test.npmApproveMocks')

interface ApproveMockState {
  isMain: boolean
  isMainCalls: string[]
  runMainCalls: Array<{ main: unknown; meta: ScriptMeta | undefined }>
  runNpmApproveCalls: number
}

const mockState: ApproveMockState = {
  isMain: true,
  isMainCalls: [],
  runMainCalls: [],
  runNpmApproveCalls: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (relativePath: string) =>
  pathToFileURL(fileURLToPath(new URL(relativePath, import.meta.url))).href

const APPROVE_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/npm/approve.mts', import.meta.url),
)
const APPROVE_URL = pathToFileURL(APPROVE_PATH).href
const IS_MAIN_URL = resolveUrl(
  '../../../../.vowen/scripts/process/is-main-module.mts',
)
const RUN_MAIN_URL = resolveUrl(
  '../../../../.vowen/scripts/process/main/run.mts',
)
const UTIL_URL = resolveUrl('../../../../.vowen/scripts/npm/util.mts')

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:npm-approve-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmApproveMocks')]
          export function isMainModule(importMetaUrl) {
            state.isMainCalls.push(importMetaUrl)
            return state.isMain
          }
        `,
      }
    }
    if (url === 'mock:npm-approve-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmApproveMocks')]
          export function runMain(main, meta) {
            state.runMainCalls.push({ main, meta })
          }
        `,
      }
    }
    if (url === 'mock:npm-approve-util') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmApproveMocks')]
          export async function runNpmApprove() {
            state.runNpmApproveCalls += 1
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === APPROVE_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === IS_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:npm-approve-is-main' }
      }
      if (resolved.url === RUN_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:npm-approve-run-main' }
      }
      if (resolved.url === UTIL_URL) {
        return { shortCircuit: true, url: 'mock:npm-approve-util' }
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

test('registers runMain with runNpmApprove and script metadata when invoked as main', async () => {
  mockState.isMain = true
  mockState.isMainCalls.length = 0
  mockState.runMainCalls.length = 0
  mockState.runNpmApproveCalls = 0

  await import('../../../../.vowen/scripts/npm/approve.mts')

  assert.equal(mockState.isMainCalls.length, 1)
  assert.equal(mockState.isMainCalls[0], APPROVE_URL)
  assert.equal(mockState.runMainCalls.length, 1)

  const call = mockState.runMainCalls[0]!
  assert.equal(typeof call.main, 'function')
  assert.equal(
    call.meta?.describe,
    'approves npm staging after exact-byte verification',
  )
  assert.equal(call.meta?.json, 'result')
  assert.match(call.meta?.help ?? '', /--dry-run/)
  assert.match(call.meta?.help ?? '', /--source-sha <sha>/)
  assert.match(call.meta?.help ?? '', /--publish-run-id <id>/)

  await (call.main as () => Promise<void>)()
  assert.equal(mockState.runNpmApproveCalls, 1)
})

test('answers --describe --json and --help via CLI entrypoint without running approval', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-approve-cli-'))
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
        source: 'export async function runNpmApprove() { throw new Error("unexpected runNpmApprove") }',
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
    ['--import', hookPath, APPROVE_PATH, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0)
  const manifest = JSON.parse(describeResult.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'approve.mts')
  assert.equal(
    manifest.description,
    'approves npm staging after exact-byte verification',
  )

  const helpResult = spawnSync(
    process.execPath,
    ['--import', hookPath, APPROVE_PATH, '--help'],
    { encoding: 'utf8' },
  )
  assert.equal(helpResult.status, 0)
  assert.match(helpResult.stdout, /Usage: pnpm run npm:approve/)
})
