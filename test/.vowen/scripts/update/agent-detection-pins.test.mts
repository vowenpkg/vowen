import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as AgentDetectionPinsModule from '../../../../.vowen/scripts/update/agent-detection-pins.mts'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface SpawnResponse {
  code: number | null
  signal: NodeJS.Signals | null
  stderr: string
  stdout: string
}

interface MockState {
  repoRoot: string
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<SpawnResponse>
}

const MOCK_KEY = Symbol.for('vowen.test.agentDetectionPinsMocks')
const SHA_STD_OLD = '1111111111111111111111111111111111111111'
const SHA_STD_NEW = '2222222222222222222222222222222222222222'
const SHA_VERCEL_OLD = '3333333333333333333333333333333333333333'
const SHA_VERCEL_NEW = '4444444444444444444444444444444444444444'

const mockState: MockState = {
  repoRoot: '',
  spawnCalls: [],
  spawnHandler: async () => ({
    code: 0,
    signal: null,
    stderr: '',
    stdout: '',
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const MODULE_PATH = path.join(SCRIPTS_DIR, 'update/agent-detection-pins.mts')
const MODULE_URL = pathToFileURL(MODULE_PATH).href
const MOCK_SPAWN_URL = 'mock:agent-detection-pins-spawn?test=1'
const MOCK_PATHS_URL = 'mock:agent-detection-pins-paths?test=1'

const WRAPPER_SOURCES = new Map<string, string>([
  [
    MOCK_SPAWN_URL,
    `
const state = globalThis[Symbol.for('vowen.test.agentDetectionPinsMocks')]
export function spawn(command, args = [], options = {}) {
  state.spawnCalls.push({ command, args, options })
  return state.spawnHandler(command, args, options)
}
`,
  ],
  [
    MOCK_PATHS_URL,
    `
const state = globalThis[Symbol.for('vowen.test.agentDetectionPinsMocks')]
export let REPO_ROOT = state.repoRoot
state.setRepoRoot = dir => {
  state.repoRoot = dir
  REPO_ROOT = dir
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
    if (context.parentURL === MODULE_URL) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: MOCK_SPAWN_URL }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: MOCK_PATHS_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { SCRIPT_META, parseNpmPin, updatePins } = (await import(
  MODULE_URL
)) as typeof AgentDetectionPinsModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function setupTempRepo(t: test.TestContext, gitmodulesContent: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-detection-pins-'))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
    mockState.spawnCalls.length = 0
    mockState.spawnHandler = async () => ({
      code: 0,
      signal: null,
      stderr: '',
      stdout: '',
    })
  })
  writeFileSync(path.join(dir, '.gitmodules'), gitmodulesContent, 'utf8')
  const setRepoRoot = (
    mockState as MockState & { setRepoRoot?: (dir: string) => void }
  ).setRepoRoot
  setRepoRoot?.(dir)
  mockState.spawnCalls.length = 0
  return dir
}

function renderSubmoduleBlock(spec: {
  branch: string
  cone: string
  header: string
  name: string
  owner: string
  path: string
  ref: string
}): string[] {
  const lines = [spec.header, `[submodule "${spec.name}"]`]
  if (spec.ref) {
    lines.push(`\tref = ${spec.ref}`)
  }
  lines.push(`\tpath = ${spec.path}`)
  if (spec.owner) {
    lines.push(`\turl = https://github.com/${spec.owner}.git`)
  }
  if (spec.branch) {
    lines.push(`\tbranch = ${spec.branch}`)
  }
  if (spec.cone) {
    lines.push(`\tsparse-checkout = ${spec.cone}`)
  }
  return lines
}

function makeGitmodules(
  overrides: Partial<{
    stdCone: string
    stdOwner: string
    stdRef: string
  }> = {},
): string {
  return [
    ...renderSubmoduleBlock({
      branch: 'v3.10.0',
      cone: overrides.stdCone ?? 'src/ test/ package.json',
      header: '# std-env-v3.10.0 (2025-01-01) sha256:0000',
      name: 'unjs--std-env',
      owner: overrides.stdOwner ?? 'unjs/std-env',
      path: 'upstream/unjs--std-env',
      ref: overrides.stdRef ?? SHA_STD_OLD,
    }),
    ...renderSubmoduleBlock({
      branch: 'main',
      cone: 'packages/detect-agent/',
      header: '# vercel-detect-agent-v1.0.0 (2025-01-01) sha256:0000',
      name: 'vercel--vercel-detect-agent',
      owner: 'vercel/vercel',
      path: 'upstream/vercel--vercel-detect-agent',
      ref: SHA_VERCEL_OLD,
    }),
    '',
  ].join('\n')
}

function mockFetch(
  t: test.TestContext,
  handler: (url: string, init?: RequestInit) => Promise<Response>,
): void {
  t.mock.method(globalThis, 'fetch', (input: unknown, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input)
    return handler(url, init)
  })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
    status,
  })
}

test('parseNpmPin accepts valid semver metadata and rejects invalid inputs', () => {
  assert.deepEqual(parseNpmPin({ version: '1.2.3' }), { version: '1.2.3' })
  assert.deepEqual(parseNpmPin({ version: '1.2.3-beta.1' }), {
    version: '1.2.3-beta.1',
  })

  for (const invalid of [
    null,
    undefined,
    '1.2.3',
    42,
    {},
    { version: 123 },
    { version: 'v1.2.3' },
    { version: '1.2' },
    { version: '1.2.3+build' },
  ]) {
    assert.throws(
      () => parseNpmPin(invalid),
      /npm metadata must contain a valid version/,
    )
  }
})

test('SCRIPT_META exposes describe and help metadata', () => {
  assert.match(SCRIPT_META.describe, /std-env/)
  assert.match(SCRIPT_META.help, /agent-detection-pins\.mts/)
})

test('updatePins reports current when refs, labels, and branches match', async t => {
  setupTempRepo(t, makeGitmodules())

  mockFetch(t, async url => {
    if (url === 'https://registry.npmjs.org/std-env/latest') {
      return jsonResponse({ version: '3.10.0' })
    }
    if (url === 'https://registry.npmjs.org/@vercel%2Fdetect-agent/latest') {
      return jsonResponse({ version: '1.0.0' })
    }
    if (url.startsWith('https://api.github.com/repos/vercel/vercel/commits?')) {
      return jsonResponse([{ sha: SHA_VERCEL_OLD }])
    }
    if (
      url ===
      `https://raw.githubusercontent.com/vercel/vercel/${SHA_VERCEL_OLD}/packages/detect-agent/package.json`
    ) {
      return jsonResponse({ version: '1.0.0' })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })

  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stderr: '',
    stdout: [
      `${SHA_STD_NEW}\trefs/tags/v3.10.0`,
      `${SHA_STD_OLD}\trefs/tags/v3.10.0^{}`,
    ].join('\n'),
  })

  const updates = await updatePins()
  assert.deepEqual(updates, [
    'std-env@3.10.0: current',
    '@vercel/detect-agent@1.0.0: current',
  ])
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]?.command, 'git')
})

test('updatePins previews updates without apply and applies updates when apply=true', async t => {
  const dir = setupTempRepo(t, makeGitmodules())

  mockFetch(t, async url => {
    if (url === 'https://registry.npmjs.org/std-env/latest') {
      return jsonResponse({ version: '3.11.0' })
    }
    if (url === 'https://registry.npmjs.org/@vercel%2Fdetect-agent/latest') {
      return jsonResponse({ version: '1.1.0' })
    }
    if (url.startsWith('https://api.github.com/repos/vercel/vercel/commits?')) {
      return jsonResponse([
        null,
        { sha: 'not-a-sha' },
        { sha: SHA_STD_NEW },
        { sha: SHA_VERCEL_OLD },
        { sha: SHA_VERCEL_NEW },
      ])
    }
    if (
      url ===
      `https://raw.githubusercontent.com/vercel/vercel/${SHA_STD_NEW}/packages/detect-agent/package.json`
    ) {
      return new Response('not found', { status: 404 })
    }
    if (
      url ===
      `https://raw.githubusercontent.com/vercel/vercel/${SHA_VERCEL_OLD}/packages/detect-agent/package.json`
    ) {
      return jsonResponse({ version: '1.0.0' })
    }
    if (
      url ===
      `https://raw.githubusercontent.com/vercel/vercel/${SHA_VERCEL_NEW}/packages/detect-agent/package.json`
    ) {
      return jsonResponse({ version: '1.1.0' })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })

  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stderr: '',
    stdout: `${SHA_STD_NEW}\trefs/tags/v3.11.0\n`,
  })

  const preview = await updatePins({ apply: false })
  assert.deepEqual(preview, [
    `std-env@3.11.0: ${SHA_STD_OLD.slice(0, 12)} → ${SHA_STD_NEW.slice(0, 12)}`,
    `@vercel/detect-agent@1.1.0: ${SHA_VERCEL_OLD.slice(0, 12)} → ${SHA_VERCEL_NEW.slice(0, 12)}`,
  ])
  assert.equal(mockState.spawnCalls.length, 1)

  mockState.spawnCalls.length = 0
  const applied = await updatePins({ apply: true })
  assert.deepEqual(applied, preview)
  assert.equal(mockState.spawnCalls.length, 4)
  assert.deepEqual(mockState.spawnCalls[1], {
    args: [
      '.vowen/scripts/gitmodules/hash.mts',
      '--set',
      'upstream/unjs--std-env',
      SHA_STD_NEW,
      '--label',
      'std-env-v3.11.0',
    ],
    command: process.execPath,
    options: { cwd: dir, stdio: 'inherit', throws: false },
  })
  assert.deepEqual(mockState.spawnCalls[2], {
    args: [
      '-C',
      dir,
      'config',
      '-f',
      '.gitmodules',
      'submodule.unjs--std-env.branch',
      'v3.11.0',
    ],
    command: 'git',
    options: { stdio: 'pipe', throws: false },
  })
  assert.deepEqual(mockState.spawnCalls[3], {
    args: [
      '.vowen/scripts/gitmodules/hash.mts',
      '--set',
      'upstream/vercel--vercel-detect-agent',
      SHA_VERCEL_NEW,
      '--label',
      'vercel-detect-agent-v1.1.0',
    ],
    command: process.execPath,
    options: { cwd: dir, stdio: 'inherit', throws: false },
  })
})

test('updatePins surfaces npm, git ls-remote, and GitHub resolution errors', async t => {
  setupTempRepo(t, makeGitmodules())

  mockFetch(t, async () => new Response('boom', { status: 503 }))
  await assert.rejects(
    () => updatePins(),
    /npm registry returned HTTP 503 for std-env/,
  )

  mockFetch(t, async () => jsonResponse({ version: '3.10.0' }))
  mockState.spawnHandler = async () => ({
    code: 128,
    signal: null,
    stderr: 'fatal: network error',
    stdout: '',
  })
  await assert.rejects(
    () => updatePins(),
    /could not resolve v3\.10\.0 in https:\/\/github\.com\/unjs\/std-env\.git: fatal: network error/,
  )

  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stderr: '',
    stdout: 'not-a-sha\trefs/tags/v3.10.0\n',
  })
  await assert.rejects(
    () => updatePins(),
    /release tag v3\.10\.0 not found in https:\/\/github\.com\/unjs\/std-env\.git/,
  )

  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stderr: '',
    stdout: `${SHA_STD_OLD}\trefs/tags/v3.10.0\n`,
  })
  mockFetch(t, async url => {
    if (url.startsWith('https://registry.npmjs.org/std-env/')) {
      return jsonResponse({ version: '3.10.0' })
    }
    if (url.startsWith('https://registry.npmjs.org/@vercel')) {
      return jsonResponse({ version: '1.0.0' })
    }
    return new Response('rate limited', { status: 403 })
  })
  await assert.rejects(
    () => updatePins(),
    /GitHub API returned HTTP 403 while resolving packages\/detect-agent\/package\.json/,
  )

  mockFetch(t, async url => {
    if (url.startsWith('https://registry.npmjs.org/std-env/')) {
      return jsonResponse({ version: '3.10.0' })
    }
    if (url.startsWith('https://registry.npmjs.org/@vercel')) {
      return jsonResponse({ version: '1.0.0' })
    }
    return jsonResponse({ message: 'not an array' })
  })
  await assert.rejects(
    () => updatePins(),
    /GitHub returned invalid commit history for packages\/detect-agent\/package\.json/,
  )

  mockFetch(t, async url => {
    if (url.startsWith('https://registry.npmjs.org/std-env/')) {
      return jsonResponse({ version: '3.10.0' })
    }
    if (url.startsWith('https://registry.npmjs.org/@vercel')) {
      return jsonResponse({ version: '1.0.0' })
    }
    return jsonResponse([])
  })
  await assert.rejects(
    () => updatePins(),
    /no packages\/detect-agent\/package\.json commit found for published version 1\.0\.0/,
  )
})

test('updatePins validates .gitmodules block completeness, ownerRepo, sparse-checkout, and apply failures', async t => {
  mockFetch(t, async url => {
    if (url.startsWith('https://registry.npmjs.org/std-env/')) {
      return jsonResponse({ version: '3.11.0' })
    }
    return jsonResponse({ version: '1.0.0' })
  })
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stderr: '',
    stdout: `${SHA_STD_NEW}\trefs/tags/v3.11.0\n`,
  })

  setupTempRepo(t, makeGitmodules({ stdRef: '' }))
  await assert.rejects(
    () => updatePins(),
    /missing complete \.gitmodules pin for upstream\/unjs--std-env/,
  )

  setupTempRepo(t, makeGitmodules({ stdOwner: 'other/std-env' }))
  await assert.rejects(
    () => updatePins(),
    /upstream\/unjs--std-env must refer to unjs\/std-env/,
  )

  setupTempRepo(t, makeGitmodules({ stdCone: 'src/' }))
  await assert.rejects(
    () => updatePins(),
    /upstream\/unjs--std-env sparse-checkout must be: src\/ test\/ package\.json/,
  )

  setupTempRepo(t, makeGitmodules())
  mockState.spawnHandler = async command => {
    if (command === 'git') {
      return {
        code: 0,
        signal: null,
        stderr: '',
        stdout: `${SHA_STD_NEW}\trefs/tags/v3.11.0\n`,
      }
    }
    return { code: 1, signal: null, stderr: 'hash fail', stdout: '' }
  }
  await assert.rejects(
    () => updatePins({ apply: true }),
    /failed to update std-env pin/,
  )

  setupTempRepo(t, makeGitmodules())
  mockState.spawnHandler = async (command, args) => {
    if (command === 'git' && args[0] === 'ls-remote') {
      return {
        code: 0,
        signal: null,
        stderr: '',
        stdout: `${SHA_STD_NEW}\trefs/tags/v3.11.0\n`,
      }
    }
    if (command === 'git' && args.includes('config')) {
      return { code: 1, signal: null, stderr: 'config fail', stdout: '' }
    }
    return { code: 0, signal: null, stderr: '', stdout: '' }
  }
  await assert.rejects(
    () => updatePins({ apply: true }),
    /failed to set upstream\/unjs--std-env release branch to v3\.11\.0/,
  )
})

test('CLI entrypoint handles --describe, --help, unknown flags, check exit codes, and --apply', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-detection-pins-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  writeFileSync(path.join(dir, '.gitmodules'), makeGitmodules(), 'utf8')

  const describeRun = spawnSync(
    process.execPath,
    [MODULE_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'agent-detection-pins.mts')
  assert.match(manifest.description, /std-env/)

  const helpRun = spawnSync(process.execPath, [MODULE_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /agent-detection-pins\.mts/)

  const pathsMockPath = path.join(dir, 'paths-mock.mjs')
  const spawnMockPath = path.join(dir, 'spawn-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    pathsMockPath,
    `export const REPO_ROOT = ${JSON.stringify(dir)}\n`,
    'utf8',
  )
  writeFileSync(
    spawnMockPath,
    `export async function spawn(command, args = []) {
  if (command === 'git' && args[0] === 'ls-remote') {
    const sha = process.env.MOCK_STD_SHA
    return { code: 0, signal: null, stdout: sha + '\\trefs/tags/v' + process.env.MOCK_STD_VER + '\\n', stderr: '' }
  }
  return { code: 0, signal: null, stdout: '', stderr: '' }
}
`,
    'utf8',
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(MODULE_URL)}
const pathsUrl = ${JSON.stringify(pathToFileURL(pathsMockPath).href)}
const spawnUrl = ${JSON.stringify(pathToFileURL(spawnMockPath).href)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: pathsUrl }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: spawnUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})
globalThis.fetch = async url => {
  const stdVer = process.env.MOCK_STD_VER
  const vercelVer = process.env.MOCK_VERCEL_VER
  const vercelSha = process.env.MOCK_VERCEL_SHA
  const json = data => new Response(JSON.stringify(data), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
  if (url === 'https://registry.npmjs.org/std-env/latest') {
    return json({ version: stdVer })
  }
  if (url === 'https://registry.npmjs.org/@vercel%2Fdetect-agent/latest') {
    return json({ version: vercelVer })
  }
  if (String(url).startsWith('https://api.github.com/repos/vercel/vercel/commits?')) {
    return json([{ sha: vercelSha }])
  }
  return json({ version: vercelVer })
}
`,
    'utf8',
  )

  const unknownRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, MODULE_PATH, '--bogus'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(unknownRun.status, 1)
  assert.match(unknownRun.stderr, /unknown argument: --bogus/)

  const currentRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, MODULE_PATH],
    {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        MOCK_STD_SHA: SHA_STD_OLD,
        MOCK_STD_VER: '3.10.0',
        MOCK_VERCEL_SHA: SHA_VERCEL_OLD,
        MOCK_VERCEL_VER: '1.0.0',
      },
    },
  )
  assert.equal(currentRun.status, 0, currentRun.stderr)
  assert.match(currentRun.stdout, /std-env@3\.10\.0: current/)

  const staleRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, MODULE_PATH],
    {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        MOCK_STD_SHA: SHA_STD_NEW,
        MOCK_STD_VER: '3.11.0',
        MOCK_VERCEL_SHA: SHA_VERCEL_OLD,
        MOCK_VERCEL_VER: '1.0.0',
      },
    },
  )
  assert.equal(staleRun.status, 2, staleRun.stderr)
  assert.match(staleRun.stdout, /std-env@3\.11\.0:/)

  const applyRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, MODULE_PATH, '--apply'],
    {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        MOCK_STD_SHA: SHA_STD_NEW,
        MOCK_STD_VER: '3.11.0',
        MOCK_VERCEL_SHA: SHA_VERCEL_OLD,
        MOCK_VERCEL_VER: '1.0.0',
      },
    },
  )
  assert.equal(applyRun.status, 0, applyRun.stderr)
  assert.match(applyRun.stdout, /std-env@3\.11\.0:/)
})
