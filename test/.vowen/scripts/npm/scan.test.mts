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
import type { WorkflowDispatchSpec } from '../../../../.vowen/scripts/registry/remote-dispatch.mts'

const MOCK_KEY = Symbol.for('vowen.test.npmScanMocks')

interface ScanMockState {
  dispatchExitCode: number
  dispatchSpecs: WorkflowDispatchSpec[]
  isMain: boolean
  isMainCalls: string[]
  runMainCalls: Array<{ main: unknown; meta: ScriptMeta | undefined }>
  scriptArgs: string[]
}

const mockState: ScanMockState = {
  dispatchExitCode: 0,
  dispatchSpecs: [],
  isMain: true,
  isMainCalls: [],
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (relativePath: string) =>
  pathToFileURL(fileURLToPath(new URL(relativePath, import.meta.url))).href

const SCAN_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/npm/scan.mts', import.meta.url),
)
const SCAN_URL = pathToFileURL(SCAN_PATH).href
const IS_MAIN_URL = resolveUrl(
  '../../../../.vowen/scripts/process/is-main-module.mts',
)
const RUN_MAIN_URL = resolveUrl(
  '../../../../.vowen/scripts/process/main/run.mts',
)
const SCRIPT_OUTPUT_URL = resolveUrl(
  '../../../../.vowen/scripts/process/script-output.mts',
)
const REMOTE_DISPATCH_URL = resolveUrl(
  '../../../../.vowen/scripts/registry/remote-dispatch.mts',
)

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:npm-scan-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmScanMocks')]
          export function isMainModule(importMetaUrl) {
            state.isMainCalls.push(importMetaUrl)
            return state.isMain
          }
        `,
      }
    }
    if (url === 'mock:npm-scan-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmScanMocks')]
          export function runMain(main, meta) {
            state.runMainCalls.push({ main, meta })
          }
        `,
      }
    }
    if (url === 'mock:npm-scan-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmScanMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
        `,
      }
    }
    if (url === 'mock:npm-scan-remote-dispatch') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmScanMocks')]
          export async function runWorkflowDispatch(spec) {
            state.dispatchSpecs.push(spec)
            return state.dispatchExitCode
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCAN_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === IS_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:npm-scan-is-main' }
      }
      if (resolved.url === RUN_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:npm-scan-run-main' }
      }
      if (resolved.url === SCRIPT_OUTPUT_URL) {
        return { shortCircuit: true, url: 'mock:npm-scan-script-output' }
      }
      if (resolved.url === REMOTE_DISPATCH_URL) {
        return { shortCircuit: true, url: 'mock:npm-scan-remote-dispatch' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const { buildNpmScanSpec, main, parseNpmScanArgs } =
  await import('../../../../.vowen/scripts/npm/scan.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const VALID_SOURCE_SHA = 'a'.repeat(40)
const VALID_STAGE_SHA1 = 'b'.repeat(40)
const VALID_STAGE_ID = '11111111-1111-4111-8111-111111111111'

const VALID_ARGV = [
  '--package',
  ' @vowen/pkg ',
  '--version',
  ' 1.2.3-rc.1 ',
  '--stage-id',
  ` ${VALID_STAGE_ID} `,
  '--stage-sha1',
  ` ${VALID_STAGE_SHA1} `,
  '--source-sha',
  ` ${VALID_SOURCE_SHA} `,
  '--publish-run-id',
  ' 42 ',
]

test('registers runMain with script metadata when imported as main module', async () => {
  assert.equal(mockState.isMainCalls.length, 1)
  assert.equal(mockState.isMainCalls[0], SCAN_URL)
  assert.equal(mockState.runMainCalls.length, 1)

  const call = mockState.runMainCalls[0]!
  assert.equal(typeof call.main, 'function')
  assert.equal(
    call.meta?.describe,
    'dispatches the source-bound CI scan for exact staged npm bytes',
  )
  assert.equal(call.meta?.json, 'result')
  assert.match(call.meta?.help ?? '', /--publish-run-id <id>/)

  mockState.dispatchSpecs.length = 0
  mockState.dispatchExitCode = 0
  mockState.scriptArgs = [...VALID_ARGV]
  const code = await (call.main as () => Promise<number>)()
  assert.equal(code, 0)
  assert.equal(mockState.dispatchSpecs.length, 1)
})

test('parseNpmScanArgs parses valid flags and rejects missing or malformed inputs', () => {
  assert.deepEqual(parseNpmScanArgs(VALID_ARGV), {
    packageName: '@vowen/pkg',
    publishRunId: '42',
    sourceSha: VALID_SOURCE_SHA,
    stageId: VALID_STAGE_ID,
    stageSha1: VALID_STAGE_SHA1,
    version: '1.2.3-rc.1',
  })

  for (const flag of [
    '--package',
    '--publish-run-id',
    '--source-sha',
    '--stage-id',
    '--stage-sha1',
    '--version',
  ]) {
    const withoutFlag = VALID_ARGV.filter(
      (_item, index, arr) => arr[index] !== flag && arr[index - 1] !== flag,
    )
    assert.throws(
      () => parseNpmScanArgs(withoutFlag),
      new RegExp(`Missing required ${flag} value\\.`),
    )

    const emptyFlag = VALID_ARGV.map((item, index, arr) =>
      arr[index - 1] === flag ? '   ' : item,
    )
    assert.throws(
      () => parseNpmScanArgs(emptyFlag),
      new RegExp(`Missing required ${flag} value\\.`),
    )
  }

  for (const [flag, badValue] of [
    ['--source-sha', 'short'],
    ['--stage-sha1', 'z'.repeat(40)],
    ['--publish-run-id', '0'],
    ['--stage-id', 'not-a-uuid'],
    ['--package', 'INVALID_PKG'],
    ['--version', '1.2'],
  ] as const) {
    const badArgv = VALID_ARGV.map((item, index, arr) =>
      arr[index - 1] === flag ? badValue : item,
    )
    assert.throws(() => parseNpmScanArgs(badArgv), /Invalid npm scan values\./)
  }

  assert.throws(() => parseNpmScanArgs([...VALID_ARGV, '--unknown', '1']))
  assert.throws(() => parseNpmScanArgs([...VALID_ARGV, 'positional']))
})

test('buildNpmScanSpec constructs workflow dispatch inputs', () => {
  const spec = buildNpmScanSpec({
    packageName: '@vowen/decmpfs.rs.node',
    publishRunId: '77',
    sourceSha: VALID_SOURCE_SHA,
    stageId: VALID_STAGE_ID,
    stageSha1: VALID_STAGE_SHA1,
    version: '1.2.3',
  })

  assert.deepEqual(spec, {
    inputs: {
      'task-name': 'Decmpfs publish',
      'scan-package': '@vowen/decmpfs.rs.node',
      'scan-publish-run-id': '77',
      'scan-source-sha': VALID_SOURCE_SHA,
      'scan-stage-id': VALID_STAGE_ID,
      'scan-stage-sha1': VALID_STAGE_SHA1,
      'scan-version': '1.2.3',
    },
    workflow: 'publish-npm.yml',
  })
})

test('main dispatches workflow and sets process.exitCode on non-zero return', async t => {
  const previousExitCode = process.exitCode
  t.after(() => {
    process.exitCode = previousExitCode
  })

  mockState.dispatchSpecs.length = 0
  mockState.scriptArgs = [...VALID_ARGV]
  mockState.dispatchExitCode = 0
  process.exitCode = undefined

  assert.equal(await main(), 0)
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.dispatchSpecs.length, 1)

  mockState.dispatchExitCode = 3
  assert.equal(await main(), 3)
  assert.equal(process.exitCode, 3)
})

test('answers --describe --json and --help via CLI entrypoint without dispatching', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-scan-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context)
    if (resolved.url.endsWith('/.vowen/scripts/registry/remote-dispatch.mts')) {
      return { shortCircuit: true, url: 'mock:npm-scan-dispatch-cli' }
    }
    return resolved
  },
  load(url, context, nextLoad) {
    if (url === 'mock:npm-scan-dispatch-cli') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export async function runWorkflowDispatch() { throw new Error("unexpected dispatch") }',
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
    ['--import', hookPath, SCAN_PATH, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0)
  const manifest = JSON.parse(describeResult.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'scan.mts')
  assert.equal(
    manifest.description,
    'dispatches the source-bound CI scan for exact staged npm bytes',
  )

  const helpResult = spawnSync(
    process.execPath,
    ['--import', hookPath, SCAN_PATH, '--help'],
    { encoding: 'utf8' },
  )
  assert.equal(helpResult.status, 0)
  assert.match(helpResult.stdout, /Usage: pnpm run npm:scan/)
})
