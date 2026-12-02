import assert from 'node:assert/strict'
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

interface SpawnCall {
  readonly command: string
  readonly args: readonly string[]
  readonly options: Record<string, unknown>
}

interface LogCall {
  readonly level: 'fail' | 'info'
  readonly message: string
}

interface CargoMockState {
  assertSoakCalls: Array<{
    packageName: string
    soakDays: number
    version: string
  }>
  assertSoakHandler: (config: {
    packageName: string
    soakDays: number
    version: string
  }) => Promise<void>
  httpHandler: (url: string) => Promise<string>
  httpUrls: string[]
  logs: LogCall[]
  runMainCalls: Array<{
    fn: () => Promise<unknown> | unknown
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
  setRepoRoot: (value: string) => void
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{
    code?: number | undefined
    stderr?: string | undefined
    stdout?: string | undefined
  }>
  stdoutWrites: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.cargoUpdateMocks')
const mockState: CargoMockState = {
  assertSoakCalls: [],
  assertSoakHandler: async () => {},
  httpHandler: async () => '{}',
  httpUrls: [],
  logs: [],
  runMainCalls: [],
  scriptArgs: [],
  setRepoRoot: () => {},
  spawnCalls: [],
  spawnHandler: async () => ({ code: 0, stderr: '', stdout: '' }),
  stdoutWrites: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cargo-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoUpdateMocks')]
          const logger = {
            info(message) { state.logs.push({ level: 'info', message }) },
            fail(message) { state.logs.push({ level: 'fail', message }) },
          }
          export function getScriptArgs() {
            return [...state.scriptArgs]
          }
          export function getScriptLogger() {
            return logger
          }
          export function scriptStdio(stdio) {
            return stdio
          }
          export function writeScriptStdout(chunk) {
            state.stdoutWrites.push(String(chunk))
            return true
          }
        `,
      }
    }
    if (url === 'mock:cargo-http-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoUpdateMocks')]
          export async function httpText(url) {
            state.httpUrls.push(url)
            return await state.httpHandler(url)
          }
        `,
      }
    }
    if (url === 'mock:cargo-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoUpdateMocks')]
          export async function spawn(command, args, options = {}) {
            state.spawnCalls.push({ command, args: [...args], options })
            return await state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:cargo-soak') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoUpdateMocks')]
          export async function assertCargoVersionSoaked(config) {
            state.assertSoakCalls.push(config)
            return await state.assertSoakHandler(config)
          }
        `,
      }
    }
    if (url === 'mock:cargo-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoUpdateMocks')]
          export let REPO_ROOT = ''
          state.setRepoRoot = value => {
            REPO_ROOT = value
          }
        `,
      }
    }
    if (url === 'mock:cargo-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:cargo-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoUpdateMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/update/cargo.mts')) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:cargo-script-output' }
      }
      if (specifier === '../http-request.mts') {
        return { shortCircuit: true, url: 'mock:cargo-http-request' }
      }
      if (specifier === './process.mts') {
        return { shortCircuit: true, url: 'mock:cargo-process' }
      }
      if (specifier === './cargo/soak.mts') {
        return { shortCircuit: true, url: 'mock:cargo-soak' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:cargo-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:cargo-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:cargo-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  INCOMPATIBLE_PUBLISH_AGE_CONFIG_KEY,
  MIN_PUBLISH_AGE_CONFIG_KEY,
  RUST_UPDATER_TOOLCHAIN,
  assertPositiveSoakDays,
  buildCargoUpdateArgs,
  buildVowenCratePinArgs,
  cratesIoMaxVersion,
  findOwnCargoManifests,
  findVowenRegistryPackages,
  isSemverNewer,
  main,
  parseCargoUpdateOutput,
  parseCliArgs,
  pinVowenCratesPastSoak,
  renderMinPublishAgeConfig,
  runCargoUpdate,
  selectOwnCargoManifests,
} = await import('../../../../.vowen/scripts/update/cargo.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.assertSoakCalls.length = 0
  mockState.assertSoakHandler = async () => {}
  mockState.httpHandler = async () => '{}'
  mockState.httpUrls.length = 0
  mockState.logs.length = 0
  mockState.scriptArgs.length = 0
  mockState.setRepoRoot('')
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = async () => ({ code: 0, stderr: '', stdout: '' })
  mockState.stdoutWrites.length = 0
}

test('module entrypoint registers runMain with SCRIPT_META and exports constants', () => {
  assert.equal(RUST_UPDATER_TOOLCHAIN, '1.100.1')
  assert.equal(MIN_PUBLISH_AGE_CONFIG_KEY, 'registry.global-min-publish-age')
  assert.equal(
    INCOMPATIBLE_PUBLISH_AGE_CONFIG_KEY,
    'resolver.incompatible-publish-age',
  )
  assert.equal(typeof parseCliArgs, 'function')
  assert.equal(typeof selectOwnCargoManifests, 'function')
  assert.equal(mockState.runMainCalls.length, 1)
  const call = mockState.runMainCalls[0]!
  assert.equal(call.meta.json, 'result')
  assert.match(call.meta.describe, /cargo update/)
  assert.match(call.meta.help, /--soak-days/)
})

test('findVowenRegistryPackages extracts only registry-sourced vowen crates', () => {
  const lockToml = `
version = 3

[[package]]
name = "abitious"
version = "0.1.0"

[[package]]
name = "serde"
version = "1.0.200"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "decmpfs"
version = "0.2.1"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "abitious-stub"
version = "0.3.0"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
version = "1.0.0"
source = "registry+https://github.com/rust-lang/crates.io-index"
`
  assert.deepEqual(findVowenRegistryPackages(lockToml), [
    { name: 'decmpfs', version: '0.2.1' },
    { name: 'abitious-stub', version: '0.3.0' },
  ])
  assert.deepEqual(findVowenRegistryPackages(''), [])
})

test('isSemverNewer compares numeric, length, and pre-release segments', () => {
  assert.equal(isSemverNewer('1.2.0', '1.1.9'), true)
  assert.equal(isSemverNewer('1.1.9', '1.2.0'), false)
  assert.equal(isSemverNewer('1.2.3', '1.2.3'), false)
  assert.equal(isSemverNewer('1.2', '1.2.1'), false)
  assert.equal(isSemverNewer('1.2.1', '1.2'), true)
  assert.equal(isSemverNewer('1.2.0-beta', '1.2.0-alpha'), true)
  assert.equal(isSemverNewer('1.2.0-alpha', '1.2.0-1'), true)
})

test('buildVowenCratePinArgs and cratesIoMaxVersion handle valid and malformed inputs', () => {
  assert.deepEqual(
    buildVowenCratePinArgs({ name: 'decmpfs', version: '0.4.0' }, '1.100.1'),
    ['+1.100.1', 'update', '-p', 'decmpfs', '--precise', '0.4.0'],
  )

  assert.equal(cratesIoMaxVersion('not json'), undefined)
  assert.equal(cratesIoMaxVersion('null'), undefined)
  assert.equal(cratesIoMaxVersion('"str"'), undefined)
  assert.equal(cratesIoMaxVersion('{}'), undefined)
  assert.equal(cratesIoMaxVersion('{"crate":null}'), undefined)
  assert.equal(cratesIoMaxVersion('{"crate":{"max_version":""}}'), undefined)
  assert.equal(cratesIoMaxVersion('{"crate":{"max_version":123}}'), undefined)
  assert.equal(cratesIoMaxVersion('{"crate":{"max_version":"0.4.2"}}'), '0.4.2')
})

test('assertPositiveSoakDays, buildCargoUpdateArgs, and renderMinPublishAgeConfig validate and format', () => {
  assert.doesNotThrow(() => assertPositiveSoakDays(1))
  for (const bad of [0, -2, 1.5, Number.NaN]) {
    assert.throws(
      () => assertPositiveSoakDays(bad),
      /Invalid soak window for cargo min-publish-age/,
    )
  }

  assert.throws(
    () => buildCargoUpdateArgs({ soakDays: 7, toolchain: '' }),
    /Missing cargo toolchain/,
  )
  assert.throws(
    () =>
      buildCargoUpdateArgs({
        precise: '1.0.0',
        soakDays: 7,
        toolchain: '1.100.1',
      }),
    /--precise requires a package/,
  )

  assert.deepEqual(
    buildCargoUpdateArgs({ soakDays: 7, toolchain: '1.100.1' }),
    ['+1.100.1', 'update'],
  )
  assert.deepEqual(
    buildCargoUpdateArgs({
      packageName: 'serde',
      precise: '1.0.210',
      soakDays: 7,
      toolchain: '1.100.1',
      workspace: true,
    }),
    [
      '+1.100.1',
      'update',
      '--workspace',
      '-p',
      'serde',
      '--precise',
      '1.0.210',
    ],
  )

  const rendered = renderMinPublishAgeConfig(7)
  assert.match(rendered, /global-min-publish-age = "7 days"/)
  assert.match(rendered, /incompatible-publish-age = "deny"/)
})

test('findOwnCargoManifests and parseCargoUpdateOutput filter and parse cleanly', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-find-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  mkdirSync(path.join(dir, 'crates', 'core'), { recursive: true })
  mkdirSync(path.join(dir, 'target', 'debug'), { recursive: true })
  mkdirSync(path.join(dir, 'vendor', 'dep'), { recursive: true })
  writeFileSync(path.join(dir, 'Cargo.toml'), '[workspace]\n')
  writeFileSync(path.join(dir, 'crates', 'core', 'Cargo.toml'), '[package]\n')
  writeFileSync(path.join(dir, 'target', 'debug', 'Cargo.toml'), '[package]\n')
  writeFileSync(path.join(dir, 'vendor', 'dep', 'Cargo.toml'), '[package]\n')

  assert.deepEqual(findOwnCargoManifests(dir), [
    path.join(dir, 'Cargo.toml').replace(/\\/g, '/'),
    path.join(dir, 'crates', 'core', 'Cargo.toml').replace(/\\/g, '/'),
  ])

  const output = [
    '    Locking 4 packages to latest compatible versions',
    '    Updating serde v1.0.190 -> v1.0.200',
    '      Adding bitflags v2.5.0',
    '  Updating tokio v1.36.0 -> v1.37.0 (available: v1.38.0)',
  ].join('\r\n')
  assert.deepEqual(parseCargoUpdateOutput(output), [
    { from: '1.0.190', name: 'serde', to: '1.0.200' },
    { from: '1.36.0', name: 'tokio', to: '1.37.0' },
  ])
})

test('runCargoUpdate handles success, undefined streams, and spawn errors', async t => {
  resetMocks()
  const stderrWrites: string[] = []
  t.mock.method(process.stderr, 'write', (chunk: unknown) => {
    stderrWrites.push(String(chunk))
    return true
  })
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  mockState.spawnHandler = async () => ({
    code: 0,
    stderr: 'Updating serde v1.0.0 -> v1.0.1\n',
    stdout: 'done\n',
  })
  const okOut = await runCargoUpdate(
    ['+1.100.1', 'update'],
    '/tmp/config.toml',
    '/tmp/Cargo.toml',
  )
  assert.equal(okOut, 'done\n\nUpdating serde v1.0.0 -> v1.0.1\n')
  assert.deepEqual(mockState.stdoutWrites, ['done\n'])
  assert.deepEqual(stderrWrites, ['Updating serde v1.0.0 -> v1.0.1\n'])
  assert.deepEqual(mockState.spawnCalls[0]!.args, [
    '+1.100.1',
    'update',
    '--config',
    '/tmp/config.toml',
    '--manifest-path',
    '/tmp/Cargo.toml',
  ])

  mockState.spawnHandler = async () => ({ code: 0 })
  const emptyOut = await runCargoUpdate(['+1.100.1', 'update'], '/c', '/m')
  assert.equal(emptyOut, '\n')

  mockState.spawnHandler = async () => {
    throw { code: 3, stderr: 'err-text', stdout: 'out-text' }
  }
  const errOut = await runCargoUpdate(['+1.100.1', 'update'], '/c', '/m')
  assert.equal(errOut, 'out-text\nerr-text')
  assert.equal(process.exitCode, 3)

  mockState.spawnHandler = async () => {
    throw {}
  }
  const fallbackErrOut = await runCargoUpdate(
    ['+1.100.1', 'update'],
    '/c',
    '/m',
  )
  assert.equal(fallbackErrOut, '\n')
  assert.equal(process.exitCode, 1)
})

test('pinVowenCratesPastSoak handles missing lock, non-vowen lock, stale/unparsed, and newer crates', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-pin-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  t.mock.method(process.stderr, 'write', () => true)

  const manifest = path.join(dir, 'Cargo.toml')
  writeFileSync(manifest, '[package]\nname = "app"\n')

  assert.equal(await pinVowenCratesPastSoak(manifest, '/cfg', '1.100.1'), 0)

  const lockPath = path.join(dir, 'Cargo.lock')
  writeFileSync(
    lockPath,
    '[[package]]\nname = "serde"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n',
  )
  assert.equal(await pinVowenCratesPastSoak(manifest, '/cfg', '1.100.1'), 0)

  writeFileSync(
    lockPath,
    [
      '[[package]]',
      'name = "abitious"',
      'version = "0.2.0"',
      'source = "registry+https://github.com/rust-lang/crates.io-index"',
      '[[package]]',
      'name = "decmpfs"',
      'version = "0.3.0"',
      'source = "registry+https://github.com/rust-lang/crates.io-index"',
      '[[package]]',
      'name = "abitious-stub"',
      'version = "0.1.0"',
      'source = "registry+https://github.com/rust-lang/crates.io-index"',
    ].join('\n'),
  )
  mockState.httpHandler = async url => {
    if (url.endsWith('/abitious')) {
      return '{}'
    }
    if (url.endsWith('/decmpfs')) {
      return JSON.stringify({ crate: { max_version: '0.3.0' } })
    }
    return JSON.stringify({ crate: { max_version: '0.1.5' } })
  }

  const pinned = await pinVowenCratesPastSoak(manifest, '/cfg', '1.100.1')
  assert.equal(pinned, 1)
  assert.equal(mockState.httpUrls.length, 3)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.deepEqual(mockState.spawnCalls[0]!.args, [
    '+1.100.1',
    'update',
    '-p',
    'abitious-stub',
    '--precise',
    '0.1.5',
    '--config',
    '/cfg',
    '--manifest-path',
    manifest,
  ])
})

test('main handles empty repo, missing soakDays, dry-run, targeted precise apply, and full apply with re-pin', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-main-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  t.mock.method(process.stderr, 'write', () => true)
  const tmpRoot = path.join(dir, 'tmp')
  mkdirSync(tmpRoot, { recursive: true })
  t.mock.method(os, 'tmpdir', () => tmpRoot)
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  const repoDir = path.join(dir, 'repo')
  mkdirSync(repoDir, { recursive: true })
  mockState.setRepoRoot(repoDir)

  // 1. No Cargo.toml files found
  await main()
  assert.match(mockState.logs[0]!.message, /no first-party Cargo\.toml found/)

  // Add a Cargo.toml
  const manifest = path.join(repoDir, 'Cargo.toml')
  writeFileSync(manifest, '[package]\nname = "app"\n')

  // 2. Missing soakDays -> fail & exitCode = 1
  mockState.logs.length = 0
  mockState.scriptArgs = ['--dry-run']
  await main()
  assert.equal(mockState.logs[0]!.level, 'fail')
  assert.match(mockState.logs[0]!.message, /missing soak window/)
  assert.equal(process.exitCode, 1)

  // 3. Dry-run plan mode
  process.exitCode = undefined
  mockState.logs.length = 0
  mockState.scriptArgs = ['--dry-run', '--soak-days', '7', '--workspace']
  await main()
  assert.ok(mockState.logs.some(l => l.message.includes('dry plan (soak 7d')))
  assert.ok(
    mockState.logs.some(l =>
      l.message.includes('cargo +1.100.1 update --workspace'),
    ),
  )
  assert.ok(
    mockState.logs.some(l =>
      l.message.includes('global-min-publish-age = "7 days"'),
    ),
  )
  assert.equal(mockState.spawnCalls.length, 0)

  // 4. Targeted apply with --package and --precise (runs assertCargoVersionSoaked, skips pinVowenCratesPastSoak)
  mockState.logs.length = 0
  mockState.scriptArgs = [
    '--soak-days',
    '7',
    '--package',
    'serde',
    '--precise',
    '1.0.210',
  ]
  mockState.spawnHandler = async () => ({
    code: 0,
    stderr: '    Updating serde v1.0.200 -> v1.0.210\n',
    stdout: '',
  })
  await mockState.runMainCalls[0]!.fn()
  assert.deepEqual(mockState.assertSoakCalls, [
    { packageName: 'serde', soakDays: 7, version: '1.0.210' },
  ])
  assert.equal(mockState.spawnCalls.length, 1)
  const configArgIndex = mockState.spawnCalls[0]!.args.indexOf('--config')
  const configPath = mockState.spawnCalls[0]!.args[configArgIndex + 1]!
  assert.match(
    readFileSync(configPath, 'utf8'),
    /global-min-publish-age = "7 days"/,
  )
  assert.ok(mockState.logs.some(l => l.message.includes('1 crate(s) updated')))
  assert.equal(mockState.httpUrls.length, 0)

  // 5. Full apply without --package: first without Cargo.lock (0 re-pinned), then with Cargo.lock (>0 re-pinned)
  mockState.logs.length = 0
  mockState.spawnCalls.length = 0
  mockState.assertSoakCalls.length = 0
  mockState.scriptArgs = ['--soak-days', '10']
  await main()
  assert.equal(mockState.assertSoakCalls.length, 0)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(
    mockState.logs.some(l =>
      l.message.includes('re-pinned past the soak deny'),
    ),
    false,
  )

  writeFileSync(
    path.join(repoDir, 'Cargo.lock'),
    '[[package]]\nname = "decmpfs"\nversion = "0.1.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n',
  )
  mockState.httpHandler = async () =>
    JSON.stringify({ crate: { max_version: '0.2.0' } })
  mockState.logs.length = 0
  mockState.spawnCalls.length = 0
  await main()
  assert.equal(mockState.spawnCalls.length, 2)
  assert.ok(
    mockState.logs.some(l =>
      l.message.includes('1 Vowen crate(s) re-pinned past the soak deny.'),
    ),
  )
})
