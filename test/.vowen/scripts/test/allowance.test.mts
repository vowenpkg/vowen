import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const CLI_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/test/allowance.mts',
)
const CLI_URL = pathToFileURL(CLI_PATH).href
const MOCK_KEY = Symbol.for('vowen.test.testAllowanceMocks')

interface SpawnRecord {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
  stdinData: string
}

interface AllowanceMockState {
  configPath: string | undefined
  spawnCalls: SpawnRecord[]
  spawnHandler: (stdinData: string) => Promise<{
    code: number
    signal: null
    stdout: string
    stderr: string
  }>
}

const mockState: AllowanceMockState = {
  configPath: undefined,
  spawnCalls: [],
  spawnHandler: async stdinData => ({
    code: 0,
    signal: null,
    stdout: stdinData,
    stderr: '',
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:test-allowance-discovery') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.testAllowanceMocks')]
          export function coverConfigPath() {
            return state.configPath
          }
        `,
      }
    }
    if (url === 'mock:test-allowance-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.testAllowanceMocks')]
          export function spawn(command, args = [], options = {}) {
            const record = { command, args, options, stdinData: '' }
            state.spawnCalls.push(record)
            let resolvePromise
            const promise = new Promise(resolve => {
              resolvePromise = resolve
            })
            Object.defineProperty(promise, 'process', {
              value: {
                stdin: {
                  end(data) {
                    record.stdinData = String(data ?? '')
                    state.spawnHandler(record.stdinData).then(resolvePromise)
                  },
                },
              },
            })
            return promise
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === CLI_URL) {
      if (specifier === '../cover/discovery.mts') {
        return { shortCircuit: true, url: 'mock:test-allowance-discovery' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:test-allowance-child-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, updateTestAllowanceConfig, writeTestAllowance } =
  await import('../../../../.vowen/scripts/test/allowance.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.configPath = undefined
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = async stdinData => ({
    code: 0,
    signal: null,
    stdout: stdinData,
    stderr: '',
  })
}

test('updateTestAllowanceConfig adds, updates, and removes lane allowances', () => {
  const added = updateTestAllowanceConfig(
    {},
    {
      lane: 'fast',
      maxMs: 12_000,
      reason: '  measured local run  ',
      today: '2026-06-01',
      expires: 'default',
      measuredMs: 11_500,
      node: 'v22.0.0',
      platform: 'darwin',
      runId: 'run-1',
    },
  )

  const vitest = added['vitest'] as {
    budgetAllowances: Record<string, Record<string, unknown>>
  }
  assert.deepEqual(vitest.budgetAllowances['fast'], {
    maxMs: 12_000,
    reason: 'measured local run',
    created: '2026-06-01',
    expires: '2026-07-01',
    measuredMs: 11_500,
    node: 'v22.0.0',
    platform: 'darwin',
    runId: 'run-1',
  })

  const withBudgetMs = updateTestAllowanceConfig(
    {
      vitest: {
        testBudgetMs: 8000,
        budgetAllowances: vitest.budgetAllowances,
      },
    },
    {
      lane: 'mid',
      maxMs: 35_000,
      reason: 'mid lane spike',
      today: '2026-06-01',
      expires: 'never',
    },
  )
  const midVitest = withBudgetMs['vitest'] as {
    budgetAllowances: Record<string, Record<string, unknown>>
  }
  assert.equal(midVitest.budgetAllowances['mid']?.['expires'], 'never')
  assert.equal(midVitest.budgetAllowances['fast']?.['maxMs'], 12_000)

  const withNonNumericBudgetMs = updateTestAllowanceConfig(
    { vitest: { testBudgetMs: 'fast' } },
    {
      lane: 'slow',
      maxMs: 70_000,
      reason: 'slow lane',
      today: '2026-06-01',
    },
  )
  assert.ok(
    (
      withNonNumericBudgetMs['vitest'] as {
        budgetAllowances: Record<string, unknown>
      }
    ).budgetAllowances['slow'],
  )

  const removed = updateTestAllowanceConfig(withBudgetMs, {
    lane: 'fast',
    remove: true,
  })
  const removedAllowances = (
    removed['vitest'] as { budgetAllowances: Record<string, unknown> }
  ).budgetAllowances
  assert.equal(removedAllowances['fast'], undefined)
  assert.ok(removedAllowances['mid'])
})

test('updateTestAllowanceConfig rejects invalid configuration shapes and missing arguments', () => {
  assert.throws(
    () =>
      updateTestAllowanceConfig(null, {
        lane: 'fast',
        maxMs: 12_000,
        reason: 'spike',
      }),
    /Where: repository configuration/,
  )
  assert.throws(
    () =>
      updateTestAllowanceConfig(
        { vitest: [] },
        { lane: 'fast', maxMs: 12_000, reason: 'spike' },
      ),
    /Where: vitest configuration/,
  )
  assert.throws(
    () =>
      updateTestAllowanceConfig(
        { vitest: { budgetAllowances: 'bad' } },
        { lane: 'fast', maxMs: 12_000, reason: 'spike' },
      ),
    /Where: vitest\.budgetAllowances/,
  )
  assert.throws(
    () => updateTestAllowanceConfig({}, { lane: 'fast', reason: 'spike' }),
    /Saw: missing maximum or reason/,
  )
  assert.throws(
    () => updateTestAllowanceConfig({}, { lane: 'fast', maxMs: 12_000 }),
    /Saw: missing maximum or reason/,
  )
})

test('writeTestAllowance formats and atomically replaces the config file', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'test-allowance-write-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const configPath = path.join(dir, 'vowen.json')
  writeFileSync(configPath, '{}\n', { mode: 0o640 })
  mockState.configPath = configPath

  let beforeWriteCalled = false
  mockState.spawnHandler = async stdinData => ({
    code: 0,
    signal: null,
    stdout: stdinData.trimEnd(),
    stderr: '',
  })

  await writeTestAllowance(
    {
      lane: 'fast',
      maxMs: 12_000,
      reason: 'local spike',
      today: '2026-06-01',
    },
    {
      beforeWrite: () => {
        beforeWriteCalled = true
      },
    },
  )

  assert.equal(beforeWriteCalled, true)
  const written = readFileSync(configPath, 'utf8')
  assert.ok(written.endsWith('\n'))
  const parsed = JSON.parse(written) as {
    vitest: { budgetAllowances: { fast: { maxMs: number } } }
  }
  assert.equal(parsed.vitest.budgetAllowances.fast.maxMs, 12_000)

  // Also cover trailing-newline formatter output
  mockState.spawnHandler = async stdinData => ({
    code: 0,
    signal: null,
    stdout: `${stdinData.trimEnd()}\n`,
    stderr: '',
  })
  await writeTestAllowance({ lane: 'fast', remove: true })
  const afterRemove = JSON.parse(readFileSync(configPath, 'utf8')) as {
    vitest: { budgetAllowances: Record<string, unknown> }
  }
  assert.deepEqual(afterRemove.vitest.budgetAllowances, {})
})

test('writeTestAllowance rejects missing, non-regular, formatter-mutated, or concurrently changed configs', async t => {
  resetMocks()
  await assert.rejects(
    () =>
      writeTestAllowance({
        lane: 'fast',
        maxMs: 12_000,
        reason: 'spike',
      }),
    /Test allowance configuration is missing/,
  )

  const dir = mkdtempSync(path.join(os.tmpdir(), 'test-allowance-errors-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const realFile = path.join(dir, 'real.json')
  const symlinkPath = path.join(dir, 'link.json')
  writeFileSync(realFile, '{}\n')
  symlinkSync(realFile, symlinkPath)
  mockState.configPath = symlinkPath
  await assert.rejects(
    () =>
      writeTestAllowance({
        lane: 'fast',
        maxMs: 12_000,
        reason: 'spike',
      }),
    /a non-regular configuration file/,
  )

  const configPath = path.join(dir, 'vowen.json')
  writeFileSync(configPath, '{}\n')
  mockState.configPath = configPath

  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: JSON.stringify({ mutated: true }),
    stderr: '',
  })
  await assert.rejects(
    () =>
      writeTestAllowance({
        lane: 'fast',
        maxMs: 12_000,
        reason: 'spike',
        today: '2026-06-01',
      }),
    /formatter output changed configuration values/,
  )

  mockState.spawnHandler = async stdinData => {
    writeFileSync(configPath, '{"changed":true}\n')
    return {
      code: 0,
      signal: null,
      stdout: stdinData,
      stderr: '',
    }
  }
  await assert.rejects(
    () =>
      writeTestAllowance({
        lane: 'fast',
        maxMs: 12_000,
        reason: 'spike',
        today: '2026-06-01',
      }),
    /configuration changed during formatting/,
  )
})

test('main validates CLI arguments and invokes writeTestAllowance', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'test-allowance-main-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const configPath = path.join(dir, 'vowen.json')
  writeFileSync(configPath, '{}\n')
  mockState.configPath = configPath

  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
  })

  await assert.rejects(
    () => main({ argv: [] }),
    /exactly one lane: fast, mid, or slow/,
  )
  await assert.rejects(
    () => main({ argv: ['unknown'] }),
    /exactly one lane: fast, mid, or slow/,
  )
  await assert.rejects(
    () => main({ argv: ['fast', '--remove', '--max-ms', '12000'] }),
    /--remove with maximum or reason/,
  )
  await assert.rejects(
    () => main({ argv: ['fast', '--remove', '--reason', 'x'] }),
    /--remove with maximum or reason/,
  )
  await assert.rejects(
    () => main({ argv: ['fast', '--remove', '--expires', 'never'] }),
    /--remove with maximum or reason/,
  )

  await main({
    argv: [
      'fast',
      '--max-ms',
      '15000',
      '--reason',
      'measured spike',
      '--expires',
      'never',
    ],
  })
  const afterAdd = JSON.parse(readFileSync(configPath, 'utf8')) as {
    vitest: { budgetAllowances: { fast: { maxMs: number; expires: string } } }
  }
  assert.equal(afterAdd.vitest.budgetAllowances.fast.maxMs, 15_000)
  assert.equal(afterAdd.vitest.budgetAllowances.fast.expires, 'never')

  process.argv = [process.execPath, CLI_PATH, 'fast', '--remove', '--json']
  await main()
  const afterRemove = JSON.parse(readFileSync(configPath, 'utf8')) as {
    vitest: { budgetAllowances: Record<string, unknown> }
  }
  assert.deepEqual(afterRemove.vitest.budgetAllowances, {})
})

test('allowance.mts CLI handles --describe, --help, and runMain execution', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'test-allowance-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const describeRun = spawnSync(
    process.execPath,
    [CLI_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(manifest.name, 'allowance.mts')

  const helpRun = spawnSync(process.execPath, [CLI_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm run test:allowance/)

  const configDir = path.join(dir, '.config', 'repo')
  mkdirSync(configDir, { recursive: true })
  const configPath = path.join(configDir, 'vowen.json')
  writeFileSync(configPath, '{}\n')

  const discoveryMockPath = path.join(dir, 'discovery-mock.mjs')
  const cpMockPath = path.join(dir, 'cp-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    discoveryMockPath,
    `export function coverConfigPath() {
  return ${JSON.stringify(configPath)}
}
`,
  )
  writeFileSync(
    cpMockPath,
    `export function spawn() {
  let resolvePromise
  const promise = new Promise(resolve => {
    resolvePromise = resolve
  })
  Object.defineProperty(promise, 'process', {
    value: {
      stdin: {
        end(data) {
          resolvePromise({ code: 0, signal: null, stdout: String(data), stderr: '' })
        },
      },
    },
  })
  return promise
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const cliUrl = ${JSON.stringify(CLI_URL)}
const discoveryUrl = ${JSON.stringify(pathToFileURL(discoveryMockPath).href)}
const cpUrl = ${JSON.stringify(pathToFileURL(cpMockPath).href)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === cliUrl) {
      if (specifier === '../cover/discovery.mts') {
        return { shortCircuit: true, url: discoveryUrl }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: cpUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const run = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      CLI_PATH,
      'fast',
      '--max-ms',
      '14000',
      '--reason',
      'cli smoke',
    ],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(run.status, 0, run.stderr)
  const written = JSON.parse(readFileSync(configPath, 'utf8')) as {
    vitest: { budgetAllowances: { fast: { maxMs: number } } }
  }
  assert.equal(written.vitest.budgetAllowances.fast.maxMs, 14_000)
})
