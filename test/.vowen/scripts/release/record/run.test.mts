import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as RunModule from '../../../../../.vowen/scripts/release/record/run.mts'

const MOCK_KEY = Symbol.for('vowen.test.releaseRecordRunMocks')

interface MockStageEntry {
  name?: string | undefined
  stageId?: string | undefined
  version?: string | undefined
}

interface MockLayout {
  kind: 'multi' | 'single'
  packages: Array<{ name: string }>
  subject: { name: string } | undefined
}

const SHA_EXISTING = 'a'.repeat(40)
const SHA_TAG = 'b'.repeat(40)

const mockState = {
  abandonCalls: [] as Array<{
    identity: {
      name: string
      registry: 'npm'
      sourceSha: string
      version: string
    }
    reason: string
  }>,
  createStoreCalls: [] as unknown[],
  layout: {
    kind: 'single',
    packages: [],
    subject: { name: 'pkg-a' },
  } as MockLayout,
  nativeOpCalls: [] as Array<{
    args: readonly string[]
    command: string
    cwd: string
  }>,
  nativeOpHandler: async (
    _command: string,
    _args: readonly string[],
    _cwd: string,
  ) => ({ code: 0 }),
  publishedVersions: new Set<string>(),
  readRecords: new Map<
    string,
    { record: { sourceSha?: string; state: string }; sha: string }
  >(),
  recoveryCalls: [] as unknown[],
  sourceShaCalls: [] as string[],
  sourceShaValue: SHA_TAG,
  stageCommand: {
    argsPrefix: [] as string[],
    command: '/usr/local/bin/pnpm',
  },
  stagedPackagesQueue: [] as MockStageEntry[][],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const RUN_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/release/record/run.mts',
)
const RUN_URL = pathToFileURL(RUN_PATH).href

const MOCK_URLS = {
  github: 'mock:release-record-run-github',
  npm: 'mock:release-record-run-npm',
  npmShared: 'mock:release-record-run-npm-shared',
  recovery: 'mock:release-record-run-recovery',
  registry: 'mock:release-record-run-registry',
  registryShared: 'mock:release-record-run-registry-shared',
  stageCommand: 'mock:release-record-run-stage-command',
  trust: 'mock:release-record-run-trust',
  workspace: 'mock:release-record-run-workspace',
}

const MOCK_SOURCES = new Map<string, string>([
  [
    MOCK_URLS.npm,
    `
const state = globalThis[Symbol.for('vowen.test.releaseRecordRunMocks')]
export async function npmReleaseRecordStore() {
  return {
    async read(key) {
      return state.readRecords.get(key.name + '@' + key.version)
    },
  }
}
export async function npmReleaseSourceSha(version) {
  state.sourceShaCalls.push(version)
  return state.sourceShaValue
}
export async function abandonNpmRelease(identity, reason) {
  state.abandonCalls.push({ identity, reason })
  return { ...identity, reason, state: 'abandoned' }
}
`,
  ],
  [
    MOCK_URLS.npmShared,
    `
const state = globalThis[Symbol.for('vowen.test.releaseRecordRunMocks')]
export async function listStagedPackages() {
  return state.stagedPackagesQueue.shift() ?? []
}
export function npmScratchCwd() {
  return '/tmp/mock-npm-scratch'
}
`,
  ],
  [
    MOCK_URLS.registry,
    `
const state = globalThis[Symbol.for('vowen.test.releaseRecordRunMocks')]
export async function isPublishedVersionChecked(name, version) {
  return state.publishedVersions.has(name + '@' + version)
}
`,
  ],
  [
    MOCK_URLS.stageCommand,
    `
const state = globalThis[Symbol.for('vowen.test.releaseRecordRunMocks')]
export function resolveNpmStageCommand() {
  return state.stageCommand
}
`,
  ],
  [
    MOCK_URLS.trust,
    `
const state = globalThis[Symbol.for('vowen.test.releaseRecordRunMocks')]
export async function runNativeNpmOperation(command, args, cwd) {
  state.nativeOpCalls.push({ args, command, cwd })
  return state.nativeOpHandler(command, args, cwd)
}
`,
  ],
  [
    MOCK_URLS.workspace,
    `
const state = globalThis[Symbol.for('vowen.test.releaseRecordRunMocks')]
export function resolveNpmWorkspaceLayout() {
  return state.layout
}
`,
  ],
  [
    MOCK_URLS.registryShared,
    `
export const rootPath = '/tmp/mock-repo-root'
`,
  ],
  [
    MOCK_URLS.github,
    `
const state = globalThis[Symbol.for('vowen.test.releaseRecordRunMocks')]
export async function createReleaseRecordStore(options) {
  state.createStoreCalls.push(options)
  return {}
}
`,
  ],
  [
    MOCK_URLS.recovery,
    `
const state = globalThis[Symbol.for('vowen.test.releaseRecordRunMocks')]
export async function recoverReleaseLedgerInitialization(config) {
  state.recoveryCalls.push(config)
  return { recovered: true, config }
}
`,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      switch (specifier) {
        case './npm.mts':
          return { shortCircuit: true, url: MOCK_URLS.npm }
        case '../../registry/npm/shared.mts':
          return { shortCircuit: true, url: MOCK_URLS.npmShared }
        case '../../registry/npm/registry.mts':
          return { shortCircuit: true, url: MOCK_URLS.registry }
        case '../../registry/npm/stage-command.mts':
          return { shortCircuit: true, url: MOCK_URLS.stageCommand }
        case '../../registry/npm/settings/trust.mts':
          return { shortCircuit: true, url: MOCK_URLS.trust }
        case '../../registry/npm/workspace.mts':
          return { shortCircuit: true, url: MOCK_URLS.workspace }
        case '../../registry/shared.mts':
          return { shortCircuit: true, url: MOCK_URLS.registryShared }
        case './github.mts':
          return { shortCircuit: true, url: MOCK_URLS.github }
        case './recovery.mts':
          return { shortCircuit: true, url: MOCK_URLS.recovery }
        default:
          break
      }
    }
    return nextResolve(specifier, context)
  },
})

const { runNpmReleaseRecord } = (await import(RUN_URL)) as typeof RunModule

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMocks(): void {
  mockState.abandonCalls = []
  mockState.createStoreCalls = []
  mockState.layout = {
    kind: 'single',
    packages: [],
    subject: { name: 'pkg-a' },
  }
  mockState.nativeOpCalls = []
  mockState.nativeOpHandler = async () => ({ code: 0 })
  mockState.publishedVersions = new Set()
  mockState.readRecords = new Map()
  mockState.recoveryCalls = []
  mockState.sourceShaCalls = []
  mockState.sourceShaValue = SHA_TAG
  mockState.stageCommand = {
    argsPrefix: [],
    command: '/usr/local/bin/pnpm',
  }
  mockState.stagedPackagesQueue = []
}

test('runNpmReleaseRecord defaults argv to getScriptArgs and handles --setup dry-run and live', async t => {
  resetMocks()
  const savedArgv = process.argv
  process.argv = [
    savedArgv[0]!,
    savedArgv[1]!,
    '--setup',
    '--dry-run',
    '--json',
  ]
  t.after(() => {
    process.argv = savedArgv
  })

  const dry = await runNpmReleaseRecord()
  assert.deepEqual(dry, {
    exitCode: 0,
    data: { dryRun: true, operation: 'setup' },
  })
  assert.equal(mockState.createStoreCalls.length, 0)

  const live = await runNpmReleaseRecord({ argv: ['--setup'] })
  assert.deepEqual(live, { exitCode: 0, data: { configured: true } })
  assert.deepEqual(mockState.createStoreCalls, [{ setup: true }])

  for (const conflict of [
    ['--setup', '--abandon'],
    ['--setup', '--all-packages'],
    ['--setup', '--record-only'],
    ['--setup', '--name', 'pkg-a'],
    ['--setup', '--version', '1.0.0'],
    ['--setup', '--reason', 'oops'],
  ]) {
    await assert.rejects(
      () => runNpmReleaseRecord({ argv: conflict }),
      /Release ledger setup cannot be combined with a release operation\./u,
    )
  }
})

test('runNpmReleaseRecord validates and runs initialization recovery', async () => {
  resetMocks()
  const validArgs = [
    '--setup',
    '--recover-initialization',
    '--ruleset-id',
    '12',
    '--failed-rule-suite-id',
    '34',
    '--failure-log',
    '/tmp/failure.log',
    '--legacy-source',
    '/tmp/legacy.json',
    '--dry-run',
  ]
  const res = await runNpmReleaseRecord({ argv: validArgs })
  assert.equal(res.exitCode, 0)
  assert.equal(mockState.recoveryCalls.length, 1)
  assert.deepEqual(
    { ...(mockState.recoveryCalls[0] as Record<string, unknown>) },
    {
      rulesetId: 12,
      failedSuiteId: 34,
      failureLog: '/tmp/failure.log',
      legacySource: '/tmp/legacy.json',
      dryRun: true,
    },
  )

  const invalidCombos = [
    [
      '--recover-initialization',
      '--ruleset-id',
      '12',
      '--failed-rule-suite-id',
      '34',
      '--failure-log',
      'a',
      '--legacy-source',
      'b',
    ],
    ['--setup', '--ruleset-id', '12'],
    ['--setup', '--recover-initialization', '--ruleset-id', '12'],
    [...validArgs, '--abandon'],
    [...validArgs, '--all-packages'],
    [...validArgs, '--record-only'],
    [...validArgs, '--name', 'pkg-a'],
    [...validArgs, '--version', '1.0.0'],
    [...validArgs, '--reason', 'bad'],
  ]
  for (const argv of invalidCombos) {
    await assert.rejects(
      () => runNpmReleaseRecord({ argv }),
      /Initialization recovery requires --setup, both IDs, --failure-log, and --legacy-source without release operations\./u,
    )
  }

  for (const [rulesetId, suiteId] of [
    ['0', '34'],
    ['012', '34'],
    ['12', 'abc'],
    ['99999999999999999999', '34'],
  ]) {
    await assert.rejects(
      () =>
        runNpmReleaseRecord({
          argv: [
            '--setup',
            '--recover-initialization',
            '--ruleset-id',
            rulesetId!,
            '--failed-rule-suite-id',
            suiteId!,
            '--failure-log',
            '/tmp/f.log',
            '--legacy-source',
            '/tmp/l.json',
          ],
        }),
      /Initialization recovery IDs must be positive safe integers\./u,
    )
  }
})

test('runNpmReleaseRecord validates target selection and reads single-package records', async () => {
  resetMocks()
  await assert.rejects(
    () => runNpmReleaseRecord({ argv: ['--version', '1.0.0'] }),
    /Release record requires exactly one of --name or --all-packages, plus --version\./u,
  )
  await assert.rejects(
    () =>
      runNpmReleaseRecord({
        argv: ['--name', 'pkg-a', '--all-packages', '--version', '1.0.0'],
      }),
    /Release record requires exactly one of --name or --all-packages, plus --version\./u,
  )
  await assert.rejects(
    () => runNpmReleaseRecord({ argv: ['--name', 'pkg-a'] }),
    /Release record requires exactly one of --name or --all-packages, plus --version\./u,
  )
  await assert.rejects(
    () =>
      runNpmReleaseRecord({
        argv: ['--all-packages', '--version', '1.0.0'],
      }),
    /--all-packages and --record-only require --abandon\./u,
  )
  await assert.rejects(
    () =>
      runNpmReleaseRecord({
        argv: ['--name', 'pkg-a', '--version', '1.0.0', '--record-only'],
      }),
    /--all-packages and --record-only require --abandon\./u,
  )

  await assert.rejects(
    () =>
      runNpmReleaseRecord({
        argv: ['--name', 'unknown-pkg', '--version', '1.0.0'],
      }),
    /Release record package is not published by this repository\./u,
  )

  mockState.layout = { kind: 'single', packages: [], subject: undefined }
  await assert.rejects(
    () =>
      runNpmReleaseRecord({
        argv: [
          '--all-packages',
          '--version',
          '1.0.0',
          '--abandon',
          '--reason',
          'cleanup',
        ],
      }),
    /Release record package is not published by this repository\./u,
  )

  mockState.layout = {
    kind: 'single',
    packages: [],
    subject: { name: 'pkg-a' },
  }
  const snapshot = {
    record: { sourceSha: SHA_EXISTING, state: 'staged' },
    sha: 'c'.repeat(40),
  }
  mockState.readRecords.set('pkg-a@1.0.0', snapshot)
  const readResult = await runNpmReleaseRecord({
    argv: ['--name', 'pkg-a', '--version', '1.0.0'],
  })
  assert.deepEqual(readResult, { exitCode: 0, data: snapshot })
})

test('runNpmReleaseRecord handles abandon validations, dry-run, record-only, and single-package stage cleanup', async () => {
  resetMocks()
  await assert.rejects(
    () =>
      runNpmReleaseRecord({
        argv: [
          '--name',
          'pkg-a',
          '--version',
          '1.0.0',
          '--abandon',
          '--reason',
          '   ',
        ],
      }),
    /Permanent abandonment requires --reason\./u,
  )

  // Published version cannot be abandoned
  mockState.publishedVersions.add('pkg-a@1.0.0')
  await assert.rejects(
    () =>
      runNpmReleaseRecord({
        argv: [
          '--name',
          'pkg-a',
          '--version',
          '1.0.0',
          '--abandon',
          '--reason',
          'bad build',
        ],
      }),
    /A public npm release cannot be abandoned or reused: pkg-a@1\.0\.0\./u,
  )
  mockState.publishedVersions.clear()
  mockState.sourceShaCalls = []

  // Dry-run uses existing record sourceSha if present
  mockState.readRecords.set('pkg-a@1.0.0', {
    record: { sourceSha: SHA_EXISTING, state: 'staged' },
    sha: 'c'.repeat(40),
  })
  const dryRun = await runNpmReleaseRecord({
    argv: [
      '--name',
      'pkg-a',
      '--version',
      '1.0.0',
      '--abandon',
      '--reason',
      'bad build',
      '--dry-run',
    ],
  })
  assert.deepEqual(dryRun, {
    exitCode: 0,
    data: {
      dryRun: true,
      operation: 'abandon',
      identities: [
        {
          name: 'pkg-a',
          registry: 'npm',
          sourceSha: SHA_EXISTING,
          version: '1.0.0',
        },
      ],
    },
  })
  assert.equal(mockState.sourceShaCalls.length, 0)

  // --record-only skips stage cleanup and resolves sourceSha when missing
  mockState.readRecords.clear()
  const recordOnly = await runNpmReleaseRecord({
    argv: [
      '--name',
      'pkg-a',
      '--version',
      '1.0.1',
      '--abandon',
      '--reason',
      'bad build',
      '--record-only',
    ],
  })
  assert.equal(recordOnly.exitCode, 0)
  assert.deepEqual(mockState.sourceShaCalls, ['1.0.1'])
  assert.equal(mockState.abandonCalls.length, 1)
  assert.equal(mockState.nativeOpCalls.length, 0)

  // Single-package stage cleanup: matching stage missing stageId throws
  mockState.stagedPackagesQueue.push([
    { name: 'pkg-a', version: '1.0.2', stageId: undefined },
  ])
  await assert.rejects(
    () =>
      runNpmReleaseRecord({
        argv: [
          '--name',
          'pkg-a',
          '--version',
          '1.0.2',
          '--abandon',
          '--reason',
          'broken stage',
        ],
      }),
    /Matching stage lacks its registry identity; abandonment is recorded but cleanup remains pending\./u,
  )

  // Single-package stage cleanup: success
  resetMocks()
  mockState.stageCommand = {
    argsPrefix: ['/opt/npm-cli.js'],
    command: '/usr/local/bin/node',
  }
  mockState.stagedPackagesQueue.push(
    [
      { name: 'other-pkg', version: '1.0.0', stageId: 'stage-other' },
      { name: 'pkg-a', version: '1.0.3', stageId: 'stage-1' },
    ],
    [{ name: 'other-pkg', version: '1.0.0', stageId: 'stage-other' }],
  )
  const cleanResult = await runNpmReleaseRecord({
    argv: [
      '--name',
      'pkg-a',
      '--version',
      '1.0.3',
      '--abandon',
      '--reason',
      'superseded',
    ],
  })
  assert.equal(cleanResult.exitCode, 0)
  assert.deepEqual(mockState.nativeOpCalls, [
    {
      command: '/usr/local/bin/node',
      args: ['/opt/npm-cli.js', 'stage', 'reject', 'stage-1'],
      cwd: '/tmp/mock-npm-scratch',
    },
  ])

  // Single-package stage cleanup: reject command fails & stage remains -> exitCode 1
  resetMocks()
  mockState.nativeOpHandler = async () => ({ code: 1 })
  mockState.stagedPackagesQueue.push(
    [{ name: 'pkg-a', version: '1.0.4', stageId: 'stage-2' }],
    [{ name: 'pkg-a', version: '1.0.4', stageId: 'stage-2' }],
  )
  const failedCleanup = await runNpmReleaseRecord({
    argv: [
      '--name',
      'pkg-a',
      '--version',
      '1.0.4',
      '--abandon',
      '--reason',
      'reject fail',
    ],
  })
  assert.equal(failedCleanup.exitCode, 1)
  assert.deepEqual(
    (failedCleanup.data as { failedAttempts: string[] }).failedAttempts,
    ['stage-2'],
  )
  assert.deepEqual((failedCleanup.data as { remaining: string[] }).remaining, [
    'stage-2',
  ])
})

test('runNpmReleaseRecord handles multi-package --all-packages abandonment and cleanup aggregation', async () => {
  resetMocks()
  mockState.layout = {
    kind: 'multi',
    packages: [{ name: 'pkg-a' }, { name: 'pkg-b' }],
    subject: undefined,
  }
  mockState.stagedPackagesQueue.push(
    [{ name: 'pkg-a', version: '2.0.0', stageId: 'stage-a' }],
    [],
    [{ name: 'pkg-b', version: '2.0.0', stageId: 'stage-b' }],
    [],
  )

  const okAll = await runNpmReleaseRecord({
    argv: [
      '--all-packages',
      '--version',
      '2.0.0',
      '--abandon',
      '--reason',
      'workspace abort',
    ],
  })
  assert.equal(okAll.exitCode, 0)
  assert.deepEqual(mockState.sourceShaCalls, ['2.0.0'])
  assert.equal(mockState.abandonCalls.length, 2)

  // One package fails stage cleanup -> aggregated exitCode is 1
  resetMocks()
  mockState.layout = {
    kind: 'multi',
    packages: [{ name: 'pkg-a' }, { name: 'pkg-b' }],
    subject: undefined,
  }
  mockState.stagedPackagesQueue.push(
    [{ name: 'pkg-a', version: '2.0.1', stageId: 'stage-a' }],
    [],
    [{ name: 'pkg-b', version: '2.0.1', stageId: 'stage-b' }],
    [{ name: 'pkg-b', version: '2.0.1', stageId: 'stage-b' }],
  )
  mockState.nativeOpHandler = async (_cmd, args) => ({
    code: args.includes('stage-b') ? 1 : 0,
  })
  const partialFail = await runNpmReleaseRecord({
    argv: [
      '--all-packages',
      '--version',
      '2.0.1',
      '--abandon',
      '--reason',
      'workspace partial fail',
    ],
  })
  assert.equal(partialFail.exitCode, 1)
})

test('CLI entrypoint handles --describe, --help, and --setup --dry-run --json via --import', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-record-run-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(RUN_URL)}
const noop = 'export async function createReleaseRecordStore() { return {} }\\n'
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-stub') {
      return { format: 'module', shortCircuit: true, source: noop }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target && specifier === './github.mts') {
      return { shortCircuit: true, url: 'mock:cli-stub' }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const describeRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, RUN_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'run.mts')
  assert.match(manifest.description, /npm release record/u)

  const helpRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, RUN_PATH, '--help'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm run npm:release-record/u)

  const dryRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, RUN_PATH, '--setup', '--dry-run', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(dryRun.status, 0, dryRun.stderr)
  const payload = JSON.parse(dryRun.stdout) as {
    ok: boolean
    exitCode: number
    data: { dryRun: boolean; operation: string }
  }
  assert.deepEqual(payload, {
    ok: true,
    exitCode: 0,
    data: { dryRun: true, operation: 'setup' },
  })
})
