import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface NodeContinuityMockState {
  debugCalls: Array<{ args: unknown[]; namespace: string }>
  errors: string[]
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
  spawnSyncCalls: Array<{
    args: readonly string[]
    cmd: string
    options: unknown
  }>
  spawnSyncResult: { status: number | null; stdout: string | null | undefined }
}

const MOCK_KEY = Symbol.for('vowen.test.packageManagerNodeIsContinuous')
const state: NodeContinuityMockState = {
  debugCalls: [],
  errors: [],
  runMainCalls: [],
  spawnSyncCalls: [],
  spawnSyncResult: { status: 0, stdout: `${process.execPath}\n` },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/package-manager-node-is-continuous.mts'),
).href
const LOGGER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?pm-node-continuous-mock=1'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === `${LOGGER_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.packageManagerNodeIsContinuous')]
          const logger = {
            error: msg => s.errors.push(String(msg)),
          }
          export function getScriptLogger() { return logger }
        `,
      }
    }
    if (url === `${DEBUG_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.packageManagerNodeIsContinuous')]
          export function debugNs(namespace, ...args) {
            s.debugCalls.push({ namespace, args })
          }
        `,
      }
    }
    if (url === `${CHILD_PROCESS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.packageManagerNodeIsContinuous')]
          export function spawnSync(cmd, args, options) {
            s.spawnSyncCalls.push({ cmd, args, options })
            return s.spawnSyncResult
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.packageManagerNodeIsContinuous')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === LOGGER_URL ||
        resolved.url === DEBUG_URL ||
        resolved.url === CHILD_PROCESS_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const {
  isNodeExecutablePath,
  main,
  packageManagerNodeExecutables,
  sameExecutable,
} =
  await import('../../../../.vowen/scripts/check/package-manager-node-is-continuous.mts')

const originalExitCode = process.exitCode
const hadNpmNodeExecPath = Object.hasOwn(process.env, 'npm_node_execpath')
const originalNpmNodeExecPath = process.env['npm_node_execpath']

afterEach(() => {
  state.debugCalls.length = 0
  state.errors.length = 0
  state.spawnSyncCalls.length = 0
  state.spawnSyncResult = { status: 0, stdout: `${process.execPath}\n` }
  process.exitCode = originalExitCode
  if (hadNpmNodeExecPath) {
    process.env['npm_node_execpath'] = originalNpmNodeExecPath
  } else {
    delete process.env['npm_node_execpath']
  }
})

after(() => {
  hooks.deregister()
})

describe('package-manager-node-is-continuous', () => {
  it('sameExecutable resolves realpaths and falls back to path.resolve on missing files', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pm-node-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const target = path.join(dir, 'node')
    const other = path.join(dir, 'other-node')
    const link = path.join(dir, 'node-link')
    writeFileSync(target, '')
    writeFileSync(other, '')
    symlinkSync(target, link)

    assert.equal(sameExecutable(target, link), true)
    assert.equal(sameExecutable(target, other), false)

    const missingA = path.join(dir, 'missing', '..', 'ghost-a')
    const missingB = path.join(dir, 'ghost-a')
    const missingC = path.join(dir, 'ghost-b')
    assert.equal(sameExecutable(missingA, missingB), true)
    assert.equal(sameExecutable(missingA, missingC), false)
  })

  it('isNodeExecutablePath matches node and node.exe case-insensitively', () => {
    assert.equal(isNodeExecutablePath('node'), true)
    assert.equal(isNodeExecutablePath('/usr/local/bin/node'), true)
    assert.equal(
      isNodeExecutablePath('C:\\Program Files\\nodejs\\node.exe'),
      true,
    )
    assert.equal(isNodeExecutablePath('C:\\nodejs\\NODE.EXE'), true)
    assert.equal(isNodeExecutablePath('/usr/local/bin/pnpm'), false)
    assert.equal(isNodeExecutablePath('pnpm.exe'), false)
    assert.equal(isNodeExecutablePath(''), false)
  })

  it('packageManagerNodeExecutables includes npmNodeExecPath only when it names a Node executable', () => {
    assert.deepEqual(
      packageManagerNodeExecutables({
        executablePath: '/a/bin/node',
        npmNodeExecPath: undefined,
      }),
      ['/a/bin/node'],
    )
    assert.deepEqual(
      packageManagerNodeExecutables({
        executablePath: '/a/bin/node',
        npmNodeExecPath: '/usr/local/bin/pnpm',
      }),
      ['/a/bin/node'],
    )
    assert.deepEqual(
      packageManagerNodeExecutables({
        executablePath: '/a/bin/node',
        npmNodeExecPath: '/b/bin/node',
      }),
      ['/b/bin/node', '/a/bin/node'],
    )
  })

  it('main passes and logs debugNs when child and lifecycle Node match process.execPath', () => {
    delete process.env['npm_node_execpath']
    state.spawnSyncResult = { status: 0, stdout: `${process.execPath}\n` }
    main()

    assert.equal(state.errors.length, 0)
    assert.equal(process.exitCode, originalExitCode)
    assert.equal(state.spawnSyncCalls.length, 1)
    assert.equal(state.spawnSyncCalls[0]!.cmd, process.execPath)
    assert.deepEqual(state.spawnSyncCalls[0]!.args, ['-p', 'process.execPath'])
    assert.equal(state.debugCalls.length, 1)
    assert.equal(state.debugCalls[0]!.namespace, 'vowen:check')

    state.debugCalls.length = 0
    process.env['npm_node_execpath'] = process.execPath
    main()
    assert.equal(state.errors.length, 0)
    assert.equal(state.debugCalls.length, 1)
  })

  it('main fails with exitCode 1 when child or lifecycle Node mismatches or probe fails', () => {
    process.env['npm_node_execpath'] = '/nonexistent/other/bin/node'
    state.spawnSyncResult = { status: 0, stdout: `${process.execPath}\n` }
    main()

    assert.equal(process.exitCode, 1)
    assert.equal(state.errors.length, 1)
    assert.match(
      state.errors[0]!,
      /Lifecycle Node: \/nonexistent\/other\/bin\/node/,
    )
    assert.match(
      state.errors[0]!,
      new RegExp(
        `Child Node: ${process.execPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
      ),
    )

    state.errors.length = 0
    process.exitCode = originalExitCode
    delete process.env['npm_node_execpath']
    state.spawnSyncResult = { status: 1, stdout: undefined }
    main()

    assert.equal(process.exitCode, 1)
    assert.equal(state.errors.length, 1)
    assert.match(state.errors[0]!, /Lifecycle Node: \(not provided\)/)
    assert.match(state.errors[0]!, /Child Node: \(probe failed\)/)
  })

  it('registers CLI entrypoint via runMain when executed as main module', () => {
    assert.equal(state.runMainCalls.length, 1)
    const [{ fn, meta }] = state.runMainCalls
    assert.match(meta.describe, /Node runtime/)
    assert.match(meta.help, /package-manager-node-is-continuous\.mts/)
    assert.equal(meta.json, 'result')

    state.spawnSyncResult = { status: 0, stdout: `${process.execPath}\n` }
    fn()
    assert.equal(state.debugCalls.length, 1)
  })
})
