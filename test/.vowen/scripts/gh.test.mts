import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/gh.mts', import.meta.url),
)

interface GhMockState {
  fnoxCalls: Array<readonly string[]>
  fnoxCode: number
  ghAuthCalls: Array<readonly string[]>
  ghAuthCode: number
  loginCalls: number
  loginCode: number
  logoutCalls: number
  logoutCode: number
}

const MOCK_KEY = Symbol.for('vowen.test.ghWrapperMocks')
const mockState: GhMockState = {
  fnoxCalls: [],
  fnoxCode: 0,
  ghAuthCalls: [],
  ghAuthCode: 0,
  loginCalls: 0,
  loginCode: 0,
  logoutCalls: 0,
  logoutCode: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gh-fnox') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghWrapperMocks')]
          export async function runWithFnoxGhCredential(command) {
            state.fnoxCalls.push(command)
            return { code: state.fnoxCode }
          }
        `,
      }
    }
    if (url === 'mock:gh-auth') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghWrapperMocks')]
          export async function main(args) {
            state.ghAuthCalls.push(args)
            return state.ghAuthCode
          }
        `,
      }
    }
    if (url === 'mock:gh-login') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghWrapperMocks')]
          export async function loginToGitHub() {
            state.loginCalls += 1
            return state.loginCode
          }
        `,
      }
    }
    if (url === 'mock:gh-logout') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghWrapperMocks')]
          export async function logoutOfGitHub() {
            state.logoutCalls += 1
            return state.logoutCode
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/gh.mts')) {
      if (specifier === './auth/gh/fnox.mts') {
        return { shortCircuit: true, url: 'mock:gh-fnox' }
      }
      if (specifier === './gh/auth.mts') {
        return { shortCircuit: true, url: 'mock:gh-auth' }
      }
      if (specifier === './auth/gh/login.mts') {
        return { shortCircuit: true, url: 'mock:gh-login' }
      }
      if (specifier === './auth/gh/logout.mts') {
        return { shortCircuit: true, url: 'mock:gh-logout' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { SCRIPT_META, main, runGhCommand } =
  await import('../../../.vowen/scripts/gh.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMockState() {
  mockState.fnoxCalls.length = 0
  mockState.fnoxCode = 0
  mockState.ghAuthCalls.length = 0
  mockState.ghAuthCode = 0
  mockState.loginCalls = 0
  mockState.loginCode = 0
  mockState.logoutCalls = 0
  mockState.logoutCode = 0
}

test('SCRIPT_META exposes passthrough native JSON CLI metadata', () => {
  assert.equal(SCRIPT_META.json, 'native')
  assert.equal(SCRIPT_META.passthroughArgs, true)
  assert.match(SCRIPT_META.describe, /GitHub CLI/)
  assert.match(SCRIPT_META.help, /pnpm gh/)
})

test('runGhCommand prepends gh and delegates to runWithFnoxGhCredential', async () => {
  resetMockState()
  mockState.fnoxCode = 2
  const result = await runGhCommand(['pr', 'list', '--state', 'open'])
  assert.deepEqual(result, { code: 2 })
  assert.deepEqual(mockState.fnoxCalls, [
    ['gh', 'pr', 'list', '--state', 'open'],
  ])
})

test('main routes login, logout, auth subcommands, and passthrough gh commands', async t => {
  const originalArgv = process.argv
  const originalExitCode = process.exitCode
  t.after(() => {
    process.argv = originalArgv
    process.exitCode = originalExitCode
  })

  resetMockState()
  mockState.loginCode = 3
  process.argv = ['node', SCRIPT_PATH, 'login']
  process.exitCode = undefined
  await main()
  assert.equal(mockState.loginCalls, 1)
  assert.equal(process.exitCode, 3)

  resetMockState()
  mockState.logoutCode = 4
  process.argv = ['node', SCRIPT_PATH, 'logout']
  process.exitCode = undefined
  await main()
  assert.equal(mockState.logoutCalls, 1)
  assert.equal(process.exitCode, 4)

  for (const subcmd of ['status', 'refresh', 'scope:add', 'scope:drop']) {
    resetMockState()
    mockState.ghAuthCode = 5
    process.argv = ['node', SCRIPT_PATH, subcmd, '--flag']
    process.exitCode = undefined
    await main()
    assert.deepEqual(mockState.ghAuthCalls, [[subcmd, '--flag']])
    assert.equal(process.exitCode, 5)
  }

  // Empty args (args[0] undefined) falls through to runGhCommand([]).
  resetMockState()
  mockState.fnoxCode = 0
  process.argv = ['node', SCRIPT_PATH]
  process.exitCode = undefined
  await main()
  assert.deepEqual(mockState.fnoxCalls, [['gh']])
  assert.equal(process.exitCode, 0)

  // Non-auth subcommand passes through to runGhCommand.
  resetMockState()
  mockState.fnoxCode = 7
  process.argv = ['node', SCRIPT_PATH, 'issue', 'view', '123']
  process.exitCode = undefined
  await main()
  assert.deepEqual(mockState.fnoxCalls, [['gh', 'issue', 'view', '123']])
  assert.equal(process.exitCode, 7)
})

test('CLI entrypoint executes runMain when invoked as main module', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gh-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const fnoxMock = path.join(dir, 'fnox.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    fnoxMock,
    `import process from 'node:process'
export async function runWithFnoxGhCredential(cmd) {
  process.stdout.write('RAN:' + cmd.join(' ') + '\\n')
  return { code: 0 }
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/gh.mts')) {
      if (specifier === './auth/gh/fnox.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(fnoxMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const describeResult = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(describeResult.stdout, /run GitHub CLI/)

  const runResult = nodeSpawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, 'repo', 'view'],
    { encoding: 'utf8' },
  )
  assert.equal(runResult.status, 0, runResult.stderr)
  assert.match(runResult.stdout, /RAN:gh repo view/)
})
