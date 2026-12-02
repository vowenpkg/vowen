import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

interface SpawnRecord {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
  stdinData: string
}

interface AllowanceMockState {
  fchmodError: Error | undefined
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
  spawnCalls: SpawnRecord[]
  spawnHandler: (
    stdinData: string,
    record: SpawnRecord,
  ) => { stdout: string; code?: number }
}

const MOCK_KEY = Symbol.for('vowen.test.coverAllowanceMocks')
const mockState: AllowanceMockState = {
  fchmodError: undefined,
  repoRoot: os.tmpdir(),
  runMainCalls: [],
  scriptArgs: [],
  spawnCalls: [],
  spawnHandler: stdinData => ({ stdout: stdinData }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:allowance-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverAllowanceMocks')]
          export const REPO_ROOT = {
            toString() { return state.repoRoot },
            valueOf() { return state.repoRoot },
          }
          export function getRepoRoot() { return state.repoRoot }
        `,
      }
    }
    if (url === 'mock:allowance-discovery') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { existsSync } from 'node:fs'
          import path from 'node:path'
          const state = globalThis[Symbol.for('vowen.test.coverAllowanceMocks')]
          export function coverConfigPath() {
            const p = path.join(state.repoRoot, '.config', 'repo', 'vowen.json')
            return existsSync(p) ? p : undefined
          }
        `,
      }
    }
    if (url === 'mock:allowance-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.coverAllowanceMocks')]
          export const closeSync = realFs.closeSync
          export const lstatSync = realFs.lstatSync
          export const openSync = realFs.openSync
          export const readFileSync = realFs.readFileSync
          export const renameSync = realFs.renameSync
          export const writeFileSync = realFs.writeFileSync
          export function fchmodSync(fd, mode) {
            if (state.fchmodError) {
              throw state.fchmodError
            }
            return realFs.fchmodSync(fd, mode)
          }
        `,
      }
    }
    if (url === 'mock:allowance-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { EventEmitter } from 'node:events'
          const state = globalThis[Symbol.for('vowen.test.coverAllowanceMocks')]
          export function spawn(command, args = [], options = {}) {
            let stdinData = ''
            const record = { command, args, options, stdinData: '' }
            state.spawnCalls.push(record)
            const proc = new EventEmitter()
            proc.stdin = {
              end(chunk) {
                stdinData = chunk === undefined ? '' : String(chunk)
                record.stdinData = stdinData
              },
            }
            const promise = Promise.resolve().then(() => {
              const out = state.spawnHandler(stdinData, record)
              return {
                code: out.code ?? 0,
                signal: null,
                stdout: out.stdout,
                stderr: '',
                process: proc,
              }
            })
            Object.defineProperty(promise, 'process', { value: proc })
            return promise
          }
        `,
      }
    }
    if (url === 'mock:allowance-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:allowance-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverAllowanceMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:allowance-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverAllowanceMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
        `,
      }
    }
    if (url === 'mock:allowance-strict') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { rmSync } from 'node:fs'
          export function strictDeleteSync(target) {
            rmSync(target, { force: true })
          }
        `,
      }
    }
    if (url === 'mock:allowance-path-util') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function sharedScriptsVowenFormatMtsPath(root) {
            return String(root) + '/.vowen/scripts/format.mts'
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/cover/allowance.mts')) {
      const map: Record<string, string> = {
        'node:fs': 'mock:allowance-fs',
        '../process/child-process.mts': 'mock:allowance-child-process',
        './discovery.mts': 'mock:allowance-discovery',
        '../paths.mts': 'mock:allowance-paths',
        '../process/is-main-module.mts': 'mock:allowance-is-main',
        '../process/main/run.mts': 'mock:allowance-run-main',
        '../process/script-output.mts': 'mock:allowance-script-output',
        '../fs/strict.mts': 'mock:allowance-strict',
        '../paths/util.mts': 'mock:allowance-path-util',
      }
      const mapped = map[specifier]
      if (mapped) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, updateCoverageAllowanceConfig, writeCoverageAllowance } =
  await import('../../../../.vowen/scripts/cover/allowance.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function setupRepo(t: test.TestContext): {
  repoRoot: string
  configPath: string
} {
  const repoRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-allowance-'))
  t.after(() => {
    rmSync(repoRoot, { recursive: true, force: true })
  })
  mockState.repoRoot = repoRoot
  mockState.fchmodError = undefined
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = stdinData => ({ stdout: stdinData })
  mockState.scriptArgs = []
  const configDir = path.join(repoRoot, '.config', 'repo')
  mkdirSync(configDir, { recursive: true })
  return {
    repoRoot,
    configPath: path.join(configDir, 'vowen.json'),
  }
}

test('updateCoverageAllowanceConfig validates input structure and updates or removes lanes', () => {
  assert.throws(
    () =>
      updateCoverageAllowanceConfig([], {
        lane: 'fast',
        maxMs: 15_000,
        reason: 'ok',
      }),
    { message: /Where: repository configuration\./ },
  )
  assert.throws(
    () =>
      updateCoverageAllowanceConfig(
        { cover: 'bad' },
        { lane: 'fast', maxMs: 15_000, reason: 'ok' },
      ),
    { message: /Where: cover configuration\./ },
  )
  assert.throws(
    () =>
      updateCoverageAllowanceConfig(
        { cover: { budgetAllowances: [] } },
        { lane: 'fast', maxMs: 15_000, reason: 'ok' },
      ),
    { message: /Where: cover\.budgetAllowances\./ },
  )
  assert.throws(
    () =>
      updateCoverageAllowanceConfig(
        {},
        { lane: 'fast', reason: 'missing max' },
      ),
    { message: /Saw: missing maximum or reason/ },
  )

  const added = updateCoverageAllowanceConfig(
    { vitest: { testBudgetMs: 8000 } },
    {
      lane: 'fast',
      maxMs: 14_000,
      reason: 'coverage instrumentation',
      today: '2026-06-01',
      expires: 'never',
      measuredMs: 12_500,
      node: 'v24.0.0',
      platform: 'darwin',
      runId: '101',
    },
  )
  const cover = added['cover'] as Record<string, unknown>
  const allowances = cover['budgetAllowances'] as Record<string, unknown>
  assert.deepEqual(allowances['fast'], {
    maxMs: 14_000,
    reason: 'coverage instrumentation',
    created: '2026-06-01',
    expires: 'never',
    measuredMs: 12_500,
    node: 'v24.0.0',
    platform: 'darwin',
    runId: '101',
  })

  const removed = updateCoverageAllowanceConfig(added, {
    lane: 'fast',
    remove: true,
  })
  const removedAllowances = (removed['cover'] as Record<string, unknown>)[
    'budgetAllowances'
  ] as Record<string, unknown>
  assert.equal('fast' in removedAllowances, false)
})

test('writeCoverageAllowance fails when config is missing or not a regular file', async t => {
  const { repoRoot, configPath } = setupRepo(t)
  await assert.rejects(
    () =>
      writeCoverageAllowance({
        lane: 'fast',
        maxMs: 15_000,
        reason: 'missing config',
      }),
    { message: /Coverage allowance configuration is missing\./ },
  )

  const target = path.join(repoRoot, 'real.json')
  writeFileSync(target, JSON.stringify({}), 'utf8')
  symlinkSync(target, configPath)
  await assert.rejects(
    () =>
      writeCoverageAllowance({
        lane: 'fast',
        maxMs: 15_000,
        reason: 'symlink config',
      }),
    { message: /a non-regular configuration file/ },
  )
})

test('writeCoverageAllowance writes formatted config, adds trailing newline, and preserves permissions', async t => {
  const { configPath } = setupRepo(t)
  writeFileSync(configPath, JSON.stringify({ vitest: { testBudgetMs: 9000 } }))
  chmodSync(configPath, 0o640)

  mockState.spawnHandler = stdinData => ({
    // Return JSON without a trailing newline to exercise the newline normalization branch.
    stdout: JSON.stringify(JSON.parse(stdinData)),
  })

  await writeCoverageAllowance({
    lane: 'mid',
    maxMs: 45_000,
    reason: 'slow mid suite',
    today: '2026-06-15',
  })

  const content = readFileSync(configPath, 'utf8')
  assert.equal(content.endsWith('\n'), true)
  assert.equal(statSync(configPath).mode & 0o777, 0o640)
  const parsed = JSON.parse(content) as {
    cover: { budgetAllowances: { mid: { maxMs: number } } }
  }
  assert.equal(parsed.cover.budgetAllowances.mid.maxMs, 45_000)
})

test('writeCoverageAllowance rejects semantic formatter drift, concurrent modification, and cleans temp files on errors', async t => {
  const { configPath } = setupRepo(t)
  writeFileSync(configPath, JSON.stringify({}))

  // 1. Formatter alters semantic JSON content
  mockState.spawnHandler = () => ({
    stdout: JSON.stringify({ tampered: true }),
  })
  await assert.rejects(
    () =>
      writeCoverageAllowance({
        lane: 'fast',
        maxMs: 15_000,
        reason: 'drift check',
      }),
    { message: /formatter output changed configuration values/ },
  )

  // 2. Configuration changed during formatting
  mockState.spawnHandler = stdinData => {
    writeFileSync(configPath, JSON.stringify({ changed: true }))
    return { stdout: stdinData }
  }
  await assert.rejects(
    () =>
      writeCoverageAllowance({
        lane: 'fast',
        maxMs: 15_000,
        reason: 'race check',
      }),
    { message: /configuration changed during formatting/ },
  )
  assert.deepEqual(
    readdirSync(path.dirname(configPath)).filter(f => f.endsWith('.tmp')),
    [],
  )

  // 3. beforeWrite throws after closing descriptor
  mockState.spawnHandler = stdinData => ({ stdout: stdinData })
  await assert.rejects(
    () =>
      writeCoverageAllowance(
        {
          lane: 'fast',
          maxMs: 15_000,
          reason: 'beforeWrite abort',
        },
        {
          beforeWrite: () => {
            throw new Error('aborted before rename')
          },
        },
      ),
    { message: 'aborted before rename' },
  )
  assert.deepEqual(
    readdirSync(path.dirname(configPath)).filter(f => f.endsWith('.tmp')),
    [],
  )

  // 4. fchmodSync throws while descriptor is still open
  mockState.fchmodError = new Error('fchmod failure')
  await assert.rejects(
    () =>
      writeCoverageAllowance({
        lane: 'fast',
        maxMs: 15_000,
        reason: 'fchmod fail',
      }),
    { message: 'fchmod failure' },
  )
  mockState.fchmodError = undefined
  assert.deepEqual(
    readdirSync(path.dirname(configPath)).filter(f => f.endsWith('.tmp')),
    [],
  )
})

test('main validates CLI args and writes or removes allowances', async t => {
  const { configPath } = setupRepo(t)
  writeFileSync(configPath, JSON.stringify({}))

  await assert.rejects(() => main({ argv: [] }), {
    message: /wanted exactly one lane: fast, mid, or slow/,
  })
  await assert.rejects(() => main({ argv: ['bogus'] }), {
    message: /wanted exactly one lane: fast, mid, or slow/,
  })
  await assert.rejects(
    () => main({ argv: ['fast', '--remove', '--max-ms', '15000'] }),
    { message: /Saw: --remove with maximum or reason/ },
  )

  await main({
    argv: [
      'fast',
      '--max-ms',
      '16000',
      '--reason',
      'measured spike',
      '--expires',
      'never',
    ],
  })
  let parsed = JSON.parse(readFileSync(configPath, 'utf8')) as {
    cover: {
      budgetAllowances: Record<string, { maxMs: number; expires: string }>
    }
  }
  assert.equal(parsed.cover.budgetAllowances['fast']?.maxMs, 16_000)
  assert.equal(parsed.cover.budgetAllowances['fast']?.expires, 'never')

  // Uses getScriptArgs() when argv is omitted and removes the lane.
  mockState.scriptArgs = ['fast', '--remove']
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.help, /pnpm run cover:allowance/)
  await entry.fn()

  parsed = JSON.parse(readFileSync(configPath, 'utf8')) as {
    cover: {
      budgetAllowances: Record<string, { maxMs: number; expires: string }>
    }
  }
  assert.equal('fast' in parsed.cover.budgetAllowances, false)
})
