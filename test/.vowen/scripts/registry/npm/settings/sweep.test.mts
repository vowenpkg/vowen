import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as SweepModule from '../../../../../../.vowen/scripts/registry/npm/settings/sweep.mts'
import type { TrustedPublisherBinding } from '../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/collection.mts'

interface MockState {
  logs: string[]
  npmTrustCalls: string[][]
  npmTrustImpl?:
    | ((args: string[]) => Promise<{ code: number; stdout: string }>)
    | undefined
  runCaptureCalls: Array<{ args: string[]; cmd: string; cwd: string }>
  runCaptureImpl?:
    | ((
        cmd: string,
        args: string[],
        cwd: string,
      ) => Promise<{ code: number; stdout: string }>)
    | undefined
  scriptArgs: string[]
  setRepoRoot?: ((value: string) => void) | undefined
  trustListCalls: string[]
  trustListImpl?:
    | ((pkg: string) => Promise<TrustedPublisherBinding[]>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.registry.settings-sweep.test.mocks')
const mockState: MockState = {
  logs: [],
  npmTrustCalls: [],
  runCaptureCalls: [],
  scriptArgs: [],
  trustListCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SWEEP_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/registry/npm/settings/sweep.mts',
)
const SWEEP_URL = pathToFileURL(SWEEP_PATH).href
const JSON_FORMAT_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/json/format.mts'),
).href

const MOCK_SHARED_URL = 'mock:settings-sweep-shared?test=1'
const MOCK_TRUST_SWEEP_URL = 'mock:settings-sweep-trust-sweep?test=1'
const MOCK_SCRIPT_OUTPUT_URL = 'mock:settings-sweep-script-output?test=1'
const MOCK_PATHS_URL = 'mock:settings-sweep-paths?test=1'

const MOCK_SHARED_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.settings-sweep.test.mocks')]
export async function runCapture(cmd, args, cwd) {
  state.runCaptureCalls.push({ cmd, args: [...args], cwd })
  if (state.runCaptureImpl) {
    return await state.runCaptureImpl(cmd, args, cwd)
  }
  return { code: 0, stdout: '{}' }
}
`

const MOCK_TRUST_SWEEP_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.settings-sweep.test.mocks')]
export async function trustList(pkg) {
  state.trustListCalls.push(pkg)
  if (state.trustListImpl) {
    return await state.trustListImpl(pkg)
  }
  return []
}
export async function npmTrust(args) {
  state.npmTrustCalls.push([...args])
  if (state.npmTrustImpl) {
    return await state.npmTrustImpl(args)
  }
  return { code: 0, stdout: '' }
}
`

const MOCK_SCRIPT_OUTPUT_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.settings-sweep.test.mocks')]
export function getScriptArgs() {
  return [...state.scriptArgs]
}
export function getScriptLogger() {
  return {
    info(message) { state.logs.push(String(message)) },
    log(message) { state.logs.push(String(message)) },
    warn(message) { state.logs.push(String(message)) },
    error(message) { state.logs.push(String(message)) },
    fail(message) { state.logs.push(String(message)) },
  }
}
`

const MOCK_PATHS_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.settings-sweep.test.mocks')]
export let REPO_ROOT = ''
state.setRepoRoot = value => {
  REPO_ROOT = value
}
`

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_SHARED_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_SHARED_SOURCE,
      }
    }
    if (url === MOCK_TRUST_SWEEP_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_TRUST_SWEEP_SOURCE,
      }
    }
    if (url === MOCK_SCRIPT_OUTPUT_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_SCRIPT_OUTPUT_SOURCE,
      }
    }
    if (url === MOCK_PATHS_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_PATHS_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SWEEP_URL) {
      if (specifier === '../../shared.mts') {
        return { shortCircuit: true, url: MOCK_SHARED_URL }
      }
      if (specifier === './trust-sweep.mts') {
        return { shortCircuit: true, url: MOCK_TRUST_SWEEP_URL }
      }
      if (specifier === '../../../process/script-output.mts') {
        return { shortCircuit: true, url: MOCK_SCRIPT_OUTPUT_URL }
      }
      if (specifier === '../../../paths.mts') {
        return { shortCircuit: true, url: MOCK_PATHS_URL }
      }
      if (specifier === '../vowen-helpers.mts') {
        return { shortCircuit: true, url: JSON_FORMAT_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const sweep = (await import(SWEEP_URL)) as typeof SweepModule

test.after(() => {
  hooks.deregister()
})

function setupTest(t: test.TestContext, scriptArgs: string[] = []): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-settings-sweep-'))
  mockState.logs = []
  mockState.npmTrustCalls = []
  mockState.npmTrustImpl = undefined
  mockState.runCaptureCalls = []
  mockState.runCaptureImpl = undefined
  mockState.scriptArgs = [...scriptArgs]
  mockState.trustListCalls = []
  mockState.trustListImpl = undefined
  mockState.setRepoRoot?.(dir)
  t.after(() => {
    mockState.logs = []
    mockState.npmTrustCalls = []
    mockState.npmTrustImpl = undefined
    mockState.runCaptureCalls = []
    mockState.runCaptureImpl = undefined
    mockState.scriptArgs = []
    mockState.trustListCalls = []
    mockState.trustListImpl = undefined
    mockState.setRepoRoot?.('')
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

function makeBinding(
  overrides: Partial<TrustedPublisherBinding> = {},
): TrustedPublisherBinding {
  return {
    environmentName: 'npm-publish',
    id: 'pub-1',
    permissions: ['createPackage'],
    provider: 'github',
    repository: 'example-org/demo',
    workflowFilename: 'npm-publish.yml',
    ...overrides,
  }
}

function makeChange(
  pkg: string,
  overrides: {
    beforeEnv?: string | undefined
    afterEnv?: string | undefined
  } = {},
) {
  return {
    pkg,
    before: {
      environment:
        'beforeEnv' in overrides ? overrides.beforeEnv : 'npm-publish',
      file: 'npm-publish.yml',
      id: 'pub-1',
      permissions: ['createPackage'],
      repository: 'example-org/demo',
      type: 'github',
    },
    after: {
      environment: 'afterEnv' in overrides ? overrides.afterEnv : 'publish-npm',
      file: 'publish-npm.yml',
      id: 'pub-1',
      permissions: ['createStagedPackage'],
      repository: 'example-org/demo',
      type: 'github',
    },
  }
}

function writeVowenRepoConfig(root: string, content: unknown): void {
  const configPath = path.join(root, '.config/repo/vowen.json')
  mkdirSync(path.dirname(configPath), { recursive: true })
  writeFileSync(configPath, JSON.stringify(content), 'utf8')
}

function writeVowenReposFile(
  root: string,
  repos: Array<{ name: string; owner?: string }>,
): void {
  const reposPath = path.join(
    root,
    '.claude/skills/vowen/_shared/vowen-repos.json',
  )
  mkdirSync(path.dirname(reposPath), { recursive: true })
  writeFileSync(reposPath, JSON.stringify({ repos }), 'utf8')
}

function mockWorkflowGithub(
  workflowYaml: string,
  environmentResponse: unknown = {
    deployment_branch_policy: { protected_branches: true },
  },
): void {
  mockState.runCaptureImpl = async (_cmd, args) => {
    const endpoint = args[1] ?? ''
    if (endpoint.includes('/contents/.github/workflows/')) {
      return {
        code: 0,
        stdout: JSON.stringify({
          encoding: 'base64',
          content: Buffer.from(workflowYaml, 'utf8').toString('base64'),
        }),
      }
    }
    if (endpoint.includes('/environments/')) {
      return {
        code: 0,
        stdout: JSON.stringify(environmentResponse),
      }
    }
    return { code: 1, stdout: '' }
  }
}

test('readSweepDeclaredPackages reads valid lists and rejects malformed configs', t => {
  const dir = setupTest(t)

  assert.deepEqual(sweep.readSweepDeclaredPackages(dir), [])

  writeVowenRepoConfig(dir, ['not-an-object'])
  assert.throws(
    () => sweep.readSweepDeclaredPackages(dir),
    /Invalid release configuration/,
  )

  writeVowenRepoConfig(dir, { release: 'invalid' })
  assert.throws(
    () => sweep.readSweepDeclaredPackages(dir),
    /Invalid release configuration/,
  )

  writeVowenRepoConfig(dir, { release: {} })
  assert.deepEqual(sweep.readSweepDeclaredPackages(dir), [])

  writeVowenRepoConfig(dir, {})
  assert.deepEqual(sweep.readSweepDeclaredPackages(dir), [])

  writeVowenRepoConfig(dir, { release: { publishedPackages: 'bad' } })
  assert.throws(
    () => sweep.readSweepDeclaredPackages(dir),
    /Invalid published package list/,
  )

  writeVowenRepoConfig(dir, { release: { publishedPackages: ['ok', '  '] } })
  assert.throws(
    () => sweep.readSweepDeclaredPackages(dir),
    /Invalid published package list/,
  )

  writeVowenRepoConfig(dir, {
    release: { publishedPackages: ['pkg-b', 'pkg-a'] },
  })
  assert.deepEqual(sweep.readSweepDeclaredPackages(dir), ['pkg-b', 'pkg-a'])
})

test('collectRepoPackages combines declared, root subject, and workspace packages', t => {
  const dir = setupTest(t)

  const emptyRoot = path.join(dir, 'empty')
  mkdirSync(emptyRoot, { recursive: true })
  assert.deepEqual(sweep.collectRepoPackages(emptyRoot), [])

  const publicRoot = path.join(dir, 'public-repo')
  mkdirSync(publicRoot, { recursive: true })
  writeVowenRepoConfig(publicRoot, {
    release: { publishedPackages: ['z-declared', 'a-root'] },
  })
  writeFileSync(
    path.join(publicRoot, 'package.json'),
    JSON.stringify({ name: 'a-root', version: '1.0.0' }),
    'utf8',
  )
  assert.deepEqual(sweep.collectRepoPackages(publicRoot), [
    'a-root',
    'z-declared',
  ])

  const workspaceRoot = path.join(dir, 'workspace-repo')
  mkdirSync(path.join(workspaceRoot, 'packages/alpha'), { recursive: true })
  mkdirSync(path.join(workspaceRoot, 'packages/beta'), { recursive: true })
  writeFileSync(
    path.join(workspaceRoot, 'package.json'),
    JSON.stringify({ name: 'monorepo-root', private: true }),
    'utf8',
  )
  writeFileSync(
    path.join(workspaceRoot, 'pnpm-workspace.yaml'),
    'packages:\n  - packages/*\n',
    'utf8',
  )
  writeFileSync(
    path.join(workspaceRoot, 'packages/alpha/package.json'),
    JSON.stringify({ name: '@scope/alpha', version: '1.0.0' }),
    'utf8',
  )
  writeFileSync(
    path.join(workspaceRoot, 'packages/beta/package.json'),
    JSON.stringify({ name: '@scope/beta', version: '1.0.0' }),
    'utf8',
  )
  assert.deepEqual(sweep.collectRepoPackages(workspaceRoot), [
    '@scope/alpha',
    '@scope/beta',
  ])
})

test('collectVowenPackages collects sorted packages across member checkouts and fails on missing member', async t => {
  const dir = setupTest(t)
  const mainRepo = path.join(dir, 'vowen')
  const memberA = path.join(dir, 'member-a')
  const memberB = path.join(dir, 'member-b')
  mkdirSync(mainRepo, { recursive: true })
  mkdirSync(memberA, { recursive: true })
  mkdirSync(memberB, { recursive: true })

  writeFileSync(
    path.join(memberA, 'package.json'),
    JSON.stringify({ name: 'pkg-zeta', version: '1.0.0' }),
    'utf8',
  )
  writeVowenRepoConfig(memberB, {
    release: { publishedPackages: ['pkg-alpha', 'pkg-zeta'] },
  })
  writeVowenReposFile(mainRepo, [{ name: 'member-a' }, { name: 'member-b' }])

  assert.deepEqual(await sweep.collectVowenPackages(mainRepo), [
    'pkg-alpha',
    'pkg-zeta',
  ])

  writeVowenReposFile(mainRepo, [{ name: 'missing-member' }])
  await assert.rejects(
    () => sweep.collectVowenPackages(mainRepo),
    /Missing vowen checkout/,
  )
})

test('saveSweepState writes atomically with restricted permissions and cleans staging dir', async t => {
  const dir = setupTest(t)
  const statePath = path.join(dir, 'nested/state/sweep.json')
  const state: SweepModule.SettingsSweepState = {
    plan: {
      rule: 'publish-first',
      changes: [makeChange('pkg-a')],
    },
  }

  await sweep.saveSweepState(statePath, state)

  assert.equal(existsSync(statePath), true)
  const mode = statSync(statePath).mode & 0o777
  assert.equal(mode, 0o600)
  const saved = JSON.parse(readFileSync(statePath, 'utf8')) as {
    plan: { rule: string }
  }
  assert.equal(saved.plan.rule, 'publish-first')
})

test('readGithubJson parses successful output and fails on non-zero exit', async t => {
  setupTest(t)

  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: '{"ok":true}',
  })
  const data = await sweep.readGithubJson('repos/org/repo')
  assert.deepEqual(data, { ok: true })
  assert.deepEqual(mockState.runCaptureCalls[0]?.args, [
    'api',
    'repos/org/repo',
  ])

  mockState.runCaptureImpl = async () => ({
    code: 1,
    stdout: '',
  })
  await assert.rejects(
    () => sweep.readGithubJson('repos/org/repo'),
    /GitHub settings read failed/,
  )
})

test('workflowJobUsesEnvironment matches literal strings, objects, and expressions', () => {
  assert.equal(sweep.workflowJobUsesEnvironment(null, 'publish-npm'), false)
  assert.equal(sweep.workflowJobUsesEnvironment('bad', 'publish-npm'), false)
  assert.equal(
    sweep.workflowJobUsesEnvironment(
      { environment: 'publish-npm' },
      'publish-npm',
    ),
    true,
  )
  assert.equal(
    sweep.workflowJobUsesEnvironment(
      { environment: 'other-env' },
      'publish-npm',
    ),
    false,
  )
  assert.equal(
    sweep.workflowJobUsesEnvironment(
      { environment: { name: 'publish-npm' } },
      'publish-npm',
    ),
    true,
  )
  assert.equal(
    sweep.workflowJobUsesEnvironment(
      { environment: { name: "${{ inputs.dry ? 'dry' : 'publish-npm' }}" } },
      'publish-npm',
    ),
    true,
  )
  assert.equal(
    sweep.workflowJobUsesEnvironment(
      { environment: { name: '${{ inputs.env || "publish-npm" }}' } },
      'publish-npm',
    ),
    true,
  )
  assert.equal(
    sweep.workflowJobUsesEnvironment({ environment: 123 }, 'publish-npm'),
    false,
  )
})

test('verifyPublisherEnvironment enforces branch policy restrictions', async t => {
  setupTest(t)

  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify({
      deployment_branch_policy: { protected_branches: true },
    }),
  })
  await sweep.verifyPublisherEnvironment('example-org/demo', 'publish npm')
  assert.equal(
    mockState.runCaptureCalls[0]?.args[1],
    'repos/example-org/demo/environments/publish%20npm',
  )

  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify({
      deployment_branch_policy: { custom_branch_policies: true },
    }),
  })
  await sweep.verifyPublisherEnvironment('example-org/demo', 'publish-npm')

  for (const payload of [
    null,
    {},
    { deployment_branch_policy: 'bad' },
    {
      deployment_branch_policy: {
        protected_branches: false,
        custom_branch_policies: false,
      },
    },
  ]) {
    mockState.runCaptureImpl = async () => ({
      code: 0,
      stdout: JSON.stringify(payload),
    })
    await assert.rejects(
      () => sweep.verifyPublisherEnvironment('example-org/demo', 'publish-npm'),
      /Publish environment is unrestricted/,
    )
  }
})

test('verifyPublisherWorkflow validates workflow slugs, payload, jobs, and environment', async t => {
  setupTest(t)

  await assert.rejects(
    () =>
      sweep.verifyPublisherWorkflow({
        repository: 'invalid',
        file: 'publish-npm.yml',
      }),
    /Invalid workflow reference/,
  )
  await assert.rejects(
    () =>
      sweep.verifyPublisherWorkflow({
        repository: undefined,
        file: 'publish-npm.yml',
      }),
    /Invalid workflow reference/,
  )
  await assert.rejects(
    () =>
      sweep.verifyPublisherWorkflow({
        repository: 'example-org/demo',
        file: '../evil.yml',
      }),
    /Invalid workflow reference/,
  )
  await assert.rejects(
    () =>
      sweep.verifyPublisherWorkflow({
        repository: 'example-org/demo',
        file: undefined,
      }),
    /Invalid workflow reference/,
  )

  for (const response of [
    'not-object',
    { encoding: 'utf8', content: 'abc' },
    { encoding: 'base64', content: 123 },
    { encoding: 'base64', content: '' },
  ]) {
    mockState.runCaptureImpl = async () => ({
      code: 0,
      stdout: JSON.stringify(response),
    })
    await assert.rejects(
      () =>
        sweep.verifyPublisherWorkflow({
          repository: 'example-org/demo',
          file: 'publish-npm.yml',
        }),
      /Missing published workflow/,
    )
  }

  mockWorkflowGithub('name: Publish\n')
  await assert.rejects(
    () =>
      sweep.verifyPublisherWorkflow({
        repository: 'example-org/demo',
        file: 'publish-npm.yml',
      }),
    /Invalid published workflow/,
  )

  mockState.runCaptureCalls = []
  mockWorkflowGithub('jobs:\n  publish:\n    runs-on: ubuntu-latest\n')
  await sweep.verifyPublisherWorkflow({
    repository: 'example-org/demo',
    file: 'publish-npm.yaml',
  })
  assert.equal(mockState.runCaptureCalls.length, 1)

  await assert.rejects(
    () =>
      sweep.verifyPublisherWorkflow({
        repository: 'example-org/demo',
        file: 'publish-npm.yml',
        environment: 'publish-npm',
      }),
    /Workflow environment differs/,
  )

  mockWorkflowGithub(
    'jobs:\n  publish:\n    environment: publish-npm\n    runs-on: ubuntu-latest\n',
  )
  await sweep.verifyPublisherWorkflow({
    repository: 'example-org/demo',
    file: 'publish-npm.yml',
    environment: 'publish-npm',
  })
  assert.equal(
    mockState.runCaptureCalls.some(call =>
      call.args[1]?.includes('/environments/publish-npm'),
    ),
    true,
  )
})

test('parseSettingsSweepArgs validates migration and --state requirements', () => {
  assert.deepEqual(sweep.parseSettingsSweepArgs(['pkg-a']), {
    apply: false,
    filename: undefined,
    vowen: false,
    migration: 'publish-first',
    packages: ['pkg-a'],
  })

  const parsed = sweep.parseSettingsSweepArgs([
    '--fix',
    '--state',
    'tmp/state.json',
    '--vowen',
    '--migration',
    'publish-first',
    'pkg-a',
    'pkg-b',
  ])
  assert.deepEqual(parsed, {
    apply: true,
    filename: path.resolve('tmp/state.json'),
    vowen: true,
    migration: 'publish-first',
    packages: ['pkg-a', 'pkg-b'],
  })

  assert.throws(
    () => sweep.parseSettingsSweepArgs(['--migration', 'unknown', 'pkg-a']),
    /Unknown npm settings migration/,
  )
  assert.throws(
    () => sweep.parseSettingsSweepArgs(['--fix', 'pkg-a']),
    /Missing migration state path/,
  )
})

test('validateSweepCheckpoint and readSweepState validate persisted state files', async t => {
  const dir = setupTest(t)
  const file = path.join(dir, 'state.json')

  assert.doesNotThrow(() => sweep.validateSweepCheckpoint(undefined, file))
  assert.doesNotThrow(() =>
    sweep.validateSweepCheckpoint(
      {
        migrationId: 'npm-settings/publish-first',
        revision: 'rev-1',
        completed: ['pkg-a'],
        active: 'pkg-b',
      },
      file,
    ),
  )

  for (const badCheckpoint of [
    'bad',
    { revision: 'r', completed: [] },
    { migrationId: 'm', completed: [] },
    { migrationId: 'm', revision: 'r', completed: 'nope' },
    { migrationId: 'm', revision: 'r', completed: [123] },
    { migrationId: 'm', revision: 'r', completed: [], active: 42 },
  ]) {
    assert.throws(
      () => sweep.validateSweepCheckpoint(badCheckpoint, file),
      /Invalid migration checkpoint/,
    )
  }

  for (const badState of [
    null,
    { plan: 'bad' },
    { plan: { rule: 123, changes: [] } },
    { plan: { rule: 'publish-first', changes: 'bad' } },
  ]) {
    writeFileSync(file, JSON.stringify(badState), 'utf8')
    await assert.rejects(
      () => sweep.readSweepState(file),
      /Invalid migration state/,
    )
  }

  for (const badChange of [
    null,
    { pkg: '  ', before: {}, after: {} },
    { pkg: 'pkg-a', before: 'bad', after: {} },
    { pkg: 'pkg-a', before: {}, after: 'bad' },
  ]) {
    writeFileSync(
      file,
      JSON.stringify({
        plan: { rule: 'publish-first', changes: [badChange] },
      }),
      'utf8',
    )
    await assert.rejects(
      () => sweep.readSweepState(file),
      /Invalid migration change/,
    )
  }

  const validState: SweepModule.SettingsSweepState = {
    plan: {
      rule: 'publish-first',
      changes: [makeChange('pkg-a')],
    },
    checkpoint: {
      migrationId: 'npm-settings/publish-first',
      revision: 'abc',
      completed: [],
    },
  }
  await sweep.saveSweepState(file, validState)
  const loaded = await sweep.readSweepState(file)
  assert.equal(loaded.plan.rule, 'publish-first')
  assert.equal(loaded.plan.changes[0]?.pkg, 'pkg-a')
})

test('prepareSweepState handles saved resume, vowen discovery, and error branches', async t => {
  const dir = setupTest(t)
  const stateFile = path.join(dir, 'saved.json')
  await sweep.saveSweepState(stateFile, {
    plan: {
      rule: 'publish-first',
      changes: [makeChange('pkg-a')],
    },
  })

  const resumed = await sweep.prepareSweepState({
    apply: true,
    filename: stateFile,
    vowen: false,
    migration: 'publish-first',
    packages: [],
  })
  assert.equal(resumed.plan.changes[0]?.pkg, 'pkg-a')

  await assert.rejects(
    () =>
      sweep.prepareSweepState({
        apply: true,
        filename: stateFile,
        vowen: false,
        migration: 'publish-first',
        packages: ['extra'],
      }),
    /Saved migration selection differs/,
  )
  await assert.rejects(
    () =>
      sweep.prepareSweepState({
        apply: true,
        filename: stateFile,
        vowen: true,
        migration: 'publish-first',
        packages: [],
      }),
    /Saved migration selection differs/,
  )
  await assert.rejects(
    () =>
      sweep.prepareSweepState({
        apply: true,
        filename: stateFile,
        vowen: false,
        migration: 'other-rule',
        packages: [],
      }),
    /Saved migration selection differs/,
  )

  await assert.rejects(
    () =>
      sweep.prepareSweepState({
        apply: false,
        filename: undefined,
        vowen: false,
        migration: 'publish-first',
        packages: [],
      }),
    /Missing package selection/,
  )

  await assert.rejects(
    () =>
      sweep.prepareSweepState({
        apply: false,
        filename: undefined,
        vowen: false,
        migration: 'unknown-rule',
        packages: ['pkg-a'],
      }),
    /Missing settings migration rule/,
  )

  const vowenRoot = path.join(dir, 'vowen')
  const memberRoot = path.join(dir, 'member-pkg')
  mkdirSync(vowenRoot, { recursive: true })
  mkdirSync(memberRoot, { recursive: true })
  writeFileSync(
    path.join(memberRoot, 'package.json'),
    JSON.stringify({ name: 'pkg-vowen', version: '1.0.0' }),
    'utf8',
  )
  writeVowenReposFile(vowenRoot, [{ name: 'member-pkg' }])
  mockState.setRepoRoot?.(vowenRoot)

  mockState.trustListImpl = async () => [makeBinding()]
  const planned = await sweep.prepareSweepState({
    apply: false,
    filename: path.join(dir, 'not-yet-created.json'),
    vowen: true,
    migration: 'publish-first',
    packages: [],
  })
  assert.equal(planned.plan.changes.length, 1)
  assert.equal(planned.plan.changes[0]?.pkg, 'pkg-vowen')
  assert.deepEqual(mockState.trustListCalls, ['pkg-vowen'])
})

test('executeSettingsSweep audits read-only, applies updates with checkpoints, and rejects unknown saved rule', async t => {
  const dir = setupTest(t)

  const badRuleFile = path.join(dir, 'bad-rule.json')
  await sweep.saveSweepState(badRuleFile, {
    plan: {
      rule: 'unknown-rule',
      changes: [makeChange('pkg-a')],
    },
  })
  await assert.rejects(
    () =>
      sweep.executeSettingsSweep({
        apply: false,
        filename: badRuleFile,
        vowen: false,
        migration: 'unknown-rule',
        packages: [],
      }),
    /Missing settings migration rule/,
  )

  const stateNoEnv = path.join(dir, 'no-env.json')
  await sweep.saveSweepState(stateNoEnv, {
    plan: {
      rule: 'publish-first',
      changes: [
        makeChange('pkg-no-env', {
          beforeEnv: undefined,
          afterEnv: undefined,
        }),
      ],
    },
  })
  mockState.trustListImpl = async () => [
    makeBinding({ environmentName: undefined }),
  ]
  const auditResult = await sweep.executeSettingsSweep({
    apply: false,
    filename: undefined,
    vowen: false,
    migration: 'publish-first',
    packages: ['pkg-no-env'],
  })
  assert.equal(auditResult.exitCode, 0)
  assert.equal(mockState.npmTrustCalls.length, 0)
  assert.deepEqual(auditResult.data, {
    migration: 'npm-settings/publish-first',
    revision: (auditResult.data as { revision: string }).revision,
    changes: [
      {
        __proto__: null,
        pkg: 'pkg-no-env',
        before: {
          environment: undefined,
          file: 'npm-publish.yml',
          id: 'pub-1',
          permissions: ['createPackage'],
          repository: 'example-org/demo',
          type: 'github',
        },
        after: {
          environment: undefined,
          file: 'publish-npm.yml',
          id: 'pub-1',
          permissions: ['createStagedPackage'],
          repository: 'example-org/demo',
          type: 'github',
        },
        status: 'pending',
      },
    ],
    completed: 0,
    pending: 1,
  })
  assert.ok(mockState.logs.some(line => line.includes('(none) →')))
  assert.ok(mockState.logs.some(line => line.includes('(read-only)')))

  mockState.logs = []
  const bindingsByPkg = new Map<string, TrustedPublisherBinding[]>([
    ['pkg-a', [makeBinding({ id: 'old-a' })]],
    [
      'pkg-b',
      [
        makeBinding({
          id: 'new-b',
          environmentName: 'publish-npm',
          workflowFilename: 'publish-npm.yml',
          permissions: ['createStagedPackage'],
        }),
      ],
    ],
  ])
  mockState.trustListImpl = async pkg => bindingsByPkg.get(pkg) ?? []
  mockState.npmTrustImpl = async args => {
    if (args[0] === 'github') {
      const pkg = args[1]!
      const current = bindingsByPkg.get(pkg) ?? []
      bindingsByPkg.set(pkg, [
        ...current,
        makeBinding({
          id: 'new-a',
          environmentName: 'publish-npm',
          workflowFilename: 'publish-npm.yml',
          permissions: ['createStagedPackage'],
        }),
      ])
    } else if (args[0] === 'revoke') {
      const pkg = args[1]!
      const id = args[2]!.replace('--id=', '')
      const current = bindingsByPkg.get(pkg) ?? []
      bindingsByPkg.set(
        pkg,
        current.filter(entry => entry.id !== id),
      )
    }
    return { code: 0, stdout: '' }
  }
  mockWorkflowGithub(
    'jobs:\n  publish:\n    environment: publish-npm\n    runs-on: ubuntu-latest\n',
  )

  const applyStateFile = path.join(dir, 'apply-state.json')
  const applyResult = await sweep.executeSettingsSweep({
    apply: true,
    filename: applyStateFile,
    vowen: false,
    migration: 'publish-first',
    packages: ['pkg-a', 'pkg-b'],
  })
  assert.equal(applyResult.exitCode, 0)
  assert.equal(existsSync(applyStateFile), true)
  const applyData = applyResult.data as {
    completed: number
    pending: number
    changes: Array<{ pkg: string; status: string }>
  }
  assert.equal(applyData.completed, 1)
  assert.equal(applyData.pending, 0)
  assert.deepEqual(
    applyData.changes.map(entry => ({ pkg: entry.pkg, status: entry.status })),
    [{ pkg: 'pkg-a', status: 'complete' }],
  )
  assert.equal(
    mockState.logs.some(line => line.includes('(read-only)')),
    false,
  )
  assert.ok(
    mockState.logs.some(line =>
      line.includes('npm settings sweep: 1 verified, 0 pending.'),
    ),
  )

  mockState.logs = []
  const savedAuditResult = await sweep.executeSettingsSweep({
    apply: false,
    filename: applyStateFile,
    vowen: false,
    migration: 'publish-first',
    packages: [],
  })
  assert.equal((savedAuditResult.data as { completed: number }).completed, 1)
})

test('withSweepStateLock serializes access and removes lock on error', async t => {
  const dir = setupTest(t)
  const target = path.join(dir, 'nested/state.json')
  const lockPath = `${target}.lock`

  await sweep.withSweepStateLock(target, async () => {
    assert.equal(existsSync(lockPath), true)
    await assert.rejects(
      () => sweep.withSweepStateLock(target, async () => 'unreachable'),
      (error: NodeJS.ErrnoException) => error.code === 'EEXIST',
    )
  })
  assert.equal(existsSync(lockPath), false)

  await assert.rejects(
    () =>
      sweep.withSweepStateLock(target, async () => {
        throw new Error('boom')
      }),
    /boom/,
  )
  assert.equal(existsSync(lockPath), false)
})

test('main runs read-only without lock and --fix with lock', async t => {
  const dir = setupTest(t, ['pkg-a'])
  mockState.trustListImpl = async () => [makeBinding()]

  const readOnlyResult = await sweep.main()
  assert.equal(readOnlyResult.exitCode, 0)
  assert.equal(mockState.npmTrustCalls.length, 0)

  const stateFile = path.join(dir, 'main-state.json')
  mockState.scriptArgs = ['--fix', '--state', stateFile, 'pkg-a']
  const bindings = [makeBinding({ id: 'old-1' })]
  mockState.trustListImpl = async () => [...bindings]
  mockState.npmTrustImpl = async args => {
    if (args[0] === 'github') {
      bindings.push(
        makeBinding({
          id: 'new-1',
          environmentName: 'publish-npm',
          workflowFilename: 'publish-npm.yml',
          permissions: ['createStagedPackage'],
        }),
      )
    } else if (args[0] === 'revoke') {
      bindings.shift()
    }
    return { code: 0, stdout: '' }
  }
  mockWorkflowGithub(
    'jobs:\n  publish:\n    environment: publish-npm\n    runs-on: ubuntu-latest\n',
  )

  const fixResult = await sweep.main()
  assert.equal(fixResult.exitCode, 0)
  assert.equal(existsSync(stateFile), true)
  assert.equal(existsSync(`${stateFile}.lock`), false)
})

test('CLI entrypoint executes runMain when invoked directly', t => {
  const dir = setupTest(t)
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const targetUrl = ${JSON.stringify(SWEEP_URL)}
const jsonFormatUrl = ${JSON.stringify(JSON_FORMAT_URL)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      if (specifier === './trust-sweep.mts') {
        return { shortCircuit: true, url: 'mock:cli-trust-sweep' }
      }
      if (specifier === '../vowen-helpers.mts') {
        return { shortCircuit: true, url: jsonFormatUrl }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:cli-trust-sweep') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export async function trustList() {
            return [{
              environmentName: 'npm-publish',
              id: 'pub-1',
              permissions: ['createPackage'],
              provider: 'github',
              repository: 'example-org/demo',
              workflowFilename: 'npm-publish.yml',
            }]
          }
          export async function npmTrust() {
            return { code: 0, stdout: '' }
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
    'utf8',
  )

  const describeRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SWEEP_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0)
  assert.match(describeRes.stdout, /audits npm registry settings/)

  const runRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SWEEP_PATH, 'pkg-cli', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(runRes.status, 0)
  const output = JSON.parse(runRes.stdout) as {
    data: { pending: number; migration: string }
  }
  assert.equal(output.data.migration, 'npm-settings/publish-first')
  assert.equal(output.data.pending, 1)
})
