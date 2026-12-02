import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface SpawnSyncMockResult {
  error?: (Error & { code?: string }) | undefined
  status: number | null
  stdout?: string | undefined
  stderr?: string | undefined
}

interface DebugCall {
  readonly namespaces: string
  readonly args: unknown[]
}

interface MockState {
  debugCalls: DebugCall[]
  errors: string[]
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: { describe: string; help: string; json: string }
  }>
  setAdapters: (adapters: Array<{ dest: string }>) => void
  setRepoRoot: (value: string) => void
  spawnSyncImpl: (
    cmd: string,
    args: readonly string[],
    opts: unknown,
  ) => SpawnSyncMockResult
}

const MOCK_KEY = Symbol.for('vowen.test.openCodeGuardBridgeMocks')
const mockState: MockState = {
  debugCalls: [],
  errors: [],
  runMainCalls: [],
  setAdapters: () => {},
  setRepoRoot: () => {},
  spawnSyncImpl: () => {
    const err = new Error('ENOENT') as Error & { code?: string }
    err.code = 'ENOENT'
    return { error: err, status: null }
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:opencode-bridge-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:opencode-bridge-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.openCodeGuardBridgeMocks')]
          export async function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:opencode-bridge-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.openCodeGuardBridgeMocks')]
          const logger = {
            error(message) { state.errors.push(String(message)) },
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === 'mock:opencode-bridge-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.openCodeGuardBridgeMocks')]
          export function debugNs(namespaces, ...args) {
            state.debugCalls.push({ namespaces, args })
          }
        `,
      }
    }
    if (url === 'mock:opencode-bridge-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.openCodeGuardBridgeMocks')]
          export let REPO_ROOT = ''
          state.setRepoRoot = value => {
            REPO_ROOT = value
          }
        `,
      }
    }
    if (url === 'mock:opencode-bridge-adapters') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.openCodeGuardBridgeMocks')]
          export let ADAPTERS = [{ dest: '.opencode/plugins/vowen-guards.ts' }]
          state.setAdapters = value => {
            ADAPTERS = value
          }
        `,
      }
    }
    if (url === 'mock:opencode-bridge-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.openCodeGuardBridgeMocks')]
          export function spawnSync(cmd, args, opts) {
            return state.spawnSyncImpl(cmd, args, opts)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/opencode-guard-bridge-is-loadable.mts',
      )
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:opencode-bridge-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:opencode-bridge-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:opencode-bridge-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:opencode-bridge-debug' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:opencode-bridge-paths' }
      }
      if (specifier === '../gen/harness-adapters.mts') {
        return { shortCircuit: true, url: 'mock:opencode-bridge-adapters' }
      }
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:opencode-bridge-child-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  BRIDGE_REL,
  exportShapeIsValid,
  extensionIsLoadable,
  INERT_EXTENSIONS,
  inspectionFinding,
  LOADABLE_EXTENSIONS,
  main,
  PLUGIN_DIR_REL,
  probeOpenCodeInspection,
  SCRIPT_META,
  undiscoverablePluginFindings,
} =
  await import('../../../../.vowen/scripts/check/opencode-guard-bridge-is-loadable.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function writeBridge(repoRoot: string, source: string): void {
  const abs = path.join(repoRoot, BRIDGE_REL)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, source, 'utf8')
}

function resetMocks(): void {
  mockState.debugCalls = []
  mockState.errors = []
  mockState.setAdapters([{ dest: BRIDGE_REL }])
  mockState.spawnSyncImpl = () => {
    const err = new Error('ENOENT') as Error & { code?: string }
    err.code = 'ENOENT'
    return { error: err, status: null }
  }
}

test('extensionIsLoadable accepts .js/.ts and rejects other extensions', () => {
  assert.deepEqual(LOADABLE_EXTENSIONS, ['.js', '.ts'])
  assert.deepEqual(extensionIsLoadable('.opencode/plugins/vowen-guards.ts'), {
    ok: true,
  })
  assert.deepEqual(extensionIsLoadable('.opencode/plugins/vowen-guards.js'), {
    ok: true,
  })

  const bad = extensionIsLoadable('.opencode/plugins/vowen-guards.mts')
  assert.equal(bad.ok, false)
  assert.match(bad.reason!, /uses '\.mts'/)
})

test('undiscoverablePluginFindings skips loadable and inert extensions and flags others', () => {
  assert.equal(PLUGIN_DIR_REL, '.opencode/plugins')
  assert.deepEqual(INERT_EXTENSIONS, ['.md'])
  assert.deepEqual(
    undiscoverablePluginFindings(['README.md', 'a.ts', 'b.js']),
    [],
  )

  const findings = undiscoverablePluginFindings([
    'README.md',
    'helper.mts',
    'widget.tsx',
  ])
  assert.equal(findings.length, 2)
  assert.match(findings[0]!, /\.opencode\/plugins\/helper\.mts is never loaded/)
  assert.match(findings[1]!, /\.opencode\/plugins\/widget\.tsx is never loaded/)
})

test('exportShapeIsValid validates default export shapes for OpenCode v1 and v2', () => {
  assert.equal(exportShapeIsValid(undefined).ok, false)
  assert.match(exportShapeIsValid({}).reason!, /no default export/)

  for (const invalidDefault of [null, () => {}, 'string', 42]) {
    const res = exportShapeIsValid({ default: invalidDefault })
    assert.equal(res.ok, false)
    assert.match(res.reason!, /default export is /)
  }

  const missingSetup = exportShapeIsValid({ default: {} })
  assert.equal(missingSetup.ok, false)
  assert.match(missingSetup.reason!, /OpenCode 2 requires setup\(\)/)

  assert.deepEqual(exportShapeIsValid({ default: { setup() {} } }), {
    ok: true,
  })

  const missingServer = exportShapeIsValid(
    { default: { id: 'bridge' } },
    { major: 1 },
  )
  assert.equal(missingServer.ok, false)
  assert.match(missingServer.reason!, /OpenCode 1 requires server\(\)/)

  for (const badId of [undefined, 123, '', '   ']) {
    const res = exportShapeIsValid(
      { default: { id: badId, server() {} } },
      { major: 1 },
    )
    assert.equal(res.ok, false)
    assert.match(res.reason!, /non-empty id/)
  }

  assert.deepEqual(
    exportShapeIsValid(
      { default: { id: 'vowen-guards', server() {} } },
      { major: 1 },
    ),
    { ok: true },
  )
})

test('probeOpenCodeInspection handles missing, probe-failed, supported, and unsupported outputs', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'opencode-probe-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  resetMocks()
  mockState.setRepoRoot(dir)

  // Missing binary (ENOENT)
  assert.deepEqual(probeOpenCodeInspection(), { status: 'missing' })

  // Non-ENOENT error
  mockState.spawnSyncImpl = () => ({
    error: new Error('spawn failure'),
    status: null,
    stderr: '  permission denied  ',
  })
  assert.deepEqual(probeOpenCodeInspection(), {
    status: 'probe-failed',
    exitCode: null,
    stderr: 'permission denied',
  })

  // Non-zero exit with undefined stderr
  mockState.spawnSyncImpl = () => ({
    status: 2,
    stderr: undefined,
  })
  assert.deepEqual(probeOpenCodeInspection(), {
    status: 'probe-failed',
    exitCode: 2,
    stderr: '',
  })

  // Supported v2 and v1 versions
  mockState.spawnSyncImpl = () => ({
    status: 0,
    stdout: 'opencode v2.0.8\n',
  })
  assert.deepEqual(probeOpenCodeInspection(), {
    status: 'static-only',
    major: 2,
  })

  mockState.spawnSyncImpl = () => ({
    status: 0,
    stdout: '1.4.0',
  })
  assert.deepEqual(probeOpenCodeInspection(), {
    status: 'static-only',
    major: 1,
  })

  // Unsupported version or missing stdout
  mockState.spawnSyncImpl = () => ({
    status: 0,
    stdout: ' 3.0.0 ',
  })
  assert.deepEqual(probeOpenCodeInspection(), {
    status: 'unsupported',
    stdout: '3.0.0',
  })

  mockState.spawnSyncImpl = () => ({
    status: 0,
    stdout: undefined,
  })
  assert.deepEqual(probeOpenCodeInspection(), {
    status: 'unsupported',
    stdout: '',
  })
})

test('inspectionFinding formats probe-failed and unsupported results and returns undefined otherwise', () => {
  assert.equal(inspectionFinding({ status: 'missing' }), undefined)
  assert.equal(
    inspectionFinding({ status: 'static-only', major: 2 }),
    undefined,
  )

  const withStderr = inspectionFinding({
    status: 'probe-failed',
    exitCode: 127,
    stderr: 'bad binary',
  })
  assert.match(withStderr!, /exit 127 — bad binary; wanted exit 0/)

  const withoutStderr = inspectionFinding({
    status: 'probe-failed',
    exitCode: null,
    stderr: '',
  })
  assert.match(withoutStderr!, /exit null; wanted exit 0/)

  const unsupported = inspectionFinding({
    status: 'unsupported',
    stdout: 'v3.0.0',
  })
  assert.match(unsupported!, /"v3\.0\.0"; wanted major 1 or 2/)
})

test('entrypoint wiring passes valid bridge via runMain when OpenCode v2 is detected', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'opencode-bridge-ok-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  resetMocks()
  mockState.setRepoRoot(dir)
  mockState.spawnSyncImpl = () => ({ status: 0, stdout: 'opencode v2.0.8\n' })
  writeBridge(dir, 'export default { setup() {} }\n')
  writeFileSync(path.join(dir, PLUGIN_DIR_REL, 'README.md'), '# Bridge\n')

  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta, SCRIPT_META)
  assert.equal(entry.meta.json, 'result')

  process.exitCode = undefined
  const result = (await entry.fn()) as {
    exitCode: number
    data: { inspection: unknown; liveVerified: boolean }
  }
  assert.equal(result.exitCode, 0)
  assert.deepEqual(result.data, {
    inspection: { status: 'static-only', major: 2 },
    liveVerified: false,
  })
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(mockState.errors, [])
  assert.equal(mockState.debugCalls.length, 2)
})

test('main reports missing adapters, non-loadable extensions, missing bridge, and probe failure', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'opencode-bridge-missing-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  resetMocks()
  mockState.setRepoRoot(dir)
  mockState.setAdapters([])
  mockState.spawnSyncImpl = () => ({ status: 1, stderr: 'crashed' })

  process.exitCode = undefined
  const noAdapterRes = await main()
  assert.equal(noAdapterRes.exitCode, 1)
  assert.equal(process.exitCode, 1)
  assert.match(noAdapterRes.error!, /no adapter emits/)
  assert.match(noAdapterRes.error!, /is missing/)
  assert.match(noAdapterRes.error!, /exited non-zero/)
  assert.equal(mockState.errors.length, 3)

  // Non-loadable adapter extension (.mts)
  mockState.errors = []
  mockState.setAdapters([{ dest: '.opencode/plugins/vowen-guards.mts' }])
  process.exitCode = undefined
  const badExtRes = await main()
  assert.equal(badExtRes.exitCode, 1)
  assert.match(badExtRes.error!, /uses '\.mts'/)
})

test('main reports bridge import errors', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'opencode-bridge-import-err-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  resetMocks()
  mockState.setRepoRoot(dir)
  writeBridge(dir, 'throw new Error("boom during import")\n')

  process.exitCode = undefined
  const res = await main()
  assert.equal(res.exitCode, 1)
  assert.equal(process.exitCode, 1)
  assert.match(res.error!, /does not import: boom during import/)
})

test('main checks both v1 and v2 when opencode is missing and flags undiscoverable files', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'opencode-bridge-v1v2-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  resetMocks()
  mockState.setRepoRoot(dir)
  // Valid for v2 only, fails v1 requirements.
  writeBridge(dir, 'export default { setup() {} }\n')
  writeFileSync(path.join(dir, PLUGIN_DIR_REL, 'stray.mts'), 'export {}\n')

  process.exitCode = undefined
  const res = await main()
  assert.equal(res.exitCode, 1)
  assert.equal(process.exitCode, 1)
  assert.match(res.error!, /OpenCode 1 requires server\(\)/)
  assert.match(res.error!, /stray\.mts is never loaded/)
})
