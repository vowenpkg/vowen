import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { REPO_ROOT } from '../../../../.vowen/scripts/paths.mts'

const CLI_PATH = path.resolve(process.cwd(), '.vowen/scripts/test/balance.mts')
const CLI_URL = pathToFileURL(CLI_PATH).href
const MOCK_KEY = Symbol.for('vowen.test.testBalanceMocks')

interface ProfileCall {
  options: Record<string, unknown>
}

interface MockState {
  calls: ProfileCall[]
  exitCode: number
}

const mockState: MockState = {
  calls: [],
  exitCode: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:test-balance-profile') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.testBalanceMocks')]
          export async function runTestProfile(options) {
            state.calls.push({ options })
            return { exitCode: state.exitCode }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === CLI_URL && specifier === './profile.mts') {
      return { shortCircuit: true, url: 'mock:test-balance-profile' }
    }
    return nextResolve(specifier, context)
  },
})

const { main, runTestBalance, testBalanceProfileOptions } =
  await import('../../../../.vowen/scripts/test/balance.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('testBalanceProfileOptions builds profiling options for the requested lane', () => {
  assert.deepEqual(testBalanceProfileOptions('fast'), {
    command: ['node', '.vowen/scripts/test.mts', '--lane', 'fast'],
    cwd: REPO_ROOT,
    measure: true,
    runs: 1,
    timingOnly: false,
    vitestWorkers: true,
  })
  assert.deepEqual(testBalanceProfileOptions('slow').command, [
    'node',
    '.vowen/scripts/test.mts',
    '--lane',
    'slow',
  ])
})

test('runTestBalance delegates to runTestProfile with lane options', async () => {
  mockState.calls.length = 0
  mockState.exitCode = 0

  const report = await runTestBalance('mid')
  assert.equal(report.exitCode, 0)
  assert.equal(mockState.calls.length, 1)
  assert.deepEqual(
    mockState.calls[0]?.options,
    testBalanceProfileOptions('mid'),
  )
})

test('main parses the lane from script args and returns the profile exit code', async t => {
  mockState.calls.length = 0
  mockState.exitCode = 1
  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
  })

  process.argv = [process.execPath, CLI_PATH, 'slow', '--json']
  assert.equal(await main(), 1)
  assert.equal(mockState.calls.length, 1)
  assert.deepEqual(mockState.calls[0]?.options['command'], [
    'node',
    '.vowen/scripts/test.mts',
    '--lane',
    'slow',
  ])

  process.argv = [process.execPath, CLI_PATH]
  await assert.rejects(() => main(), /Gate lane is invalid/)
})

test('balance.mts CLI handles --describe, --help, and runMain execution', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'test-balance-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const describeRun = spawnSync(
    process.execPath,
    [CLI_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(manifest.name, 'balance.mts')

  const helpRun = spawnSync(process.execPath, [CLI_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm run test:balance/)

  const profileMockPath = path.join(dir, 'profile-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    profileMockPath,
    `export async function runTestProfile(options) {
  return { exitCode: options.command.includes('mid') ? 0 : 1 }
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const cliUrl = ${JSON.stringify(CLI_URL)}
const profileMockUrl = ${JSON.stringify(pathToFileURL(profileMockPath).href)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === cliUrl && specifier === './profile.mts') {
      return { shortCircuit: true, url: profileMockUrl }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const run = spawnSync(
    process.execPath,
    ['--import', preloadPath, CLI_PATH, 'mid'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(run.status, 0, run.stderr)
})
