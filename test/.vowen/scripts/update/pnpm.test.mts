import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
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
import test, { after } from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  UpdateSpawnOptions,
  UpdateSpawnResult,
} from '../../../../.vowen/scripts/update/process.mts'

interface PnpmMockState {
  defaultRepoRoot: string
  installPnpmCalls: Array<{
    platform: unknown
    options: Record<string, unknown>
  }>
  installPnpmImpl: (
    platform: unknown,
    options: Record<string, unknown>,
  ) => string
  spawnCalls: Array<{
    command: string
    args: readonly string[]
    options: UpdateSpawnOptions | undefined
  }>
  spawnImpl: (
    command: string,
    args: readonly string[],
    options?: UpdateSpawnOptions,
  ) => Promise<UpdateSpawnResult>
  syncCalls: string[][]
  syncImpl: (argv: string[]) => number
  tlsEnv: NodeJS.ProcessEnv
}

const MOCK_GLOBAL_KEY = '__vowenTestPnpmMockState__'
const defaultRepoRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-main-'))
after(() => rmSync(defaultRepoRoot, { recursive: true, force: true }))

const mockState: PnpmMockState = {
  defaultRepoRoot,
  installPnpmCalls: [],
  installPnpmImpl: () => '/mock/bin/pnpm',
  spawnCalls: [],
  spawnImpl: async () => ({
    code: 0,
    exitCode: 0,
    signal: null,
    stdout: '12.23.0\n',
    stderr: '',
  }),
  syncCalls: [],
  syncImpl: () => 0,
  tlsEnv: { TEST_TLS: '1' },
}

Object.defineProperty(globalThis, MOCK_GLOBAL_KEY, {
  value: mockState,
  configurable: true,
})

const MOCK_URLS = {
  installPnpm: pathToFileURL(
    path.join(defaultRepoRoot, '__mock__/install-pnpm.mjs'),
  ).href,
  paths: pathToFileURL(path.join(defaultRepoRoot, '__mock__/paths.mjs')).href,
  process: pathToFileURL(path.join(defaultRepoRoot, '__mock__/process.mjs'))
    .href,
  syncPins: pathToFileURL(path.join(defaultRepoRoot, '__mock__/sync-pins.mjs'))
    .href,
  tlsEnv: pathToFileURL(path.join(defaultRepoRoot, '__mock__/tls-env.mjs'))
    .href,
}

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/update/pnpm.mts')) {
      if (specifier === './process.mts') {
        return { shortCircuit: true, url: MOCK_URLS.process }
      }
      if (specifier === '../setup/lib/install-pnpm.mjs') {
        return { shortCircuit: true, url: MOCK_URLS.installPnpm }
      }
      if (specifier === '../sync/package-manager-pins.mts') {
        return { shortCircuit: true, url: MOCK_URLS.syncPins }
      }
      if (specifier === '../process/tls-child-env.mts') {
        return { shortCircuit: true, url: MOCK_URLS.tlsEnv }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: MOCK_URLS.paths }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_URLS.process) {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          const state = globalThis[${JSON.stringify(MOCK_GLOBAL_KEY)}]
          export async function spawn(command, args, options) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnImpl(command, args, options)
          }
        `,
      }
    }
    if (url === MOCK_URLS.installPnpm) {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          const state = globalThis[${JSON.stringify(MOCK_GLOBAL_KEY)}]
          export function installPnpm(platform, options = {}) {
            state.installPnpmCalls.push({ platform, options })
            return state.installPnpmImpl(platform, options)
          }
        `,
      }
    }
    if (url === MOCK_URLS.syncPins) {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          const state = globalThis[${JSON.stringify(MOCK_GLOBAL_KEY)}]
          export function main(argv) {
            state.syncCalls.push(argv)
            return state.syncImpl(argv)
          }
        `,
      }
    }
    if (url === MOCK_URLS.tlsEnv) {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          const state = globalThis[${JSON.stringify(MOCK_GLOBAL_KEY)}]
          export async function withFilteredTlsChildEnv(fn) {
            return fn({ ...process.env, ...state.tlsEnv })
          }
        `,
      }
    }
    if (url === MOCK_URLS.paths) {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          import path from 'node:path'
          const state = globalThis[${JSON.stringify(MOCK_GLOBAL_KEY)}]
          export const REPO_ROOT = state.defaultRepoRoot
          export function resolvePackageJsonPath(root = REPO_ROOT) {
            return path.join(root, 'package.json')
          }
          export function resolvePnpmLockPath(root = REPO_ROOT) {
            return path.join(root, 'pnpm-lock.yaml')
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const pnpmModule = await import('../../../../.vowen/scripts/update/pnpm.mts')
hooks.deregister()

function validToolsConfig(
  version = '12.23.0',
  origin: 'gh-asset' | 'npm' = 'gh-asset',
) {
  if (origin === 'npm') {
    return {
      tools: {
        pnpm: {
          origin: 'npm',
          version,
          integrity: 'sha512-abc',
        },
      },
    }
  }
  return {
    tools: {
      pnpm: {
        origin: 'gh-asset',
        repository: 'github:pnpm/pnpm',
        tag: `v${version}`,
        version,
        platforms: {
          'darwin-arm64': {
            asset: 'pnpm-darwin-arm64.tar.gz',
            integrity: 'sha512-abc',
          },
        },
      },
    },
  }
}

function makeLockText(
  options: {
    specifier?: string | undefined
    version?: string | undefined
    appText?: string | undefined
  } = {},
): string {
  const docs: string[] = [
    options.appText ?? "lockfileVersion: '9.0'\nimporters:\n  .: {}",
  ]
  if (options.version !== undefined) {
    docs.push(
      [
        'importers:',
        '  .:',
        '    packageManagerDependencies:',
        '      pnpm:',
        `        specifier: ${JSON.stringify(options.specifier ?? options.version)}`,
        `        version: ${options.version}`,
      ].join('\n'),
    )
  }
  return `${docs.join('\n---\n')}\n`
}

function writeRepoFixture(
  root: string,
  options: {
    tools?: unknown
    manifest?: unknown
    lockText?: string | undefined
  } = {},
): { toolsPath: string; manifestPath: string; lockPath: string } {
  const setupDir = path.join(root, '.vowen/scripts/setup')
  mkdirSync(setupDir, { recursive: true })
  const toolsPath = path.join(setupDir, 'external-tools.json')
  writeFileSync(
    toolsPath,
    JSON.stringify(options.tools ?? validToolsConfig(), null, 2),
  )
  const manifestPath = path.join(root, 'package.json')
  writeFileSync(
    manifestPath,
    JSON.stringify(
      options.manifest ?? {
        name: 'fixture',
        devEngines: {
          packageManager: {
            name: 'pnpm',
            version: '>=12.0.0',
            onFail: 'error',
          },
        },
      },
      null,
      2,
    ),
  )
  const lockPath = path.join(root, 'pnpm-lock.yaml')
  writeFileSync(
    lockPath,
    options.lockText ??
      makeLockText({ specifier: '>=12.0.0', version: '12.22.0' }),
  )
  return { toolsPath, manifestPath, lockPath }
}

function resetMocks(): void {
  mockState.installPnpmCalls = []
  mockState.installPnpmImpl = () => '/mock/bin/pnpm'
  mockState.spawnCalls = []
  mockState.spawnImpl = async () => ({
    code: 0,
    exitCode: 0,
    signal: null,
    stdout: '12.23.0\n',
    stderr: '',
  })
  mockState.syncCalls = []
  mockState.syncImpl = () => 0
}

test('pnpmCommandEnv disables corepack and package-manager auto-management', () => {
  const env = pnpmModule.pnpmCommandEnv({
    COREPACK_ROOT: '/bad',
    CUSTOM_KEEP: 'yes',
  })
  assert.equal(env['CUSTOM_KEEP'], 'yes')
  assert.equal(env['COREPACK_ROOT'], undefined)
  assert.equal(env['npm_config_manage_package_manager_versions'], 'false')
  assert.equal(env['NPM_CONFIG_MANAGE_PACKAGE_MANAGER_VERSIONS'], 'false')
  assert.equal(env['pnpm_config_manage_package_manager_versions'], 'false')
  assert.equal(env['PNPM_CONFIG_MANAGE_PACKAGE_MANAGER_VERSIONS'], 'false')
  assert.equal(env['PNPM_CONFIG_PROGRESS'], 'false')
})

test('isPnpmManagerReconciled handles initial, exact, manifest-ranged, and mismatched states', () => {
  assert.equal(
    pnpmModule.isPnpmManagerReconciled({
      before: undefined,
      after: { specifier: '12.23.0', version: '12.23.0' },
      version: '12.23.0',
    }),
    true,
  )
  assert.equal(
    pnpmModule.isPnpmManagerReconciled({
      before: undefined,
      after: { specifier: '12.22.0', version: '12.22.0' },
      version: '12.23.0',
    }),
    false,
  )
  assert.equal(
    pnpmModule.isPnpmManagerReconciled({
      before: { specifier: '12.22.0', version: '12.22.0' },
      after: { specifier: '12.23.0', version: '12.23.0' },
      version: '12.23.0',
      manifestSpecifier: '>=12.0.0',
    }),
    true,
  )
  assert.equal(
    pnpmModule.isPnpmManagerReconciled({
      before: { specifier: '>=12.0.0', version: '12.22.0' },
      after: { specifier: '>=12.19.0', version: '12.23.0' },
      version: '12.23.0',
      manifestSpecifier: '>=12.19.0',
    }),
    true,
  )
  assert.equal(
    pnpmModule.isPnpmManagerReconciled({
      before: { specifier: '>=12.0.0', version: '12.22.0' },
      after: { specifier: '>=12.0.0', version: '12.23.0' },
      version: '12.23.0',
    }),
    true,
  )
})

test('reconcilePnpm rejects invalid pnpm tool pins', async t => {
  resetMocks()
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-invalid-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  writeRepoFixture(root, { tools: { tools: {} } })
  await assert.rejects(
    pnpmModule.reconcilePnpm({ repoRoot: root }),
    /Invalid pnpm tool pin/,
  )

  writeRepoFixture(root, { tools: validToolsConfig('12.23.0', 'npm') })
  await assert.rejects(
    pnpmModule.reconcilePnpm({ repoRoot: root }),
    /Invalid pnpm tool pin/,
  )

  writeRepoFixture(root, {
    tools: validToolsConfig('12.23.0-rc.1', 'gh-asset'),
  })
  await assert.rejects(
    pnpmModule.reconcilePnpm({ repoRoot: root }),
    /Invalid pnpm tool pin/,
  )
})

test('reconcilePnpm rejects wrong executable version', async t => {
  resetMocks()
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-wrongver-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeRepoFixture(root)

  mockState.spawnImpl = async () => ({
    code: 0,
    exitCode: 0,
    signal: null,
    stdout: undefined as unknown as string,
    stderr: '',
  })

  await assert.rejects(
    pnpmModule.reconcilePnpm({ repoRoot: root }),
    /Wrong pnpm executable/,
  )
})

test('reconcilePnpm skips self-update when version already matches and validateFrozen is false', async t => {
  resetMocks()
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-noop-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeRepoFixture(root, {
    manifest: { name: 'fixture' },
    lockText: makeLockText({ specifier: '>=12.0.0', version: '12.23.0' }),
  })

  mockState.installPnpmImpl = (_platform, options) =>
    options['activate'] ? '/active/bin/pnpm' : '/cached/bin/pnpm'

  const result = await pnpmModule.reconcilePnpm({
    repoRoot: root,
    validateFrozen: false,
  })
  assert.deepEqual(result, {
    __proto__: null,
    binPath: '/active/bin/pnpm',
    changed: false,
    version: '12.23.0',
  })

  writeRepoFixture(root, {
    manifest: {
      name: 'fixture',
      devEngines: {
        packageManager: [{ name: 'npm', version: '>=10.0.0' }],
      },
    },
    lockText: makeLockText({ specifier: '>=12.0.0', version: '12.23.0' }),
  })
  const noPnpmEntryResult = await pnpmModule.reconcilePnpm({
    repoRoot: root,
    validateFrozen: false,
  })
  assert.equal(noPnpmEntryResult.changed, false)
  assert.equal(mockState.spawnCalls.length, 2)
  assert.deepEqual(mockState.spawnCalls[0]?.args, [
    '--config.pm-on-fail=warn',
    '--version',
  ])
  assert.deepEqual(mockState.spawnCalls[1]?.args, [
    '--config.pm-on-fail=warn',
    '--version',
  ])
})

test('reconcilePnpm upgrades version offline and runs frozen validation with array devEngines', async t => {
  resetMocks()
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-upgrade-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { lockPath } = writeRepoFixture(root, {
    manifest: {
      name: 'fixture',
      devEngines: {
        packageManager: [
          { name: 'npm', version: '>=10.0.0' },
          { name: 'pnpm', version: '   ' },
          { name: 'pnpm', version: '>=12.19.0' },
        ],
      },
    },
    lockText: makeLockText({ specifier: '>=12.0.0', version: '12.22.0' }),
  })

  mockState.installPnpmImpl = (_platform, options) =>
    options['activate'] ? '/active/pnpm' : '/staged/pnpm'
  mockState.spawnImpl = async (_command, args) => {
    if (args.includes('self-update')) {
      writeFileSync(
        lockPath,
        makeLockText({ specifier: '>=12.19.0', version: '12.23.0' }),
      )
      return {
        code: 0,
        exitCode: 0,
        signal: null,
        stdout: '',
        stderr: '',
      }
    }
    return {
      code: 0,
      exitCode: 0,
      signal: null,
      stdout: '12.23.0\n',
      stderr: '',
    }
  }

  const result = await pnpmModule.reconcilePnpm({
    repoRoot: root,
    offline: true,
    validateFrozen: true,
  })
  assert.deepEqual(result, {
    __proto__: null,
    binPath: '/active/pnpm',
    changed: true,
    version: '12.23.0',
  })
  assert.deepEqual(mockState.spawnCalls[1]?.args, [
    '--config.pm-on-fail=warn',
    'self-update',
    '12.23.0',
    '--offline',
  ])
  assert.deepEqual(mockState.spawnCalls[2]?.args, [
    '--config.pm-on-fail=warn',
    'install',
    '--lockfile-only',
    '--offline',
    '--frozen-lockfile',
    '--ignore-scripts',
  ])
})

test('reconcilePnpm rolls back manifest and lock on unsafe reconciliation or frozen drift', async t => {
  resetMocks()
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-rollback-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const initialLock = makeLockText({
    specifier: '>=12.0.0',
    version: '12.22.0',
  })
  const { manifestPath, lockPath } = writeRepoFixture(root, {
    lockText: initialLock,
  })
  const initialManifest = readFileSync(manifestPath, 'utf8')

  // Case 1: self-update alters application lock document
  mockState.spawnImpl = async (_command, args) => {
    if (args.includes('self-update')) {
      writeFileSync(
        lockPath,
        makeLockText({
          specifier: '>=12.0.0',
          version: '12.23.0',
          appText:
            "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies: {}\n",
        }),
      )
      writeFileSync(manifestPath, `${initialManifest}\n`)
    }
    return { code: 0, exitCode: 0, signal: null, stdout: '12.23.0', stderr: '' }
  }
  await assert.rejects(
    pnpmModule.reconcilePnpm({ repoRoot: root }),
    /Unsafe pnpm reconciliation/,
  )
  assert.equal(readFileSync(manifestPath, 'utf8'), initialManifest)
  assert.equal(readFileSync(lockPath, 'utf8'), initialLock)

  // Case 2: frozen install alters lockfile
  mockState.spawnImpl = async (_command, args) => {
    if (args.includes('self-update')) {
      writeFileSync(
        lockPath,
        makeLockText({ specifier: '>=12.0.0', version: '12.23.0' }),
      )
    } else if (args.includes('install')) {
      writeFileSync(lockPath, `${initialLock}\n# mutated`)
    }
    return { code: 0, exitCode: 0, signal: null, stdout: '12.23.0', stderr: '' }
  }
  await assert.rejects(
    pnpmModule.reconcilePnpm({ repoRoot: root, validateFrozen: true }),
    /Frozen pnpm validation changed project files/,
  )
  assert.equal(readFileSync(lockPath, 'utf8'), initialLock)
})

test('main syncs package-manager pins and reconciles REPO_ROOT', async () => {
  resetMocks()
  writeRepoFixture(defaultRepoRoot, {
    lockText: makeLockText({ specifier: '>=12.0.0', version: '12.23.0' }),
  })

  mockState.syncImpl = () => 1
  await assert.rejects(pnpmModule.main([]), /Package-manager pin sync failed/)

  mockState.syncImpl = () => 0
  const result = await pnpmModule.main(['--offline'])
  assert.equal(result.exitCode, 0)
  assert.equal(result.data.version, '12.23.0')
  assert.equal(result.data.changed, false)
  assert.deepEqual(mockState.syncCalls, [['--quiet'], ['--quiet']])
})

test('CLI entrypoint responds to --describe --json in isolated child process', () => {
  const scriptPath = path.resolve('.vowen/scripts/update/pnpm.mts')
  const child = spawnSync(
    process.execPath,
    [scriptPath, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(child.status, 0)
  const parsed = JSON.parse(child.stdout) as {
    description?: string
    name?: string
  }
  assert.match(parsed.description ?? '', /reconciles the pnpm manager lock/)
})
