import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  chmodSync,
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

import type * as OxlintSchemaPinModule from '../../../../.vowen/scripts/sync/oxlint-schema-pin.mts'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface LogCall {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

const VALID_SHA = '0123456789abcdef0123456789abcdef01234567'
const OTHER_SHA = 'fedcba9876543210fedcba9876543210fedcba98'

const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-oxlint-schema-pin-test-'),
)

const MOCK_KEY = Symbol.for('vowen.sync.oxlint-schema-pin.test.mocks')
const mockState = {
  logs: [] as LogCall[],
  repoRoot: tempRoot,
  spawnCalls: [] as SpawnCall[],
  spawnHandler: (
    _command: string,
    _args: readonly string[],
    _options: Record<string, unknown>,
  ) => ({
    status: 0 as number | null,
    stdout: `${VALID_SHA}\trefs/tags/oxlint_v1.0.0\n` as string | undefined,
  }),
  writeCalls: [] as Array<{ data: string; filePath: string }>,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const SCRIPT_PATH = path.join(SCRIPTS_DIR, 'sync/oxlint-schema-pin.mts')
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const QUERY = '?oxlint-schema-pin-test=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_PATHS_URL = `mock:sync-osp-paths${QUERY}`
const MOCK_CHILD_URL = `mock:sync-osp-child${QUERY}`
const MOCK_OUTPUT_URL = `mock:sync-osp-output${QUERY}`
const MOCK_MIRROR_LOCK_URL = `mock:sync-osp-mirror-lock${QUERY}`

const WRAPPER_SOURCES = new Map<string, string>([
  [
    MOCK_PATHS_URL,
    `
const state = globalThis[Symbol.for('vowen.sync.oxlint-schema-pin.test.mocks')]
export * from '${scriptUrl('paths.mts')}'
export const REPO_ROOT = state.repoRoot
`,
  ],
  [
    MOCK_CHILD_URL,
    `
const state = globalThis[Symbol.for('vowen.sync.oxlint-schema-pin.test.mocks')]
export * from '${scriptUrl('process/child-process.mts')}'
export function spawnSync(command, args = [], options = {}) {
  state.spawnCalls.push({ command, args, options })
  return state.spawnHandler(command, args, options)
}
`,
  ],
  [
    MOCK_OUTPUT_URL,
    `
const state = globalThis[Symbol.for('vowen.sync.oxlint-schema-pin.test.mocks')]
export * from '${scriptUrl('process/script-output.mts')}'
export function getScriptLogger() {
  return {
    error: message => state.logs.push({ level: 'error', message: String(message) }),
    fail: message => state.logs.push({ level: 'fail', message: String(message) }),
    info: message => state.logs.push({ level: 'info', message: String(message) }),
    log: message => state.logs.push({ level: 'log', message: String(message) }),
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
const state = globalThis[Symbol.for('vowen.sync.oxlint-schema-pin.test.mocks')]
export * from '${scriptUrl('fs/mirror-lock.mts')}'
export function writeThroughMirrorLock(filePath, data) {
  state.writeCalls.push({ filePath, data: String(data) })
  writeFileSync(filePath, data, 'utf8')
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
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: MOCK_OUTPUT_URL }
      }
      if (specifier === '../fs/mirror-lock.mts') {
        return { shortCircuit: true, url: MOCK_MIRROR_LOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  expectedSchemaUrl,
  installedOxlintVersion,
  main,
  planSchemaPin,
  resolveTagSha,
} = (await import(SCRIPT_URL)) as typeof OxlintSchemaPinModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

function resetMocks(repoRoot = tempRoot): void {
  mockState.logs = []
  mockState.repoRoot = repoRoot
  mockState.spawnCalls = []
  mockState.spawnHandler = () => ({
    status: 0,
    stdout: `${VALID_SHA}\trefs/tags/oxlint_v1.0.0\n`,
  })
  mockState.writeCalls = []
}

function resetTempRepo(): void {
  rmSync(path.join(tempRoot, 'node_modules'), { force: true, recursive: true })
  rmSync(path.join(tempRoot, '.config'), { force: true, recursive: true })
}

function writeInstalledOxlint(root: string, content: string): void {
  const pkgDir = path.join(root, 'node_modules', 'oxlint')
  mkdirSync(pkgDir, { recursive: true })
  writeFileSync(path.join(pkgDir, 'package.json'), content, 'utf8')
}

test('installedOxlintVersion reads version or returns undefined on missing/invalid package.json', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'osp-version-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  assert.equal(installedOxlintVersion(dir), undefined)

  writeInstalledOxlint(dir, '{ invalid json')
  assert.equal(installedOxlintVersion(dir), undefined)

  writeInstalledOxlint(
    dir,
    JSON.stringify({ name: 'oxlint', version: '1.2.3' }),
  )
  assert.equal(installedOxlintVersion(dir), '1.2.3')
})

test('resolveTagSha parses git ls-remote output and rejects failures or invalid SHAs', () => {
  resetMocks()
  assert.equal(resolveTagSha('1.0.0'), VALID_SHA)
  assert.deepEqual(mockState.spawnCalls[0], {
    command: 'git',
    args: [
      'ls-remote',
      'https://github.com/oxc-project/oxc.git',
      'refs/tags/oxlint_v1.0.0',
    ],
    options: { encoding: 'utf8' },
  })

  resetMocks()
  mockState.spawnHandler = () => ({ status: 1, stdout: `${VALID_SHA}\n` })
  assert.equal(resolveTagSha('1.0.0'), undefined)

  resetMocks()
  mockState.spawnHandler = () => ({ status: 0, stdout: undefined })
  assert.equal(resolveTagSha('1.0.0'), undefined)

  resetMocks()
  mockState.spawnHandler = () => ({
    status: 0,
    stdout: 'not-a-sha\trefs/tags/oxlint_v1.0.0\n',
  })
  assert.equal(resolveTagSha('1.0.0'), undefined)
})

test('expectedSchemaUrl and planSchemaPin classify unparseable, out-of-scope, match, and drift', () => {
  const expected = expectedSchemaUrl(VALID_SHA)
  assert.equal(
    expected,
    `https://raw.githubusercontent.com/oxc-project/oxc/${VALID_SHA}/npm/oxlint/configuration_schema.json`,
  )

  assert.deepEqual(planSchemaPin('{bad', expected), { kind: 'unparseable' })
  assert.deepEqual(planSchemaPin('{}', expected), { kind: 'out-of-scope' })
  assert.deepEqual(
    planSchemaPin(
      JSON.stringify({ $schema: 'https://example.com/schema.json' }),
      expected,
    ),
    { kind: 'out-of-scope' },
  )
  assert.deepEqual(
    planSchemaPin(JSON.stringify({ $schema: expected }), expected),
    { current: expected, kind: 'match' },
  )
  const drifted = expectedSchemaUrl(OTHER_SHA)
  assert.deepEqual(
    planSchemaPin(JSON.stringify({ $schema: drifted }), expected),
    { current: drifted, kind: 'drift', next: expected },
  )
})

test('main fails when oxlint is missing or tag SHA cannot be resolved', t => {
  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
    resetTempRepo()
  })
  process.argv = ['node', SCRIPT_PATH]

  resetTempRepo()
  resetMocks()
  assert.equal(main(), 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(mockState.logs[0]!.message, /oxlint is not installed/)

  writeInstalledOxlint(tempRoot, JSON.stringify({ version: '1.0.0' }))
  resetMocks()
  mockState.spawnHandler = () => ({ status: 1, stdout: '' })
  assert.equal(main(), 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(
    mockState.logs[0]!.message,
    /Cannot resolve the oxc tag for oxlint 1\.0\.0/,
  )
})

test('main handles no config files, --check modes, and write mode', t => {
  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
    resetTempRepo()
  })

  // No oxlintrc.json found
  resetTempRepo()
  writeInstalledOxlint(tempRoot, JSON.stringify({ version: '1.0.0' }))
  resetMocks()
  process.argv = ['node', SCRIPT_PATH]
  assert.equal(main(), 0)
  assert.deepEqual(mockState.logs, [
    {
      level: 'info',
      message: 'No oxlintrc.json found at any known location; nothing to pin.',
    },
  ])

  const expected = expectedSchemaUrl(VALID_SHA)
  const stale = expectedSchemaUrl('main')
  const configDir = path.join(tempRoot, '.config')
  const repoConfigDir = path.join(configDir, 'repo')
  mkdirSync(repoConfigDir, { recursive: true })

  // --check with unparseable JSON and drifted config
  writeFileSync(path.join(configDir, 'oxlintrc.json'), '{ invalid', 'utf8')
  writeFileSync(
    path.join(repoConfigDir, 'oxlintrc.json'),
    JSON.stringify({ $schema: stale }, null, 2),
    'utf8',
  )
  resetMocks()
  process.argv = ['node', SCRIPT_PATH, '--check']
  assert.equal(main(), 1)
  assert.equal(mockState.logs.filter(entry => entry.level === 'fail').length, 3)
  assert.match(mockState.logs[0]!.message, /not parseable JSON/)
  assert.match(
    mockState.logs[2]!.message,
    /\.config\/repo\/oxlintrc\.json \$schema drifts/,
  )

  // --check with matching and out-of-scope configs
  writeFileSync(
    path.join(configDir, 'oxlintrc.json'),
    JSON.stringify({ $schema: expected }, null, 2),
    'utf8',
  )
  writeFileSync(
    path.join(repoConfigDir, 'oxlintrc.json'),
    JSON.stringify({ rules: {} }, null, 2),
    'utf8',
  )
  resetMocks()
  process.argv = ['node', SCRIPT_PATH, '--check']
  assert.equal(main(), 0)
  assert.deepEqual(mockState.logs, [
    {
      level: 'success',
      message: 'All $schema pins match installed oxlint 1.0.0.',
    },
  ])

  // Write mode pins drifted files and skips already-matched second occurrence
  writeFileSync(
    path.join(configDir, 'oxlintrc.json'),
    `${JSON.stringify({ $schema: stale }, null, 2)}\n`,
    'utf8',
  )
  writeFileSync(
    path.join(repoConfigDir, 'oxlintrc.json'),
    `${JSON.stringify({ $schema: expectedSchemaUrl(OTHER_SHA) }, null, 2)}\n`,
    'utf8',
  )
  resetMocks()
  process.argv = ['node', SCRIPT_PATH]
  assert.equal(main(), 0)
  assert.equal(mockState.writeCalls.length, 2)
  assert.equal(
    JSON.parse(readFileSync(path.join(configDir, 'oxlintrc.json'), 'utf8'))
      .$schema,
    expected,
  )
  assert.equal(
    JSON.parse(readFileSync(path.join(repoConfigDir, 'oxlintrc.json'), 'utf8'))
      .$schema,
    expected,
  )
  assert.deepEqual(
    mockState.logs.map(entry => entry.message),
    [
      `.config/oxlintrc.json: $schema pinned to oxlint_v1.0.0 (${VALID_SHA.slice(0, 12)})`,
      `.config/repo/oxlintrc.json: $schema pinned to oxlint_v1.0.0 (${VALID_SHA.slice(0, 12)})`,
    ],
  )
})

test('CLI entrypoint responds to --help, --describe --json, and isolated --import execution', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'osp-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const helpRun = nodeSpawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/sync\/oxlint-schema-pin\.mts/,
  )

  const describeRun = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(manifest.name, 'oxlint-schema-pin.mts')

  writeInstalledOxlint(dir, JSON.stringify({ version: '1.0.0' }))
  mkdirSync(path.join(dir, '.config'), { recursive: true })
  const rcPath = path.join(dir, '.config', 'oxlintrc.json')
  writeFileSync(
    rcPath,
    JSON.stringify({ $schema: expectedSchemaUrl(VALID_SHA) }, null, 2),
    'utf8',
  )
  chmodSync(rcPath, 0o644)

  const pathsMockPath = path.join(dir, 'paths-mock.mjs')
  const childMockPath = path.join(dir, 'child-mock.mjs')
  const outputMockPath = path.join(dir, 'output-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    pathsMockPath,
    `export * from ${JSON.stringify(scriptUrl('paths.mts'))}
export const REPO_ROOT = ${JSON.stringify(dir)}
`,
  )
  writeFileSync(
    childMockPath,
    `export * from ${JSON.stringify(scriptUrl('process/child-process.mts'))}
export function spawnSync() {
  return { status: 0, stdout: ${JSON.stringify(`${VALID_SHA}\trefs/tags/oxlint_v1.0.0\n`)} }
}
`,
  )
  writeFileSync(
    outputMockPath,
    `export * from ${JSON.stringify(scriptUrl('process/script-output.mts'))}
export function getScriptLogger() {
  return {
    error: m => process.stderr.write(m + '\\n'),
    fail: m => process.stderr.write(m + '\\n'),
    info: m => process.stdout.write(m + '\\n'),
    log: m => process.stdout.write(m + '\\n'),
    success: m => process.stdout.write(m + '\\n'),
    warn: m => process.stderr.write(m + '\\n'),
  }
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
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childMockPath).href)} }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(outputMockPath).href)} }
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
  assert.match(
    cliRun.stdout,
    /All \$schema pins match installed oxlint 1\.0\.0\./,
  )
})
