import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface RunMockState {
  isMainModule: boolean
  loadContract: () => Promise<unknown>
  logs: string[]
  prepare: (config: unknown) => unknown
  repoRoot: string | undefined
  resolveOdaiBin: () => string | undefined
  runMainCalls: Array<{ fn: () => Promise<unknown>; meta: unknown }>
  scriptArgs: string[]
  spawnOdai: (
    args: readonly string[],
    config: unknown,
  ) => Promise<{ outcome: string; reason?: string; value?: unknown }>
  verify: (config: unknown, contract: unknown) => Promise<unknown>
}

const MOCK_KEY = Symbol.for('vowen.lockstep.assist.run.test.mocks')
const mockState: RunMockState = {
  isMainModule: true,
  loadContract: async () => ({
    parseLockstepInput: (x: unknown) => x,
    validateLockstepAnalysis: (_i: unknown, o: unknown) => o,
  }),
  logs: [],
  prepare: config => config,
  repoRoot: undefined,
  resolveOdaiBin: () => '/usr/local/bin/odai',
  runMainCalls: [],
  scriptArgs: [],
  spawnOdai: async () => ({ outcome: 'ok', value: { verdict: 'no-change' } }),
  verify: async () => ({
    verified: true,
    verdict: 'no-change',
    checks: [],
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const RUN_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/lockstep/assist/run.mts',
    import.meta.url,
  ),
)
const RUN_URL = pathToFileURL(RUN_PATH).href
const resolveUrl = (rel: string) =>
  pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const ODAI_URL = resolveUrl('../../../../../.vowen/scripts/ai/odai.mts')
const PATHS_URL = resolveUrl('../../../../../.vowen/scripts/paths.mts')
const IS_MAIN_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/is-main-module.mts',
)
const RUN_MAIN_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/main/run.mts',
)
const SCRIPT_OUT_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/script-output.mts',
)
const CONTRACT_URL = resolveUrl(
  '../../../../../.vowen/scripts/lockstep/assist/contract.mts',
)
const PREPARE_URL = resolveUrl(
  '../../../../../.vowen/scripts/lockstep/assist/prepare.mts',
)
const VERIFY_URL = resolveUrl(
  '../../../../../.vowen/scripts/lockstep/assist/verify.mts',
)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === ODAI_URL) {
        return { shortCircuit: true, url: 'mock:run-odai' }
      }
      if (resolved.url === PATHS_URL) {
        return { shortCircuit: true, url: 'mock:run-paths' }
      }
      if (resolved.url === IS_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:run-is-main' }
      }
      if (resolved.url === RUN_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:run-main' }
      }
      if (resolved.url === SCRIPT_OUT_URL) {
        return { shortCircuit: true, url: 'mock:run-script-output' }
      }
      if (resolved.url === CONTRACT_URL) {
        return { shortCircuit: true, url: 'mock:run-contract' }
      }
      if (resolved.url === PREPARE_URL) {
        return { shortCircuit: true, url: 'mock:run-prepare' }
      }
      if (resolved.url === VERIFY_URL) {
        return { shortCircuit: true, url: 'mock:run-verify' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:run-odai') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.lockstep.assist.run.test.mocks')]
          export function resolveOdaiBin() { return state.resolveOdaiBin() }
          export function spawnOdai(args, cfg) { return state.spawnOdai(args, cfg) }
        `,
      }
    }
    if (url === 'mock:run-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(PATHS_URL)}
          const state = globalThis[Symbol.for('vowen.lockstep.assist.run.test.mocks')]
          export const REPO_ROOT = state.repoRoot ?? real.REPO_ROOT
        `,
      }
    }
    if (url === 'mock:run-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.lockstep.assist.run.test.mocks')]
          export function isMainModule() { return state.isMainModule }
        `,
      }
    }
    if (url === 'mock:run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.lockstep.assist.run.test.mocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:run-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.lockstep.assist.run.test.mocks')]
          export function getScriptArgs() { return state.scriptArgs }
          export function getScriptLogger() {
            return { log: msg => state.logs.push(msg) }
          }
        `,
      }
    }
    if (url === 'mock:run-contract') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.lockstep.assist.run.test.mocks')]
          export function loadContract() { return state.loadContract() }
        `,
      }
    }
    if (url === 'mock:run-prepare') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.lockstep.assist.run.test.mocks')]
          export function prepare(cfg) { return state.prepare(cfg) }
        `,
      }
    }
    if (url === 'mock:run-verify') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { trustedChecks } from ${JSON.stringify(VERIFY_URL)}
          const state = globalThis[Symbol.for('vowen.lockstep.assist.run.test.mocks')]
          export { trustedChecks }
          export function verify(cfg, contract) { return state.verify(cfg, contract) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const runMod =
  await import('../../../../../.vowen/scripts/lockstep/assist/run.mts')

test.after(() => {
  hooks.deregister()
})

test('top-level entrypoint registers lockstepAssistMain with runMain when isMainModule is true', () => {
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]?.fn, runMod.lockstepAssistMain)
})

test('parseLockstepAssistOptions and lockstepAnalyzeArgs validate required flags', () => {
  assert.throws(
    () => runMod.parseLockstepAssistOptions(['--checks', 'checks.json']),
    /Lockstep row is missing/,
  )
  assert.throws(
    () => runMod.parseLockstepAssistOptions(['--row', 'my-row']),
    /Trusted checks are missing/,
  )

  const parsed = runMod.parseLockstepAssistOptions([
    '--row',
    'my-row',
    '--base',
    'a'.repeat(40),
    '--checks',
    'checks.json',
  ])
  assert.equal(parsed.row, 'my-row')
  assert.equal(parsed.base, 'a'.repeat(40))
  assert.equal(path.basename(parsed.checks), 'checks.json')

  assert.deepEqual(runMod.lockstepAnalyzeArgs('/tmp/work.json'), [
    'lockstep',
    '--input',
    '/tmp/work.json',
  ])
})

test('readLockstepAssistJson parses valid files and rejects missing or oversized inputs', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lockstep-run-json-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  await assert.rejects(
    runMod.readLockstepAssistJson(undefined, '--checks'),
    /Missing --checks/,
  )

  const checksFile = path.join(dir, 'checks.json')
  writeFileSync(checksFile, JSON.stringify([['node', '-v']]), 'utf8')
  assert.deepEqual(
    await runMod.readLockstepAssistJson(checksFile, '--checks'),
    [['node', '-v']],
  )

  const bigFile = path.join(dir, 'big.json')
  writeFileSync(bigFile, ' '.repeat(2_000_001), 'utf8')
  await assert.rejects(
    runMod.readLockstepAssistJson(bigFile, '--checks'),
    /--checks exceeds the 2MB input limit/,
  )
})

test('runLockstepAssist handles missing bin, failed spawn, and full successful pipeline', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lockstep-run-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const checksFile = path.join(dir, 'checks.json')
  writeFileSync(checksFile, JSON.stringify([['node', '-v']]), 'utf8')

  const baseDeps = {
    loadContract: async () => ({
      parseLockstepInput: (x: unknown) => x as never,
      validateLockstepAnalysis: (_i: unknown, o: unknown) => o as never,
    }),
    prepare: () => ({ version: 1 }) as never,
    resolveOdaiBin: () => '/fake/odai',
    spawnOdai: async () => ({
      outcome: 'ok' as const,
      value: { verdict: 'port' },
    }),
    verify: async () =>
      ({ verified: true, verdict: 'port', checks: [] }) as never,
  }

  await assert.rejects(
    runMod.runLockstepAssist(
      { repo: dir, row: 'r1', checks: checksFile },
      { ...baseDeps, resolveOdaiBin: () => undefined },
    ),
    /Odai is unavailable/,
  )

  await assert.rejects(
    runMod.runLockstepAssist(
      { repo: dir, row: 'r1', checks: checksFile },
      {
        ...baseDeps,
        spawnOdai: async () => ({
          outcome: 'failed' as const,
          reason: 'analyzer failed',
        }),
      },
    ),
    /analyzer failed/,
  )

  const result = await runMod.runLockstepAssist(
    { repo: dir, row: 'r1', base: 'b'.repeat(40), checks: checksFile },
    baseDeps,
  )
  assert.equal(result.verification.verified, true)
  assert.deepEqual(result.analysis, { verdict: 'port' })
})

test('lockstepAssistMain reports pass and fail exit codes and log lines', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lockstep-main-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const checksFile = path.join(dir, 'checks.json')
  writeFileSync(checksFile, JSON.stringify([['node', '-v']]), 'utf8')

  mockState.logs = []
  mockState.scriptArgs = ['--row', 'r1', '--checks', checksFile]
  mockState.resolveOdaiBin = () => '/fake/odai'
  mockState.spawnOdai = async () => ({
    outcome: 'ok',
    value: { verdict: 'port' },
  })
  mockState.verify = async () => ({
    verified: true,
    verdict: 'port',
    checks: [],
  })

  const passed = await runMod.lockstepAssistMain()
  assert.equal(passed.exitCode, 0)
  assert.deepEqual(mockState.logs, [
    'Lockstep analysis and verification passed. Use --json for the report.',
  ])

  mockState.logs = []
  mockState.verify = async () => ({
    verified: false,
    verdict: 'port',
    checks: [],
  })
  const failed = await runMod.lockstepAssistMain()
  assert.equal(failed.exitCode, 1)
  assert.deepEqual(mockState.logs, [
    'Lockstep verification failed. Use --json for the report.',
  ])
})

test('CLI entrypoint responds to --describe --json in isolated child process', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lockstep-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const cliRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, RUN_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  const manifest = JSON.parse(cliRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'run.mts')
  assert.equal(
    manifest.description,
    'prepare, analyze, and verify one declared lockstep row',
  )
})
