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

import type * as PackageManagerPinsModule from '../../../../.vowen/scripts/sync/package-manager-pins.mts'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface LogCall {
  level:
    | 'error'
    | 'fail'
    | 'group'
    | 'groupEnd'
    | 'info'
    | 'log'
    | 'substep'
    | 'success'
    | 'warn'
  message?: string | undefined
}

const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-package-manager-pins-test-'),
)

const MOCK_KEY = Symbol.for('vowen.sync.package-manager-pins.test.mocks')
const mockState = {
  isWin32: false,
  logs: [] as LogCall[],
  oxfmtArgs: ['--check', 'package.json'] as string[],
  repoRoot: tempRoot,
  spawnCalls: [] as SpawnCall[],
  spawnHandler: (
    _command: string,
    _args: readonly string[],
    _options: Record<string, unknown>,
  ) => ({
    status: 0 as number | null,
  }),
  writeCalls: [] as Array<{ data: string; filePath: string }>,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const SCRIPT_PATH = path.join(SCRIPTS_DIR, 'sync/package-manager-pins.mts')
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const QUERY = '?package-manager-pins-test=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_PATHS_URL = `mock:sync-pmp-paths${QUERY}`
const MOCK_CHILD_URL = `mock:sync-pmp-child${QUERY}`
const MOCK_PLATFORM_URL = `mock:sync-pmp-platform${QUERY}`
const MOCK_OUTPUT_URL = `mock:sync-pmp-output${QUERY}`
const MOCK_MIRROR_LOCK_URL = `mock:sync-pmp-mirror-lock${QUERY}`
const MOCK_FORMAT_SCOPE_URL = `mock:sync-pmp-format-scope${QUERY}`

const WRAPPER_SOURCES = new Map<string, string>([
  [
    MOCK_PATHS_URL,
    `
import path from 'node:path'
const state = globalThis[Symbol.for('vowen.sync.package-manager-pins.test.mocks')]
export * from '${scriptUrl('paths.mts')}'
export const REPO_ROOT = state.repoRoot
export function nodeModulesBinPath(name) {
  return path.join(state.repoRoot, 'node_modules', '.bin', state.isWin32 ? name + '.cmd' : name)
}
`,
  ],
  [
    MOCK_CHILD_URL,
    `
const state = globalThis[Symbol.for('vowen.sync.package-manager-pins.test.mocks')]
export * from '${scriptUrl('process/child-process.mts')}'
export function spawnSync(command, args = [], options = {}) {
  state.spawnCalls.push({ command, args, options })
  return state.spawnHandler(command, args, options)
}
`,
  ],
  [
    MOCK_PLATFORM_URL,
    `
const state = globalThis[Symbol.for('vowen.sync.package-manager-pins.test.mocks')]
export * from '${scriptUrl('constants/platform.mts')}'
export function isWin32() {
  return state.isWin32
}
`,
  ],
  [
    MOCK_OUTPUT_URL,
    `
const state = globalThis[Symbol.for('vowen.sync.package-manager-pins.test.mocks')]
export * from '${scriptUrl('process/script-output.mts')}'
export function getScriptLogger() {
  return {
    error: message => state.logs.push({ level: 'error', message: String(message) }),
    fail: message => state.logs.push({ level: 'fail', message: String(message) }),
    group: () => state.logs.push({ level: 'group' }),
    groupEnd: () => state.logs.push({ level: 'groupEnd' }),
    info: message => state.logs.push({ level: 'info', message: String(message) }),
    log: message => state.logs.push({ level: 'log', message: String(message) }),
    substep: message => state.logs.push({ level: 'substep', message: String(message) }),
    success: message => state.logs.push({ level: 'success', message: String(message) }),
    warn: message => state.logs.push({ level: 'warn', message: String(message) }),
  }
}
`,
  ],
  [
    MOCK_MIRROR_LOCK_URL,
    `
import { writeFileSync } from 'node:fs'
const state = globalThis[Symbol.for('vowen.sync.package-manager-pins.test.mocks')]
export * from '${scriptUrl('fs/mirror-lock.mts')}'
export function writeThroughMirrorLock(filePath, data) {
  state.writeCalls.push({ filePath, data: String(data) })
  writeFileSync(filePath, data, 'utf8')
}
`,
  ],
  [
    MOCK_FORMAT_SCOPE_URL,
    `
const state = globalThis[Symbol.for('vowen.sync.package-manager-pins.test.mocks')]
export * from '${scriptUrl('lint/format-scope.mts')}'
export function buildOxfmtArgs(options) {
  return [...state.oxfmtArgs, ...(options?.files ?? [])]
}
`,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: MOCK_PATHS_URL }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: MOCK_CHILD_URL }
      }
      if (specifier === '../constants/platform.mts') {
        return { shortCircuit: true, url: MOCK_PLATFORM_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: MOCK_OUTPUT_URL }
      }
      if (specifier === '../fs/mirror-lock.mts') {
        return { shortCircuit: true, url: MOCK_MIRROR_LOCK_URL }
      }
      if (specifier === '../lint/format-scope.mts') {
        return { shortCircuit: true, url: MOCK_FORMAT_SCOPE_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  applyPins,
  classifyPinDrift,
  compareSemver,
  derivePins,
  extractPinVersion,
  formatDrift,
  isBehindSource,
  main,
  majorBoundedRange,
  readJson,
  readPnpmFloor,
  readToolVersions,
} = (await import(SCRIPT_URL)) as typeof PackageManagerPinsModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

function resetMocks(repoRoot = tempRoot): void {
  mockState.isWin32 = false
  mockState.logs = []
  mockState.oxfmtArgs = ['--write']
  mockState.repoRoot = repoRoot
  mockState.spawnCalls = []
  mockState.spawnHandler = () => ({ status: 0 })
  mockState.writeCalls = []
}

function writeFixtures(
  root: string,
  tools: Record<string, unknown>,
  pkg: Record<string, unknown>,
  useTemplate = false,
): { extPath: string; pkgPath: string } {
  const extRel = useTemplate
    ? path.join('template', 'base', 'universal', '.vowen', 'scripts', 'setup')
    : path.join('.vowen', 'scripts', 'setup')
  const extDir = path.join(root, extRel)
  mkdirSync(extDir, { recursive: true })
  const extPath = path.join(extDir, 'external-tools.json')
  writeFileSync(extPath, `${JSON.stringify(tools, null, 2)}\n`, 'utf8')
  const pkgPath = path.join(root, 'package.json')
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')
  return { extPath, pkgPath }
}

function nullProto<T extends Record<string, unknown>>(obj: T): T {
  return Object.assign(Object.create(null) as T, obj)
}

test('majorBoundedRange and derivePins handle legacy floor and v12 compatible managers', () => {
  assert.equal(majorBoundedRange('11.0.5'), '>=11.0.0 <12.0.0')

  const legacy = derivePins('11.3.0', '10.9.2')
  assert.deepEqual(
    legacy,
    nullProto({
      devEnginesPnpm: nullProto({
        name: 'pnpm',
        version: '>=11.0.0 <12.0.0',
        onFail: 'error',
      }),
      enginesPnpm: '>=11.3.0',
      enginesNpm: '>=10.9.2',
    }),
  )
  assert.equal('devEnginesNpm' in legacy, false)

  const legacyWithFloor = derivePins('12.19.0', '11.5.0', {
    pnpmFloor: '11.1.0',
  })
  assert.deepEqual(
    legacyWithFloor,
    nullProto({
      devEnginesPnpm: nullProto({
        name: 'pnpm',
        version: '>=11.0.0 <12.0.0',
        onFail: 'error',
      }),
      enginesPnpm: '>=11.1.0',
      enginesNpm: '>=11.5.0',
    }),
  )

  const v12 = derivePins('12.19.0', '12.2.0')
  assert.deepEqual(
    v12,
    nullProto({
      devEnginesPnpm: nullProto({
        name: 'pnpm',
        version: '>=12.19.0',
        onFail: 'error',
      }),
      devEnginesNpm: {
        name: 'npm',
        version: '>=12.2.0',
        onFail: 'error',
      },
      enginesPnpm: '>=12.19.0',
      enginesNpm: '>=12.2.0',
    }),
  )
})

test('applyPins mutates package.json cleanly and reports exact drift', () => {
  const legacyPins = derivePins('11.3.0', '10.9.2')
  const pkg: Record<string, unknown> = {
    name: 'test-pkg',
    packageManager: 'pnpm@11.0.0',
  }
  const firstDrift = applyPins(pkg, legacyPins)
  assert.deepEqual(
    firstDrift.map(item => item.field),
    [
      'packageManager',
      'devEngines.packageManager',
      'engines.pnpm',
      'engines.npm',
    ],
  )
  assert.equal('packageManager' in pkg, false)
  assert.deepEqual(applyPins(pkg, legacyPins), [])

  // Mismatched onFail or version triggers devEngines.packageManager drift,
  // while matching engines skip those entries.
  const v12Pins = derivePins('12.19.0', '12.2.0')
  const arrayPkg: Record<string, unknown> = {
    devEngines: {
      packageManager: [
        { name: 'npm', version: '>=12.2.0', onFail: 'warn' },
        { name: 'pnpm', version: '>=12.19.0', onFail: 'error' },
      ],
    },
    engines: {
      pnpm: '>=12.19.0',
      npm: '>=12.2.0',
    },
  }
  const v12Drift = applyPins(arrayPkg, v12Pins)
  assert.deepEqual(
    v12Drift.map(item => item.field),
    ['devEngines.packageManager'],
  )
  assert.deepEqual(applyPins(arrayPkg, v12Pins), [])

  // Mismatched entry name in second slot
  const wrongNamePkg: Record<string, unknown> = {
    devEngines: {
      packageManager: [
        { name: 'npm', version: '>=12.2.0', onFail: 'error' },
        { name: 'yarn', version: '>=12.19.0', onFail: 'error' },
      ],
    },
    engines: {
      pnpm: '>=12.19.0',
      npm: '>=12.2.0',
    },
  }
  assert.equal(applyPins(wrongNamePkg, v12Pins).length, 1)

  // Mismatched version in devEngines
  const wrongVersionPkg: Record<string, unknown> = {
    devEngines: {
      packageManager: {
        name: 'pnpm',
        version: '>=10.0.0 <11.0.0',
        onFail: 'error',
      },
    },
    engines: {
      pnpm: '>=11.3.0',
      npm: '>=10.9.2',
    },
  }
  assert.equal(applyPins(wrongVersionPkg, legacyPins).length, 1)
})

test('formatDrift, extractPinVersion, compareSemver, isBehindSource, and classifyPinDrift', () => {
  assert.equal(
    formatDrift({
      field: 'engines.pnpm',
      actual: '>=11.7.0',
      expected: '>=11.8.0',
    }),
    'engines.pnpm: >=11.7.0 → >=11.8.0',
  )

  assert.equal(extractPinVersion('pnpm@11.8.0'), '11.8.0')
  assert.equal(extractPinVersion('>=11.8.0-rc.1'), '11.8.0-rc.1')
  assert.equal(extractPinVersion('undefined'), undefined)

  assert.equal(compareSemver('11.0.0', '11.0.0'), 0)
  assert.equal(compareSemver('11.0.0', '11.1.0'), -1)
  assert.equal(compareSemver('12.0.0', '11.9.9'), 1)
  assert.equal(compareSemver('11.0', '11.0.0'), 0)
  assert.equal(compareSemver('bad.x', '0.0.1'), -1)

  assert.equal(
    isBehindSource({
      field: 'devEngines.packageManager',
      actual: 'a',
      expected: 'b',
    }),
    true,
  )
  assert.equal(
    isBehindSource({
      field: 'packageManager',
      actual: 'pnpm@11.0.0',
      expected: '(removed)',
    }),
    true,
  )
  assert.equal(
    isBehindSource({
      field: 'engines.pnpm',
      actual: 'undefined',
      expected: '>=11.8.0',
    }),
    false,
  )
  assert.equal(
    isBehindSource({
      field: 'engines.pnpm',
      actual: '>=11.7.0',
      expected: '>=11.8.0',
    }),
    true,
  )
  assert.equal(
    isBehindSource({
      field: 'engines.pnpm',
      actual: '>=11.9.0',
      expected: '>=11.8.0',
    }),
    false,
  )

  assert.equal(classifyPinDrift([]), 'synced')
  assert.equal(
    classifyPinDrift([
      { field: 'packageManager', actual: 'pnpm@11.0.0', expected: 'removed' },
      { field: 'engines.npm', actual: '>=10.8.0', expected: '>=10.9.0' },
    ]),
    'behind',
  )
  assert.equal(
    classifyPinDrift([
      { field: 'engines.pnpm', actual: '>=12.0.0', expected: '>=11.8.0' },
    ]),
    'drifted',
  )
})

test('readToolVersions, readJson, and readPnpmFloor validate inputs', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pmp-json-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const jsonPath = path.join(dir, 'sample.json')
  writeFileSync(jsonPath, '{"hello":"world"}\n', 'utf8')
  assert.deepEqual(readJson(jsonPath), { hello: 'world' })

  assert.deepEqual(
    readToolVersions({
      tools: { pnpm: { version: '11.0.0' }, npm: { version: '10.9.0' } },
    }),
    { pnpmVersion: '11.0.0', npmVersion: '10.9.0' },
  )
  assert.throws(
    () => readToolVersions({}),
    /missing tools\.pnpm\.version and\/or tools\.npm\.version/,
  )
  assert.throws(
    () => readToolVersions({ tools: { pnpm: { version: '11.0.0' } } }),
    /missing tools\.pnpm\.version and\/or tools\.npm\.version/,
  )

  assert.equal(readPnpmFloor({}), undefined)
  assert.equal(readPnpmFloor({ engines: 'invalid' }), undefined)
  assert.equal(readPnpmFloor({ engines: { pnpm: 123 } }), undefined)
  assert.equal(
    readPnpmFloor({ engines: { pnpm: '>=11.0.0 <12.0.0' } }),
    undefined,
  )
  assert.equal(readPnpmFloor({ engines: { pnpm: '>=11.4.0' } }), '11.4.0')
})

test('main handles synced, --quiet, --check behind, --check drifted, and write modes', t => {
  const dir = tempRoot
  const origExitCode = process.exitCode
  t.after(() => {
    process.exitCode = origExitCode
    rmSync(path.join(dir, '.vowen'), { force: true, recursive: true })
    rmSync(path.join(dir, 'template'), { force: true, recursive: true })
    rmSync(path.join(dir, 'package.json'), { force: true })
  })

  // 1. In-sync (default and --quiet)
  const syncedPins = derivePins('11.8.0', '10.9.0')
  writeFixtures(
    dir,
    { tools: { pnpm: { version: '11.8.0' }, npm: { version: '10.9.0' } } },
    {
      devEngines: { packageManager: syncedPins.devEnginesPnpm },
      engines: {
        pnpm: syncedPins.enginesPnpm,
        npm: syncedPins.enginesNpm,
      },
    },
  )
  resetMocks(dir)
  assert.equal(main([]), 0)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'success')
  assert.match(mockState.logs[0]!.message!, /pnpm@11\.8\.0, npm@10\.9\.0/)

  resetMocks(dir)
  assert.equal(main(['--quiet']), 0)
  assert.equal(mockState.logs.length, 0)

  // 2. --check with behind pins -> warns and exits 0
  writeFixtures(
    dir,
    { tools: { pnpm: { version: '11.8.0' }, npm: { version: '10.9.0' } } },
    {
      devEngines: { packageManager: syncedPins.devEnginesPnpm },
      engines: {
        pnpm: '>=11.7.0',
        npm: '>=10.8.0',
      },
    },
  )
  resetMocks(dir)
  assert.equal(main(['--check']), 0)
  assert.deepEqual(
    mockState.logs.map(entry => entry.level),
    ['warn', 'group', 'warn', 'groupEnd', 'log'],
  )

  // 3. --check with ahead/drifted pin -> fails and sets exitCode 1
  writeFixtures(
    dir,
    { tools: { pnpm: { version: '11.8.0' }, npm: { version: '10.9.0' } } },
    {
      devEngines: { packageManager: syncedPins.devEnginesPnpm },
      engines: {
        pnpm: '>=11.8.0',
        npm: '>=11.0.0',
      },
    },
  )
  resetMocks(dir)
  process.exitCode = 0
  assert.equal(main(['--check']), 1)
  assert.equal(process.exitCode, 1)
  process.exitCode = origExitCode
  assert.deepEqual(
    mockState.logs.map(entry => entry.level),
    ['fail', 'group', 'fail', 'groupEnd', 'error'],
  )

  // 4. Write mode with oxfmt status 0 (on win32) and non-zero status
  const { pkgPath } = writeFixtures(
    dir,
    { tools: { pnpm: { version: '12.19.0' }, npm: { version: '12.2.0' } } },
    {
      name: 'demo',
      packageManager: 'pnpm@11.0.0',
      engines: { pnpm: '>=11.0.0', npm: '>=10.0.0' },
    },
  )
  resetMocks(dir)
  mockState.isWin32 = true
  assert.equal(main([]), 0)
  assert.equal(mockState.writeCalls.length, 1)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(
    mockState.spawnCalls[0]?.command,
    path.join(dir, 'node_modules', '.bin', 'oxfmt.cmd'),
  )
  assert.equal(mockState.spawnCalls[0]?.options['shell'], true)
  const written = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
    engines: { npm: string; pnpm: string }
  }
  assert.equal(written.engines.pnpm, '>=12.19.0')
  assert.equal(written.engines.npm, '>=12.2.0')
  assert.equal(
    mockState.logs.some(entry => entry.level === 'success'),
    true,
  )
  assert.equal(
    mockState.logs.some(entry => entry.level === 'substep'),
    true,
  )

  // Non-zero oxfmt exit logs warning
  writeFixtures(
    dir,
    { tools: { pnpm: { version: '12.19.0' }, npm: { version: '12.2.0' } } },
    {
      name: 'demo',
      engines: { pnpm: '>=11.0.0', npm: '>=10.0.0' },
    },
  )
  resetMocks(dir)
  mockState.spawnHandler = () => ({ status: 2 })
  assert.equal(main([]), 0)
  assert.equal(
    mockState.logs.some(
      entry =>
        entry.level === 'warn' &&
        /oxfmt reformat of package\.json exited 2/.test(entry.message ?? ''),
    ),
    true,
  )
})

test('CLI entrypoint responds to --help, --describe --json, and isolated --import execution', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pmp-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const helpRun = nodeSpawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/sync\/package-manager-pins\.mts/,
  )

  const describeRun = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(manifest.name, 'package-manager-pins.mts')

  const pins = derivePins('11.8.0', '10.9.0')
  writeFixtures(
    dir,
    { tools: { pnpm: { version: '11.8.0' }, npm: { version: '10.9.0' } } },
    {
      devEngines: { packageManager: pins.devEnginesPnpm },
      engines: { pnpm: pins.enginesPnpm, npm: pins.enginesNpm },
    },
    true,
  )

  const pathsMockPath = path.join(dir, 'paths-mock.mjs')
  const outputMockPath = path.join(dir, 'output-mock.mjs')
  const extToolsMockPath = path.join(dir, 'ext-tools-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    pathsMockPath,
    `export * from ${JSON.stringify(scriptUrl('paths.mts'))}
export const REPO_ROOT = ${JSON.stringify(dir)}
`,
  )
  writeFileSync(
    outputMockPath,
    `export * from ${JSON.stringify(scriptUrl('process/script-output.mts'))}
export function getScriptLogger() {
  return {
    error: m => process.stderr.write(m + '\\n'),
    fail: m => process.stderr.write(m + '\\n'),
    group: () => {},
    groupEnd: () => {},
    info: m => process.stdout.write(m + '\\n'),
    log: m => process.stdout.write(m + '\\n'),
    substep: m => process.stdout.write(m + '\\n'),
    success: m => process.stdout.write(m + '\\n'),
    warn: m => process.stderr.write(m + '\\n'),
  }
}
`,
  )
  writeFileSync(
    extToolsMockPath,
    `import path from 'node:path'
export * from ${JSON.stringify(scriptUrl('external-tools/_shared.mts'))}
export function resolveSetupToolsManifest(repoRoot) {
  return path.join(repoRoot, 'template', 'base', 'universal', '.vowen', 'scripts', 'setup', 'external-tools.json')
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(SCRIPT_URL)}
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === target) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMockPath).href)} }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(outputMockPath).href)} }
      }
      if (specifier === '../external-tools/_shared.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(extToolsMockPath).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const cliRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--check'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  assert.match(cliRun.stdout, /package\.json pins match external-tools\.json/)
})
