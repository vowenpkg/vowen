import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

interface HookBundleMockState {
  bakePricingCalls: number
  hasSource: boolean
  logs: Array<{ level: 'error' | 'log'; message: string }>
  manifestSource: string
  repoRoot: string
  retireCalls: string[]
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; heavyJob?: string; help: string; json?: string }
  }>
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => { status: number | null }
  tableSource: string
  templateManifestSource: string
  templateTableSource: string
  writeCalls: Array<{ content: string; outputPath: string }>
  writeValidatorsCalls: number
}

const initialRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-hook-bundle-root-'),
)

const MOCK_KEY = Symbol.for('vowen.test.build.hookBundleMocks')
const mockState: HookBundleMockState = {
  bakePricingCalls: 0,
  hasSource: true,
  logs: [],
  manifestSource: '{"hooks":[]}',
  repoRoot: initialRepoRoot,
  retireCalls: [],
  runMainCalls: [],
  spawnCalls: [],
  spawnHandler: () => ({ status: 0 }),
  tableSource: 'export const TABLE = {}\n',
  templateManifestSource: '{"hooks":["template"]}',
  templateTableSource: 'export const TEMPLATE_TABLE = {}\n',
  writeCalls: [],
  writeValidatorsCalls: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const HOOK_BUNDLE_PATH = path.join(SCRIPTS_DIR, 'build/hook-bundle.mts')
const HOOK_BUNDLE_URL = pathToFileURL(HOOK_BUNDLE_PATH).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const GENERATED_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'gen/generated-output.mts'),
).href
const PATHS_UTIL_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'paths/util.mts'),
).href
const HOOK_DISPATCH_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'gen/hook-dispatch.mts'),
).href
const HOOK_VALIDATORS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'gen/hook-validators.mts'),
).href
const PRICING_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'gen/model-pricing-module.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const SOURCE_PRESENT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'member/vowen-source-present.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

const MOCK_QUERY = '?hook-bundle-test-mock=1'
const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`,
    `
import * as real from '${SCRIPT_OUTPUT_URL}'
const state = globalThis[Symbol.for('vowen.test.build.hookBundleMocks')]
const logger = {
  log(message) { state.logs.push({ level: 'log', message }) },
  error(message) { state.logs.push({ level: 'error', message }) },
}
export function getScriptLogger() {
  return logger
}
export function scriptStdio(stdio) {
  return real.scriptStdio(stdio)
}
`,
  ],
  [
    `${GENERATED_OUTPUT_URL}${MOCK_QUERY}`,
    `
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
const state = globalThis[Symbol.for('vowen.test.build.hookBundleMocks')]
export function retireGeneratedOutput(outputPath) {
  state.retireCalls.push(outputPath)
}
export function writeGeneratedOutput(outputPath, content) {
  state.writeCalls.push({ outputPath, content })
  mkdirSync(path.dirname(outputPath), { recursive: true })
  writeFileSync(outputPath, content)
}
`,
  ],
  [
    `${PATHS_UTIL_URL}${MOCK_QUERY}`,
    `
import path from 'node:path'
export function sharedNodeModulesBinRolldownPath(root) {
  return path.join(root, 'node_modules', '.bin', 'rolldown')
}
export function sharedTemplateBaseClaudeHooksVowenPath(root) {
  return path.join(root, 'template', 'base', 'universal', '.claude', 'hooks', 'vowen')
}
`,
  ],
  [
    `node:child_process${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.test.build.hookBundleMocks')]
export function spawnSync(command, args, options) {
  state.spawnCalls.push({ command, args, options })
  return state.spawnHandler(command, args, options)
}
`,
  ],
  [
    `${HOOK_DISPATCH_URL}${MOCK_QUERY}`,
    `
import path from 'node:path'
const state = globalThis[Symbol.for('vowen.test.build.hookBundleMocks')]
const root = state.repoRoot
export const VOWEN_HOOKS_DIR = path.join(root, '.claude', 'hooks', 'vowen')
export const DISPATCH_TABLE_PATH = path.join(VOWEN_HOOKS_DIR, '_shared', 'dispatch-table.generated.mts')
export const DISPATCH_MANIFEST_PATH = path.join(VOWEN_HOOKS_DIR, '_shared', 'dispatch-manifest.generated.json')
export function generateDispatchTableSource(dir) {
  return dir.includes('catalog') ? state.templateTableSource : state.tableSource
}
export function generateDispatchManifestSource(dir) {
  return dir.includes('catalog') ? state.templateManifestSource : state.manifestSource
}
`,
  ],
  [
    `${HOOK_VALIDATORS_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.test.build.hookBundleMocks')]
export function writeHookValidators() {
  state.writeValidatorsCalls += 1
}
`,
  ],
  [
    `${PRICING_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.test.build.hookBundleMocks')]
export function bakePricingModule() {
  state.bakePricingCalls += 1
}
`,
  ],
  [
    `${PATHS_URL}${MOCK_QUERY}`,
    `
import path from 'node:path'
const state = globalThis[Symbol.for('vowen.test.build.hookBundleMocks')]
export const REPO_ROOT = state.repoRoot
export const HOOK_BUNDLE_PATH = path.join(REPO_ROOT, '.claude', 'hooks', 'vowen', '_dist', 'vowen-pack.generated.cjs')
export function resolveHookBundleOut() {
  const override = process.env['VOWEN_HOOK_BUNDLE_OUT']
  return override ? path.resolve(override) : HOOK_BUNDLE_PATH
}
`,
  ],
  [
    `${SOURCE_PRESENT_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.test.build.hookBundleMocks')]
export function hasVowenHookSource() {
  return state.hasSource
}
`,
  ],
  [
    `${IS_MAIN_URL}${MOCK_QUERY}`,
    `
export function isMainModule() {
  return true
}
`,
  ],
  [
    `${RUN_MAIN_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.test.build.hookBundleMocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === HOOK_BUNDLE_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
})

const {
  ROLLDOWN_BIN,
  ROLLDOWN_CONFIG,
  buildShippedPack,
  classifyBundleBuild,
  isDispatchTableStale,
  main,
} = await import('../../../../.vowen/scripts/build/hook-bundle.mts')

test.after(() => {
  rmSync(initialRepoRoot, { recursive: true, force: true })
})

function resetRepoDir(t: test.TestContext): {
  dispatchDir: string
  liveOut: string
  manifestPath: string
  tablePath: string
} {
  rmSync(initialRepoRoot, { recursive: true, force: true })
  mkdirSync(initialRepoRoot, { recursive: true })
  mockState.hasSource = true
  mockState.logs.length = 0
  mockState.retireCalls.length = 0
  mockState.writeCalls.length = 0
  mockState.writeValidatorsCalls = 0
  mockState.bakePricingCalls = 0
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => ({ status: 0 })
  mockState.tableSource = 'export const TABLE = {}\n'
  mockState.manifestSource = '{"hooks":[]}'
  mockState.templateTableSource = 'export const TEMPLATE_TABLE = {}\n'
  mockState.templateManifestSource = '{"hooks":["template"]}'
  process.exitCode = undefined

  const prevArgv = [...process.argv]
  const prevOut = process.env['VOWEN_HOOK_BUNDLE_OUT']
  const prevShippedOut = process.env['VOWEN_SHIPPED_HOOK_BUNDLE_OUT']
  t.after(() => {
    process.argv = prevArgv
    process.exitCode = undefined
    if (prevOut === undefined) {
      delete process.env['VOWEN_HOOK_BUNDLE_OUT']
    } else {
      process.env['VOWEN_HOOK_BUNDLE_OUT'] = prevOut
    }
    if (prevShippedOut === undefined) {
      delete process.env['VOWEN_SHIPPED_HOOK_BUNDLE_OUT']
    } else {
      process.env['VOWEN_SHIPPED_HOOK_BUNDLE_OUT'] = prevShippedOut
    }
  })

  delete process.env['VOWEN_HOOK_BUNDLE_OUT']
  delete process.env['VOWEN_SHIPPED_HOOK_BUNDLE_OUT']
  process.argv = ['node', HOOK_BUNDLE_PATH]

  const dispatchDir = path.join(
    initialRepoRoot,
    '.claude',
    'hooks',
    'vowen',
    '_shared',
  )
  return {
    dispatchDir,
    liveOut: path.join(
      initialRepoRoot,
      '.claude',
      'hooks',
      'vowen',
      '_dist',
      'vowen-pack.generated.cjs',
    ),
    manifestPath: path.join(dispatchDir, 'dispatch-manifest.generated.json'),
    tablePath: path.join(dispatchDir, 'dispatch-table.generated.mts'),
  }
}

test('pure helpers classify bundle outcomes and detect stale dispatch tables', () => {
  assert.equal(isDispatchTableStale('a', 'a'), false)
  assert.equal(isDispatchTableStale('a', 'b'), true)

  assert.deepEqual(classifyBundleBuild({ exitStatus: 1, outputExists: true }), {
    failureReason: 'spawn-failed',
    ok: false,
  })
  assert.deepEqual(
    classifyBundleBuild({ exitStatus: null, outputExists: false }),
    { failureReason: 'spawn-failed', ok: false },
  )
  assert.deepEqual(
    classifyBundleBuild({ exitStatus: 0, outputExists: false }),
    { failureReason: 'missing-output', ok: false },
  )
  assert.deepEqual(classifyBundleBuild({ exitStatus: 0, outputExists: true }), {
    ok: true,
  })
})

test('module entrypoint registers main wrapper and SCRIPT_META', t => {
  resetRepoDir(t)
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.heavyJob, 'build')
  assert.equal(entry.meta.json, 'result')
  assert.equal(
    ROLLDOWN_CONFIG,
    path.join(initialRepoRoot, '.config', 'rolldown', 'hook-bundle.config.mts'),
  )

  mockState.hasSource = false
  entry.fn()
  assert.equal(mockState.logs.length, 1)
  assert.match(mockState.logs[0]!.message, /no vowen hook source/)
})

test('main handles bundle-only repos and --check mode for missing, stale, and current files', t => {
  const { dispatchDir, manifestPath, tablePath } = resetRepoDir(t)

  mockState.hasSource = false
  main()
  assert.equal(process.exitCode, undefined)
  assert.match(mockState.logs[0]!.message, /bundle-only/)

  mockState.hasSource = true
  process.argv = ['node', HOOK_BUNDLE_PATH, '--check']

  // Missing table on disk -> stale exit 2.
  mockState.logs.length = 0
  main()
  assert.equal(process.exitCode, 2)
  assert.match(
    mockState.logs[0]!.message,
    /dispatch-table\.generated\.mts is stale/,
  )

  // Current table, missing manifest -> stale exit 2.
  process.exitCode = undefined
  mockState.logs.length = 0
  mkdirSync(dispatchDir, { recursive: true })
  writeFileSync(tablePath, mockState.tableSource)
  main()
  assert.equal(process.exitCode, 2)
  assert.match(
    mockState.logs[0]!.message,
    /dispatch-manifest\.generated\.json is stale/,
  )

  // Stale manifest on disk -> stale exit 2.
  process.exitCode = undefined
  mockState.logs.length = 0
  writeFileSync(manifestPath, '{"stale":true}')
  main()
  assert.equal(process.exitCode, 2)
  assert.match(
    mockState.logs[0]!.message,
    /dispatch-manifest\.generated\.json is stale/,
  )

  // Both current -> exit 0.
  process.exitCode = undefined
  mockState.logs.length = 0
  writeFileSync(manifestPath, mockState.manifestSource)
  main()
  assert.equal(process.exitCode, undefined)
  assert.match(
    mockState.logs[0]!.message,
    /dispatch-table\.generated\.mts \+ dispatch-manifest\.generated\.json are current\./,
  )
})

test('main handles missing rolldown, failed/missing bundle output, and full build with shipped pack', t => {
  const { liveOut } = resetRepoDir(t)

  // Missing rolldown binary -> exit 2 after writing generated outputs.
  main()
  assert.equal(process.exitCode, 2)
  assert.equal(mockState.writeValidatorsCalls, 1)
  assert.equal(mockState.bakePricingCalls, 1)
  assert.equal(mockState.writeCalls.length, 2)
  assert.match(mockState.logs.at(-1)!.message, /rolldown binary not found/)

  // Create rolldown binary and catalog template dir.
  mkdirSync(path.dirname(ROLLDOWN_BIN), { recursive: true })
  writeFileSync(ROLLDOWN_BIN, '')
  const catalogDispatchDir = path.join(
    initialRepoRoot,
    'packages',
    'ai',
    'catalog',
    'hooks',
    'vowen',
    '_shared',
  )
  mkdirSync(catalogDispatchDir, { recursive: true })

  // Spawn fails with status null -> exitCode 1.
  resetRepoDir(t)
  mkdirSync(path.dirname(ROLLDOWN_BIN), { recursive: true })
  writeFileSync(ROLLDOWN_BIN, '')
  mkdirSync(catalogDispatchDir, { recursive: true })
  mockState.spawnHandler = () => ({ status: null })
  main()
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.writeCalls.length, 4)
  assert.match(
    mockState.logs.at(-1)!.message,
    /rolldown build failed \(exit null\)/,
  )

  // Spawn fails with status 3 -> exitCode 3.
  process.exitCode = undefined
  mockState.logs.length = 0
  mockState.spawnHandler = () => ({ status: 3 })
  main()
  assert.equal(process.exitCode, 3)

  // Spawn exits 0 but output file missing -> missing-output exitCode 1.
  process.exitCode = undefined
  mockState.logs.length = 0
  mockState.spawnHandler = () => ({ status: 0 })
  main()
  assert.equal(process.exitCode, 1)
  assert.match(mockState.logs.at(-1)!.message, /is missing\./)

  // Full success including shipped pack build.
  process.exitCode = undefined
  mockState.logs.length = 0
  mockState.retireCalls.length = 0
  mockState.spawnCalls.length = 0
  const templateHooksRoot = path.join(
    initialRepoRoot,
    'template',
    'base',
    'universal',
    '.claude',
    'hooks',
    'vowen',
  )
  mkdirSync(templateHooksRoot, { recursive: true })
  const shippedDefaultOut = path.join(
    templateHooksRoot,
    '_dist',
    'vowen-pack.generated.cjs',
  )
  mockState.spawnHandler = (_cmd, _args, options) => {
    const env = options['env'] as Record<string, string> | undefined
    const target = env?.['VOWEN_HOOK_BUNDLE_OUT'] ?? liveOut
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, 'module.exports = {}')
    return { status: 0 }
  }
  main()
  assert.equal(process.exitCode, undefined)
  assert.ok(mockState.retireCalls.includes(liveOut))
  assert.ok(mockState.retireCalls.includes(shippedDefaultOut))
  assert.ok(
    mockState.logs.some(entry => entry.message.includes('(shipped pack)')),
  )
  assert.equal(
    readFileSync(
      path.join(catalogDispatchDir, 'dispatch-table.generated.mts'),
      'utf8',
    ),
    mockState.templateTableSource,
  )
})

test('buildShippedPack handles missing template dir, custom output env, and failure exit codes', t => {
  resetRepoDir(t)

  // No template dir -> no-op.
  buildShippedPack()
  assert.equal(mockState.spawnCalls.length, 0)

  const templateHooksRoot = path.join(
    initialRepoRoot,
    'template',
    'base',
    'universal',
    '.claude',
    'hooks',
    'vowen',
  )
  mkdirSync(templateHooksRoot, { recursive: true })
  process.env['VOWEN_SHIPPED_HOOK_BUNDLE_OUT'] = 'custom/shipped.cjs'
  const expectedOut = path.resolve(initialRepoRoot, 'custom/shipped.cjs')

  // Failure with status null -> exitCode 1.
  mockState.spawnHandler = () => ({ status: null })
  buildShippedPack()
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs.at(-1)!.message,
    /could not build the shipped pack/,
  )
  const lastEnv = mockState.spawnCalls.at(-1)!.options['env'] as Record<
    string,
    string
  >
  assert.equal(lastEnv['VOWEN_HOOKS_ROOT'], templateHooksRoot)
  assert.equal(lastEnv['VOWEN_HOOK_BUNDLE_OUT'], expectedOut)

  // Failure with status 4 -> exitCode 4.
  process.exitCode = undefined
  mockState.spawnHandler = () => ({ status: 4 })
  buildShippedPack()
  assert.equal(process.exitCode, 4)
})

test('CLI entrypoint responds to --describe --json in isolated subprocess', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-hook-bundle-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(HOOK_BUNDLE_URL)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target && specifier === '../paths.mts') {
      return { shortCircuit: true, url: 'mock:hook-bundle-cli-paths' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:hook-bundle-cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: [
          'export const REPO_ROOT = ' + JSON.stringify(${JSON.stringify(dir)}),
          'export const HOOK_BUNDLE_PATH = ' + JSON.stringify(${JSON.stringify(path.join(dir, 'out.cjs'))}),
          'export function resolveHookBundleOut() { return HOOK_BUNDLE_PATH }',
        ].join('\\n'),
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const res = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, HOOK_BUNDLE_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(res.status, 0, res.stderr)
  const parsed = JSON.parse(res.stdout) as { name: string }
  assert.equal(parsed.name, 'hook-bundle.mts')
})
