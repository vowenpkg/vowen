import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  StalePatchKey,
  reKeyStalePatches,
} from '../../../.vowen/scripts/update/patch-rekey.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'success' | 'warn'
  message: string
}

interface SpawnCall {
  args: string[]
  cmd: string
  options: Record<string, unknown> | undefined
}

interface UpdateMockState {
  applyCatalogPinFloor?:
    | ((
        workspacePath: string,
        downgrades: unknown[],
      ) => Array<{ committed: string; name: string; proposed: string }>)
    | undefined
  applyOverridePinLockstep?:
    | ((
        livePath: string,
        manifestPath: string,
      ) =>
        | {
            file: string
            mirrored: Array<{
              blockKey: string
              canonicalValue: string
              liveValue: string
              name: string
            }>
            skipped: Array<{
              canonicalValue: string
              liveValue: string
              name: string
              reason: string
            }>
          }
        | undefined)
    | undefined
  applyVowenPinLockstep?:
    | ((
        livePath: string,
        canonicalPaths: string[],
      ) => Array<{
        file: string
        mirrored: Array<{
          blockKey: string
          canonicalValue: string
          liveValue: string
          name: string
        }>
        skipped: Array<{
          canonicalValue: string
          liveValue: string
          name: string
          reason: string
        }>
      }>)
    | undefined
  catalogsForDowngradeCheck?:
    | (() =>
        | {
            committed: Record<string, string>
            proposed: Record<string, string>
          }
        | undefined)
    | undefined
  findStalePatchKeysInFile?:
    | ((workspacePath: string) => StalePatchKey[])
    | undefined
  findVowenPinDowngrades?:
    | ((
        committed: Record<string, string>,
        proposed: Record<string, string>,
      ) => unknown[])
    | undefined
  formatStalePatchKeysError?: ((stale: StalePatchKey[]) => string) | undefined
  getEnvValue?: ((key: string) => string | undefined) | undefined
  logs: LogEntry[]
  parsePnpmPatchTempDir?: ((output: string) => string | undefined) | undefined
  pnpmCommandEnv?: ((env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv) | undefined
  pnpmWorkspaceYaml: string
  reKeyStalePatches?:
    | ((
        stale: StalePatchKey[],
        deps: Parameters<typeof reKeyStalePatches>[1],
      ) => Promise<{
        ok: boolean
        rekeyed: Array<{
          name: string
          newPatchPath: string
          newVersion: string
          oldVersion: string
        }>
      }>)
    | undefined
  reconcilePnpm?: (() => Promise<{ binPath: string }>) | undefined
  recordCategorySoakExclusions?:
    | ((targets: string[], repoRoot: string) => Promise<number>)
    | undefined
  repoRoot: string
  runPatchPort?: ((context: unknown) => Promise<{ ok: boolean }>) | undefined
  runScopedToolUpdate?:
    | ((options: Record<string, unknown>) => Promise<number>)
    | undefined
  scanRepoForTelemetry?: ((repoRoot: string) => string[]) | undefined
  scriptArgs?: string[] | undefined
  setPaths?: ((repoRoot: string) => void) | undefined
  spawn?:
    | ((
        cmd: string,
        args: string[],
        options?: Record<string, unknown>,
      ) => Promise<{
        stderr?: string | undefined
        stdout?: string | undefined
      }>)
    | undefined
  stderr: string[]
  stdout: string[]
  strictDeleteSync?: ((targetPath: string, opts: unknown) => void) | undefined
  vowenCatalogYaml: string
  writeThroughMirrorLock?:
    | ((targetPath: string, content: string) => void)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.update.test.mocks')
const INITIAL_ROOT = path.join(os.tmpdir(), 'vowen-update-init')
const mockState: UpdateMockState = {
  logs: [],
  pnpmWorkspaceYaml: path.join(INITIAL_ROOT, 'pnpm-workspace.yaml'),
  repoRoot: INITIAL_ROOT,
  stderr: [],
  stdout: [],
  vowenCatalogYaml: path.join(
    INITIAL_ROOT,
    '.config/pnpm-workspace.vowen.yaml',
  ),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const UPDATE_PATH = path.join(SCRIPTS_DIR, 'update.mts')
const UPDATE_URL = pathToFileURL(UPDATE_PATH).href
const MOCK_QUERY = '?update-mock=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('process/script-output.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('process/script-output.mts')}'
const state = globalThis[Symbol.for('vowen.update.test.mocks')]
const loggerProxy = {
  error(message) { state.logs.push({ level: 'error', message: String(message) }) },
  fail(message) { state.logs.push({ level: 'fail', message: String(message) }) },
  info(message) { state.logs.push({ level: 'info', message: String(message) }) },
  success(message) { state.logs.push({ level: 'success', message: String(message) }) },
  warn(message) { state.logs.push({ level: 'warn', message: String(message) }) },
}
export function getScriptArgs() { return state.scriptArgs ?? [] }
export function getScriptLogger() { return loggerProxy }
export const scriptStdio = real.scriptStdio
export function writeScriptStderr(text) { state.stderr.push(String(text)) }
export function writeScriptStdout(text) { state.stdout.push(String(text)) }
`,
  ],
  [
    `${scriptUrl('paths.mts')}${MOCK_QUERY}`,
    `
import path from 'node:path'
import * as real from '${scriptUrl('paths.mts')}'
const state = globalThis[Symbol.for('vowen.update.test.mocks')]
export let REPO_ROOT = state.repoRoot
export let PNPM_WORKSPACE_YAML = state.pnpmWorkspaceYaml
export let VOWEN_CATALOG_YAML = state.vowenCatalogYaml
export const resolveOverridePinManifestPath = real.resolveOverridePinManifestPath
state.setPaths = root => {
  REPO_ROOT = root
  PNPM_WORKSPACE_YAML = path.join(root, 'pnpm-workspace.yaml')
  VOWEN_CATALOG_YAML = path.join(root, '.config/pnpm-workspace.vowen.yaml')
  state.repoRoot = REPO_ROOT
  state.pnpmWorkspaceYaml = PNPM_WORKSPACE_YAML
  state.vowenCatalogYaml = VOWEN_CATALOG_YAML
}
`,
  ],
  [
    `${scriptUrl('fs/strict.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.test.mocks')]
export function strictDeleteSync(targetPath, opts) {
  state.strictDeleteSync?.(targetPath, opts)
}
`,
  ],
  [
    `${scriptUrl('fs/mirror-lock.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.test.mocks')]
export function writeThroughMirrorLock(targetPath, content) {
  state.writeThroughMirrorLock?.(targetPath, content)
}
`,
  ],
  [
    `${scriptUrl('update/process.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.test.mocks')]
export async function spawn(cmd, args, options) {
  if (state.spawn) return state.spawn(cmd, args, options)
  return { stdout: '', stderr: '' }
}
`,
  ],
  [
    `${scriptUrl('update/pnpm.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.test.mocks')]
export function pnpmCommandEnv(env) {
  return state.pnpmCommandEnv ? state.pnpmCommandEnv(env) : env
}
export async function reconcilePnpm() {
  return state.reconcilePnpm ? state.reconcilePnpm() : { binPath: '/mock/bin/pnpm' }
}
`,
  ],
  [
    `${scriptUrl('update/admin-soak.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.test.mocks')]
export async function recordCategorySoakExclusions(targets, repoRoot) {
  return state.recordCategorySoakExclusions
    ? state.recordCategorySoakExclusions(targets, repoRoot)
    : 0
}
`,
  ],
  [
    `${scriptUrl('lib/catalog-diff.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.test.mocks')]
export async function catalogsForDowngradeCheck() {
  return state.catalogsForDowngradeCheck ? state.catalogsForDowngradeCheck() : undefined
}
`,
  ],
  [
    `${scriptUrl('lib/catalog-pin-floor.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.test.mocks')]
export function findVowenPinDowngrades(committed, proposed) {
  return state.findVowenPinDowngrades ? state.findVowenPinDowngrades(committed, proposed) : []
}
export function applyCatalogPinFloor(workspacePath, downgrades) {
  return state.applyCatalogPinFloor ? state.applyCatalogPinFloor(workspacePath, downgrades) : []
}
`,
  ],
  [
    `${scriptUrl('lib/telemetry-scan.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.test.mocks')]
export function scanRepoForTelemetry(repoRoot) {
  return state.scanRepoForTelemetry ? state.scanRepoForTelemetry(repoRoot) : []
}
`,
  ],
  [
    `${scriptUrl('update/vowen-pins.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.test.mocks')]
export function applyVowenPinLockstep(livePath, canonicalPaths) {
  return state.applyVowenPinLockstep
    ? state.applyVowenPinLockstep(livePath, canonicalPaths)
    : []
}
export function applyOverridePinLockstep(livePath, manifestPath) {
  return state.applyOverridePinLockstep
    ? state.applyOverridePinLockstep(livePath, manifestPath)
    : undefined
}
`,
  ],
  [
    `${scriptUrl('update/patched-deps.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.test.mocks')]
export function findStalePatchKeysInFile(workspacePath) {
  return state.findStalePatchKeysInFile ? state.findStalePatchKeysInFile(workspacePath) : []
}
export function formatStalePatchKeysError(stale) {
  return state.formatStalePatchKeysError
    ? state.formatStalePatchKeysError(stale)
    : 'stale patch keys error'
}
`,
  ],
  [
    `${scriptUrl('update/patch-rekey.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.test.mocks')]
export function parsePnpmPatchTempDir(output) {
  return state.parsePnpmPatchTempDir ? state.parsePnpmPatchTempDir(output) : '/tmp/pnpm-patch'
}
export async function reKeyStalePatches(stale, deps) {
  return state.reKeyStalePatches
    ? state.reKeyStalePatches(stale, deps)
    : { ok: true, rekeyed: [] }
}
export async function runPatchPort(context) {
  return state.runPatchPort ? state.runPatchPort(context) : { ok: true }
}
`,
  ],
  [
    `${scriptUrl('env/rewire.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.test.mocks')]
export function getEnvValue(key) {
  return state.getEnvValue ? state.getEnvValue(key) : undefined
}
`,
  ],
  [
    `${scriptUrl('update/scoped.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.test.mocks')]
export async function runScopedToolUpdate(options) {
  return state.runScopedToolUpdate ? state.runScopedToolUpdate(options) : 0
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === UPDATE_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const wrapperSource = WRAPPER_SOURCES.get(url)
    if (wrapperSource !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source: wrapperSource,
      }
    }
    return nextLoad(url, context)
  },
})

const update = await import('../../../.vowen/scripts/update.mts')

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-update-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, '.config'), { recursive: true })
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    "catalog:\n  oxlint: '1.0.0'\n",
    'utf8',
  )
  writeFileSync(
    path.join(dir, '.config/pnpm-workspace.vowen.yaml'),
    "catalog:\n  oxlint: '1.0.0'\n",
    'utf8',
  )
  mockState.setPaths?.(dir)
  return dir
}

function withEnv(
  t: test.TestContext,
  overrides: Record<string, string | undefined>,
): void {
  const keys = Object.keys(overrides)
  const previous = new Map<string, string | undefined>()
  for (const key of keys) {
    previous.set(key, process.env[key])
    const value = overrides[key]
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

test.beforeEach(() => {
  mockState.applyCatalogPinFloor = undefined
  mockState.applyOverridePinLockstep = undefined
  mockState.applyVowenPinLockstep = undefined
  mockState.catalogsForDowngradeCheck = undefined
  mockState.findStalePatchKeysInFile = undefined
  mockState.findVowenPinDowngrades = undefined
  mockState.formatStalePatchKeysError = undefined
  mockState.getEnvValue = undefined
  mockState.logs.length = 0
  mockState.parsePnpmPatchTempDir = undefined
  mockState.pnpmCommandEnv = undefined
  mockState.reKeyStalePatches = undefined
  mockState.reconcilePnpm = undefined
  mockState.recordCategorySoakExclusions = undefined
  mockState.runPatchPort = undefined
  mockState.runScopedToolUpdate = undefined
  mockState.scanRepoForTelemetry = undefined
  mockState.scriptArgs = undefined
  mockState.spawn = undefined
  mockState.stderr.length = 0
  mockState.stdout.length = 0
  mockState.strictDeleteSync = undefined
  mockState.writeThroughMirrorLock = undefined
  process.exitCode = undefined
})

test.afterEach(() => {
  process.exitCode = undefined
})

test('runTazePasses runs all steps, sets proxy/CA env, retries transient packument failures, and records category soak exclusions', async t => {
  const dir = makeTempRepo(t)
  withEnv(t, {
    HTTPS_PROXY: 'http://127.0.0.1:8888',
    HTTP_PROXY: undefined,
    NODE_EXTRA_CA_CERTS: undefined,
    NODE_USE_ENV_PROXY: undefined,
    VPG_CA_CERT_PATH: '/tmp/vpg-ca.pem',
  })

  const calls: SpawnCall[] = []
  const recordedExclusions: Array<{ repoRoot: string; targets: string[] }> = []
  let pass1Attempts = 0
  let pass3Attempts = 0

  mockState.recordCategorySoakExclusions = async (targets, repoRoot) => {
    recordedExclusions.push({ repoRoot, targets })
    return 0
  }

  mockState.spawn = async (cmd, args, options) => {
    calls.push({ args: [...args], cmd, options })
    if (calls.length === 1) {
      pass1Attempts += 1
      return {
        stderr: 'warn1',
        stdout: 'Failed to fetch package "transient-pkg"',
      }
    }
    if (calls.length === 2 && pass1Attempts === 1) {
      pass1Attempts += 1
      return { stderr: undefined, stdout: undefined }
    }
    if (
      args.includes('javascript-build') ||
      args.some(a => a.includes('oxlint'))
    ) {
      // Simulate taze bumping oxlint in pnpm-workspace.yaml during the javascript-build step.
      writeFileSync(
        path.join(dir, 'pnpm-workspace.yaml'),
        "catalog:\n  oxlint: '1.1.0'\n",
        'utf8',
      )
      return { stdout: 'updated oxlint' }
    }
    if (args.some(a => a.includes('agent-browser'))) {
      pass3Attempts += 1
      if (pass3Attempts === 1) {
        return { stdout: 'Timeout requesting "persistent-pkg"' }
      }
      return { stdout: 'Timeout requesting "persistent-pkg"' }
    }
    return { stderr: '', stdout: 'ok' }
  }

  const unchecked = await update.runTazePasses()
  assert.deepEqual([...unchecked], ['persistent-pkg'])
  assert.equal(pass1Attempts, 2)
  assert.equal(pass3Attempts, 2)
  // 4 base taze passes + 1 retry on pass 1 + 1 retry on pass 3 + 1 model-pricing-cli step = 7 spawns
  assert.equal(calls.length, 7)

  const env = calls[0]!.options?.['env'] as Record<string, string | undefined>
  assert.equal(env['NODE_USE_ENV_PROXY'], '1')
  assert.equal(env['NODE_EXTRA_CA_CERTS'], '/tmp/vpg-ca.pem')

  assert.ok(
    mockState.stdout.includes('Failed to fetch package "transient-pkg"'),
  )
  assert.ok(mockState.stderr.includes('warn1'))
  assert.equal(
    mockState.logs.filter(
      l => l.level === 'warn' && l.message.includes('retrying the pass once'),
    ).length,
    2,
  )
  assert.deepEqual(recordedExclusions, [{ repoRoot: dir, targets: ['oxlint'] }])
})

test('runTazePasses preserves existing NODE_EXTRA_CA_CERTS and stops on step failure or non-zero category soak exit', async t => {
  const dir = makeTempRepo(t)
  withEnv(t, {
    HTTPS_PROXY: undefined,
    HTTP_PROXY: 'http://127.0.0.1:9999',
    NODE_EXTRA_CA_CERTS: '/custom/ca.pem',
    VPG_CA_CERT_PATH: '/tmp/vpg-ca.pem',
  })

  // Case 1: spawn rejects with explicit numeric exit code and output.
  let spawnCount = 0
  mockState.spawn = async (_cmd, _args, options) => {
    spawnCount += 1
    const env = options?.['env'] as Record<string, string | undefined>
    assert.equal(env['NODE_USE_ENV_PROXY'], '1')
    assert.equal(env['NODE_EXTRA_CA_CERTS'], '/custom/ca.pem')
    const err = Object.assign(new Error('taze crashed'), {
      code: 4,
      stderr: 'err-out',
      stdout: 'std-out',
    })
    throw err
  }

  await update.runTazePasses()
  assert.equal(spawnCount, 1)
  assert.equal(process.exitCode, 4)
  assert.deepEqual(mockState.stdout, ['std-out'])
  assert.deepEqual(mockState.stderr, ['err-out'])

  // Case 2: spawn rejects with non-object error.
  process.exitCode = undefined
  mockState.stdout.length = 0
  mockState.stderr.length = 0
  mockState.spawn = async () => {
    // eslint-disable-next-line no-throw-literal
    throw 'raw-string-error'
  }
  await update.runTazePasses()
  assert.equal(process.exitCode, 1)

  // Case 3: recordCategorySoakExclusions returns non-zero code -> sets exitCode and breaks.
  process.exitCode = undefined
  let callsBeforeBreak = 0
  mockState.spawn = async () => {
    callsBeforeBreak += 1
    if (callsBeforeBreak === 2) {
      writeFileSync(
        path.join(dir, 'pnpm-workspace.yaml'),
        "catalog:\n  oxlint: '2.0.0'\n",
        'utf8',
      )
    }
    return { stdout: '' }
  }
  mockState.recordCategorySoakExclusions = async () => 3
  await update.runTazePasses()
  assert.equal(callsBeforeBreak, 2)
  assert.equal(process.exitCode, 3)
})

test('failOnUncheckedPackages gates on exitCode !== 1 and non-empty set', () => {
  update.failOnUncheckedPackages(new Set())
  assert.equal(mockState.logs.length, 0)
  assert.equal(process.exitCode, undefined)

  process.exitCode = 1
  update.failOnUncheckedPackages(new Set(['zod']))
  assert.equal(mockState.logs.length, 0)

  process.exitCode = undefined
  update.failOnUncheckedPackages(new Set(['zod', 'acorn']))
  assert.equal(process.exitCode, 1)
  assert.deepEqual(
    mockState.logs.filter(l => l.level === 'fail').map(l => l.message),
    [
      'update: taze could not check 2 package(s) for updates (version lookups failed after a retry).',
      '  acorn',
      '  zod',
    ],
  )
  assert.equal(mockState.logs.filter(l => l.level === 'error').length, 3)
})

test('runUpdateCheck reports no updates, sorted updates, failures, spawn errors, and parse errors', async t => {
  makeTempRepo(t)
  withEnv(t, {
    HTTPS_PROXY: undefined,
    HTTP_PROXY: undefined,
    NODE_EXTRA_CA_CERTS: undefined,
    NODE_USE_ENV_PROXY: undefined,
    VPG_CA_CERT_PATH: undefined,
  })

  // 1. Clean: no updates, no errors; verifies --write stripped and --json/--all appended quietly.
  const previewCalls: SpawnCall[] = []
  mockState.spawn = async (cmd, args, options) => {
    previewCalls.push({ args: [...args], cmd, options })
    return {
      stdout: JSON.stringify({
        packages: [
          { name: 'root', resolved: [{ update: false }] },
          { name: 'empty' },
        ],
      }),
    }
  }
  await update.runUpdateCheck()
  assert.equal(previewCalls.length, 4)
  for (const call of previewCalls) {
    assert.equal(call.args.includes('--write'), false)
    assert.equal(call.args.includes('--json'), true)
    assert.equal(call.args.includes('--all'), true)
  }
  assert.equal(mockState.stdout.length, 0)
  assert.deepEqual(mockState.logs, [
    { level: 'success', message: 'No package updates available.' },
  ])

  // 2. Updates available (including fallback fields).
  mockState.logs.length = 0
  let stepIdx = 0
  mockState.spawn = async () => {
    stepIdx += 1
    if (stepIdx === 1) {
      return {
        stdout: `banner\n${JSON.stringify({
          packages: [
            {
              resolved: [
                {
                  currentVersion: '1.0.0',
                  name: 'zeta',
                  targetVersion: '1.1.0',
                  update: true,
                },
                { update: true },
              ],
            },
          ],
        })}\ntrailer`,
      }
    }
    return { stdout: JSON.stringify({ packages: [] }) }
  }
  await update.runUpdateCheck()
  assert.deepEqual(mockState.logs, [
    { level: 'info', message: 'Updates available: 2 package update(s).' },
    { level: 'info', message: '  unknown ? → ?' },
    { level: 'info', message: '  zeta 1.0.0 → 1.1.0' },
  ])

  // 3. Resolution errors across dependency.name, pkg.name, and unknown package fallbacks.
  mockState.logs.length = 0
  stepIdx = 0
  mockState.spawn = async () => {
    stepIdx += 1
    if (stepIdx === 1) {
      return {
        stdout: JSON.stringify({
          packages: [
            {
              name: 'from-pkg',
              resolved: [
                { error: 'E404', name: 'beta' },
                { error: 'ETIMEDOUT' },
              ],
            },
            {
              resolved: [{ error: 'E500' }],
            },
          ],
        }),
      }
    }
    return { stdout: JSON.stringify({ packages: [] }) }
  }
  await update.runUpdateCheck()
  assert.equal(process.exitCode, 1)
  assert.deepEqual(mockState.logs, [
    {
      level: 'fail',
      message:
        'update:check could not resolve 3 dependency version(s): beta, from-pkg, unknown package.',
    },
  ])

  // 4. Spawn failure in readTazePreview (quiet mode swallows output).
  process.exitCode = undefined
  mockState.logs.length = 0
  mockState.stdout.length = 0
  mockState.spawn = async () => {
    const err = Object.assign(new Error('fail'), {
      code: 0,
      stderr: 'hidden-err',
      stdout: 'hidden-out',
    })
    throw err
  }
  await update.runUpdateCheck()
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.stdout.length, 0)
  assert.equal(mockState.stderr.length, 0)
  assert.deepEqual(mockState.logs, [
    {
      level: 'fail',
      message: 'update:check could not complete the dependency preview.',
    },
  ])

  // 5. Missing JSON braces.
  process.exitCode = undefined
  mockState.logs.length = 0
  mockState.spawn = async () => ({ stdout: 'no json here' })
  await update.runUpdateCheck()
  assert.equal(process.exitCode, 1)
  assert.match(mockState.logs[0]!.message, /taze preview did not return JSON/)

  // 6. Invalid package list shape.
  process.exitCode = undefined
  mockState.logs.length = 0
  mockState.spawn = async () => ({ stdout: '{"notPackages":true}' })
  await update.runUpdateCheck()
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs[0]!.message,
    /taze preview returned an invalid package list/,
  )
})

test('applyVowenPinLockstepPass logs mirrored and skipped entries from lockstep and override appliers', t => {
  const dir = makeTempRepo(t)
  mockState.applyVowenPinLockstep = () => [
    {
      file: path.join(dir, '.config/pnpm-workspace.vowen.yaml'),
      mirrored: [
        {
          blockKey: 'catalog',
          canonicalValue: '1.0.0',
          liveValue: '1.1.0',
          name: 'svgo',
        },
      ],
      skipped: [
        {
          canonicalValue: '2.0.0',
          liveValue: '1.9.0',
          name: 'vite',
          reason: 'canonical newer',
        },
      ],
    },
  ]
  mockState.applyOverridePinLockstep = () => ({
    file: path.join(dir, 'manifest.json'),
    mirrored: [
      {
        blockKey: 'overrides',
        canonicalValue: '3.0.0',
        liveValue: '3.1.0',
        name: 'lru-cache',
      },
    ],
    skipped: [],
  })

  update.applyVowenPinLockstepPass()
  assert.deepEqual(mockState.logs, [
    {
      level: 'info',
      message:
        "update: vowen-pin lockstep .config/pnpm-workspace.vowen.yaml 'svgo' 1.0.0 → 1.1.0 (catalog)",
    },
    {
      level: 'warn',
      message:
        "update: vowen-pin drift NOT mirrored to .config/pnpm-workspace.vowen.yaml — 'vite' live 1.9.0 vs canonical 2.0.0 (canonical newer); reconcile via the sync.",
    },
    {
      level: 'info',
      message:
        "update: vowen-pin lockstep manifest.json 'lru-cache' 3.0.0 → 3.1.0 (overrides)",
    },
  ])

  // Also cover when applyOverridePinLockstep returns undefined.
  mockState.logs.length = 0
  mockState.applyVowenPinLockstep = () => []
  mockState.applyOverridePinLockstep = () => undefined
  update.applyVowenPinLockstepPass()
  assert.equal(mockState.logs.length, 0)
})

test('applyCatalogPinFloorPass skips when no pair and logs reverted downgrades otherwise', async t => {
  makeTempRepo(t)
  mockState.catalogsForDowngradeCheck = async () => undefined
  await update.applyCatalogPinFloorPass()
  assert.equal(mockState.logs.length, 0)

  mockState.catalogsForDowngradeCheck = async () => ({
    committed: { vite: '6.5.3' },
    proposed: { vite: '6.5.2' },
  })
  mockState.findVowenPinDowngrades = () => [
    { committed: '6.5.3', name: 'vite', proposed: '6.5.2' },
  ]
  mockState.applyCatalogPinFloor = () => [
    { committed: '6.5.3', name: 'vite', proposed: '6.5.2' },
  ]

  await update.applyCatalogPinFloorPass()
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]!.level, 'warn')
  assert.match(
    mockState.logs[0]!.message,
    /refused to lower 'vite' 6\.5\.3 → 6\.5\.2; restored 6\.5\.3/,
  )
})

test('runPatchesOnlyRekey and patchReKeyDeps exercise clean, rekeyed, and failed states', async t => {
  const dir = makeTempRepo(t)
  mkdirSync(path.join(dir, 'patches'), { recursive: true })
  writeFileSync(path.join(dir, 'patches/old.patch'), 'patch-data', 'utf8')

  // 1. Clean: no stale patch keys.
  mockState.findStalePatchKeysInFile = () => []
  await update.runPatchesOnlyRekey()
  assert.deepEqual(mockState.logs, [
    {
      level: 'success',
      message: 'update: every patchedDependencies key matches its pin.',
    },
  ])

  // 2. Stale keys -> rekey succeeds and exercises every dep in patchReKeyDeps.
  mockState.logs.length = 0
  const stale: StalePatchKey[] = [
    {
      catalogVersion: '2.0.0',
      key: 'pkg@1.0.0',
      name: 'pkg',
      patchPath: 'patches/old.patch',
      patchedVersion: '1.0.0',
    },
  ]
  const deleted: string[] = []
  const written: Array<{ content: string; targetPath: string }> = []
  const pnpmSpawns: SpawnCall[] = []

  mockState.findStalePatchKeysInFile = () => stale
  mockState.getEnvValue = key => (key === 'SKIP_AI_FIX' ? '1' : undefined)
  mockState.reconcilePnpm = async () => ({ binPath: '/custom/pnpm' })
  mockState.pnpmCommandEnv = env => ({ ...env, PNPM_TEST: '1' })
  mockState.strictDeleteSync = targetPath => deleted.push(targetPath)
  mockState.writeThroughMirrorLock = (targetPath, content) =>
    written.push({ content, targetPath })
  mockState.parsePnpmPatchTempDir = output =>
    output.includes('TMP=') ? '/tmp/extracted' : undefined
  mockState.runPatchPort = async () => ({ ok: true })
  mockState.spawn = async (cmd, args, options) => {
    pnpmSpawns.push({ args: [...args], cmd, options })
    if (args.includes('patch')) {
      return { stdout: 'TMP=/tmp/extracted' }
    }
    return { stdout: 'ok' }
  }

  let readContents = ''
  mockState.reKeyStalePatches = async (_stale, deps) => {
    assert.equal(deps.skipAi, true)
    deps.log('rekeying pkg')
    assert.equal(deps.detectStaleAfter().length, 1)
    readContents = deps.readFile('patches/old.patch')
    deps.writeFile('patches/new.patch', 'new-patch')
    deps.removeFile('patches/old.patch')
    await deps.portPatch({
      newVersion: '2.0.0',
      oldPatchContent: readContents,
      oldVersion: '1.0.0',
      pkgName: 'pkg',
      tempDir: '/tmp/extracted',
    })
    const installRes = await deps.runPnpmInstall()
    assert.equal(installRes.ok, true)
    const patchRes = await deps.runPnpmPatch('pkg@2.0.0')
    assert.equal(patchRes.ok, true)
    assert.equal(patchRes.tempDir, '/tmp/extracted')
    const commitRes = await deps.runPnpmPatchCommit({
      patchesDir: 'patches',
      tempDir: '/tmp/extracted',
    })
    assert.equal(commitRes.ok, true)
    return {
      ok: true,
      rekeyed: [
        {
          name: 'pkg',
          newPatchPath: 'patches/new.patch',
          newVersion: '2.0.0',
          oldVersion: '1.0.0',
        },
      ],
    }
  }

  await update.runPatchesOnlyRekey()
  assert.equal(readContents, 'patch-data')
  assert.deepEqual(deleted, [path.join(dir, 'patches/old.patch')])
  assert.deepEqual(written, [
    { content: 'new-patch', targetPath: path.join(dir, 'patches/new.patch') },
  ])
  // 3 pnpm calls inside reKeyStalePatches + 1 resyncLockfile
  assert.equal(pnpmSpawns.length, 4)
  assert.equal(pnpmSpawns[0]!.cmd, '/custom/pnpm')
  assert.equal(pnpmSpawns[0]!.args[0], '--config.pm-on-fail=warn')
  const pnpmEnv = pnpmSpawns[0]!.options?.['env'] as
    | Record<string, string>
    | undefined
  assert.equal(pnpmEnv?.['PNPM_TEST'], '1')
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message.includes("auto-re-keyed 'pkg' patch 1.0.0 → 2.0.0"),
    ),
  )

  // 3. Stale keys -> rekey fails.
  mockState.logs.length = 0
  mockState.formatStalePatchKeysError = () => 'manual patch fix required'
  mockState.reKeyStalePatches = async () => ({ ok: false, rekeyed: [] })
  await update.runPatchesOnlyRekey()
  assert.equal(process.exitCode, 1)
  assert.deepEqual(mockState.logs, [
    { level: 'fail', message: 'manual patch fix required' },
  ])
})

test('runPatchMaintenancePass handles no-stale resync failure, rekey success, and rekey failure', async t => {
  makeTempRepo(t)

  // 1. No stale keys, resyncLockfile fails.
  mockState.findStalePatchKeysInFile = () => []
  mockState.spawn = async () => {
    throw new Error('install failed')
  }
  const cleanFail = await update.runPatchMaintenancePass()
  assert.deepEqual(cleanFail, {
    lockfileResyncAttempted: true,
    patchGateBlocked: false,
  })
  assert.equal(process.exitCode, 1)

  // 2. Stale keys, rekey succeeds, resyncLockfile succeeds.
  process.exitCode = undefined
  mockState.logs.length = 0
  mockState.findStalePatchKeysInFile = () => [
    {
      catalogVersion: '2.0.0',
      key: 'pkg@1.0.0',
      name: 'pkg',
      patchPath: 'patches/pkg.patch',
      patchedVersion: '1.0.0',
    },
  ]
  mockState.reKeyStalePatches = async () => ({
    ok: true,
    rekeyed: [
      {
        name: 'pkg',
        newPatchPath: 'patches/pkg@2.0.0.patch',
        newVersion: '2.0.0',
        oldVersion: '1.0.0',
      },
    ],
  })
  mockState.spawn = async () => ({ stdout: '' })
  const rekeyOk = await update.runPatchMaintenancePass()
  assert.deepEqual(rekeyOk, {
    lockfileResyncAttempted: true,
    patchGateBlocked: false,
  })
  assert.equal(process.exitCode, undefined)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'success' && l.message.includes('auto-re-keyed'),
    ),
  )

  // 3. Stale keys, rekey fails -> blocks gate.
  mockState.logs.length = 0
  mockState.reKeyStalePatches = async () => ({ ok: false, rekeyed: [] })
  mockState.formatStalePatchKeysError = () => 'blocked by stale patch'
  const rekeyFail = await update.runPatchMaintenancePass()
  assert.deepEqual(rekeyFail, {
    lockfileResyncAttempted: false,
    patchGateBlocked: true,
  })
  assert.equal(process.exitCode, 1)
  assert.deepEqual(mockState.logs, [
    { level: 'fail', message: 'blocked by stale patch' },
  ])
})

test('runEcosystemSoakPasses handles all runners, non-fatal warnings, external-tools error, runner-images throw, and security-tools throw', async t => {
  makeTempRepo(t)

  // 1. All succeed; brew non-fatal warn; external-tools fail sets exitCode & logs error.
  let reconcileCount = 0
  mockState.reconcilePnpm = async () => {
    reconcileCount += 1
    return { binPath: '/mock/pnpm' }
  }
  const executed: string[] = []
  mockState.spawn = async (_cmd, args) => {
    const script = args[0]!
    executed.push(path.basename(script))
    if (script.endsWith(`${path.sep}brew.mts`)) {
      throw Object.assign(new Error('brew fail'), { code: 2 })
    }
    if (script.endsWith(`${path.sep}external-tools.mts`)) {
      throw Object.assign(new Error('ext fail'), { code: 1 })
    }
    return { stdout: '' }
  }

  process.exitCode = undefined
  await update.runEcosystemSoakPasses()
  assert.equal(reconcileCount, 1)
  assert.equal(process.exitCode, 1)
  assert.deepEqual(executed, [
    'brew.mts',
    'cargo.mts',
    'docker.mts',
    'external-tools.mts',
    'go.mts',
    'model-pricing.mts',
    'node.mts',
    'runner-images.mts',
    'update.mts',
  ])
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message.includes('update/brew: runner exited non-zero'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'error' &&
        l.message.includes('External-tool update failed'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' && l.message.includes('reconciling model pricing'),
    ),
  )

  // 2. runner-images failure throws.
  process.exitCode = undefined
  mockState.spawn = async (_cmd, args) => {
    if (args[0]!.endsWith(`${path.sep}runner-images.mts`)) {
      throw new Error('runner images broken')
    }
    return { stdout: '' }
  }
  await assert.rejects(
    () => update.runEcosystemSoakPasses(),
    /Runner-image update failed/,
  )

  // 3. security-tools failure throws.
  process.exitCode = undefined
  mockState.spawn = async (_cmd, args) => {
    if (args[0]!.endsWith(`security${path.sep}update.mts`)) {
      throw new Error('security broken')
    }
    return { stdout: '' }
  }
  await assert.rejects(
    () => update.runEcosystemSoakPasses(),
    /Security-tool update failed/,
  )
})

test('runTelemetryScanPass and refreshVowenScaffolding handle clean and failure paths', async t => {
  makeTempRepo(t)

  // Telemetry clean
  mockState.scanRepoForTelemetry = () => []
  update.runTelemetryScanPass()
  assert.deepEqual(mockState.logs, [
    {
      level: 'success',
      message: 'update: telemetry scan clean (no unreviewed phone-home).',
    },
  ])

  // Telemetry unreviewed
  mockState.logs.length = 0
  mockState.scanRepoForTelemetry = () => ['@sentry/node', 'posthog-js']
  update.runTelemetryScanPass()
  assert.equal(process.exitCode, 1)
  assert.deepEqual(
    mockState.logs.filter(l => l.level === 'fail').map(l => l.message),
    [
      'update: NEW telemetry / analytics SDK(s) pulled in by this update:',
      '  @sentry/node',
      '  posthog-js',
    ],
  )
  assert.equal(mockState.logs.filter(l => l.level === 'error').length, 2)

  // Scaffolding pass
  process.exitCode = undefined
  mockState.logs.length = 0
  mockState.spawn = async () => ({ stdout: '' })
  await update.refreshVowenScaffolding()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.logs.length, 0)

  // Scaffolding fail-open preserves prior exitCode and warns
  process.exitCode = 7
  mockState.spawn = async () => {
    throw new Error('gh offline')
  }
  await update.refreshVowenScaffolding()
  assert.equal(process.exitCode, 7)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]!.level, 'warn')
  assert.match(mockState.logs[0]!.message, /vowen:update reported a problem/)
})

test('main dispatches --check, --patches-only, --admin, conflict errors, and full standard pipeline', async t => {
  makeTempRepo(t)

  // 1. --check + --patches-only throws.
  await assert.rejects(
    () => update.main({ argv: ['--check', '--patches-only'] }),
    /--check cannot be combined with --patches-only/,
  )

  // 2. --check runs preview without reconcilePnpm.
  let reconciled = 0
  mockState.reconcilePnpm = async () => {
    reconciled += 1
    return { binPath: '/mock/pnpm' }
  }
  mockState.spawn = async () => ({ stdout: JSON.stringify({ packages: [] }) })
  await update.main({ argv: ['--check'] })
  assert.equal(reconciled, 0)

  // 3. --patches-only reconciles pnpm and runs patches-only rekey.
  mockState.logs.length = 0
  mockState.findStalePatchKeysInFile = () => []
  await update.main({ argv: ['--patches-only'] })
  assert.equal(reconciled, 1)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message === 'update: every patchedDependencies key matches its pin.',
    ),
  )

  // 4. --admin passes options to runScopedToolUpdate (0 and non-zero exit codes).
  let scopedOptions: Record<string, unknown> | undefined
  mockState.runScopedToolUpdate = async opts => {
    scopedOptions = opts
    return 0
  }
  await update.main({ argv: ['--admin'] })
  assert.equal(scopedOptions?.['allExternalTools'], true)
  assert.equal(scopedOptions?.['forceSoak'], true)
  assert.equal(process.exitCode, undefined)

  mockState.runScopedToolUpdate = async () => 5
  await update.main({ argv: ['--admin'] })
  assert.equal(process.exitCode, 5)

  // 5. Standard full pipeline with omitted options (`main()`).
  process.exitCode = undefined
  mockState.logs.length = 0
  mockState.spawn = async () => ({ stdout: '' })
  mockState.scanRepoForTelemetry = () => []
  await update.main()
  assert.equal(process.exitCode, undefined)
  assert.ok(
    mockState.logs.some(l => l.message.includes('telemetry scan clean')),
  )

  // 6. Standard pipeline when taze fails -> coupling backstop runs resyncLockfile and skips downstream passes.
  process.exitCode = undefined
  mockState.logs.length = 0
  const commandsRun: string[] = []
  mockState.spawn = async (cmd, args) => {
    commandsRun.push(`${cmd} ${args.join(' ')}`)
    if (commandsRun.length === 1) {
      throw new Error('taze failed')
    }
    return { stdout: '' }
  }
  await update.main({ argv: [] })
  assert.equal(process.exitCode, 1)
  // Step 1 failed -> resyncLockfile coupling backstop ran pnpm install --fix-lockfile
  assert.equal(commandsRun.length, 2)
  assert.match(commandsRun[1]!, /install --fix-lockfile/)

  // 7. Standard pipeline when patch gate blocks -> skips coupling backstop and downstream passes.
  process.exitCode = undefined
  mockState.logs.length = 0
  let lockfileInstallCount = 0
  mockState.spawn = async (_cmd, args) => {
    if (args.includes('--fix-lockfile')) {
      lockfileInstallCount += 1
    }
    return { stdout: '' }
  }
  mockState.findStalePatchKeysInFile = () => [
    {
      catalogVersion: '2.0.0',
      key: 'pkg@1.0.0',
      name: 'pkg',
      patchPath: 'patches/pkg.patch',
      patchedVersion: '1.0.0',
    },
  ]
  mockState.reKeyStalePatches = async () => ({ ok: false, rekeyed: [] })
  await update.main({ argv: [] })
  assert.equal(process.exitCode, 1)
  assert.equal(lockfileInstallCount, 0)
})

test('CLI entrypoint handles --describe without running update pipeline', () => {
  const result = spawnSync(process.execPath, [UPDATE_PATH, '--describe'], {
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /soak-aware taze passes/)
})
