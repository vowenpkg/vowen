import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { pathToFileURL } from 'node:url'

import { CI_SECRET_CREDENTIALS } from '../../../../../.vowen/scripts/github/ci/catalog.mts'
import type { ScriptResult } from '../../../../../.vowen/scripts/process/script-result.mts'

interface SetupMockState {
  logs: string[]
  setupCalls: string[][]
  setupResult: ScriptResult
}

const MOCK_KEY = Symbol.for('vowen.test.localCiSetupMocks')
const mockState: SetupMockState = {
  logs: [],
  setupCalls: [],
  setupResult: { exitCode: 0, data: { ok: true } },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ci-setup-credentials') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.localCiSetupMocks')]
          export async function setupCredentials(args) {
            state.setupCalls.push([...args])
            return state.setupResult
          }
        `,
      }
    }
    if (url === 'mock:ci-setup-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.localCiSetupMocks')]
          export function getScriptArgs() {
            return process.argv.slice(2).filter(arg => arg !== '--json')
          }
          export function getScriptLogger() {
            return {
              info: m => state.logs.push(String(m)),
              log: m => state.logs.push(String(m)),
              warn: m => state.logs.push(String(m)),
              error: m => state.logs.push(String(m)),
              fail: m => state.logs.push(String(m)),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/ci/local/setup.mts')) {
      if (specifier === '../../setup/credentials.mts') {
        return { shortCircuit: true, url: 'mock:ci-setup-credentials' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:ci-setup-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const { SCRIPT_META, setupLocalCiSecrets } =
  await import('../../../../../.vowen/scripts/ci/local/setup.mts')

test('setupLocalCiSecrets --list logs declared CI secrets and returns them', async () => {
  mockState.logs = []
  const result = await setupLocalCiSecrets(['--list'])

  assert.equal(result.exitCode, 0)
  assert.deepEqual(result.data, CI_SECRET_CREDENTIALS)
  assert.equal(mockState.logs.length, CI_SECRET_CREDENTIALS.length)
  assert.ok(mockState.logs.some(line => line.startsWith('SOCKET_API_TOKEN:')))
  assert.equal(SCRIPT_META.json, 'result')
})

test('setupLocalCiSecrets rejects invalid arguments and undeclared names', async () => {
  for (const args of [
    [],
    ['--list', 'SOCKET_API_TOKEN'],
    ['--list', '--source', 'one-password'],
    ['SOCKET_API_TOKEN', '--source', 'keychain'],
  ]) {
    await assert.rejects(
      () => setupLocalCiSecrets(args),
      /Local CI credential setup rejected its arguments\./,
    )
  }

  await assert.rejects(
    () => setupLocalCiSecrets(['NON_EXISTENT_SECRET']),
    /Local CI credential name is undeclared\./,
  )
})

test('setupLocalCiSecrets maps credential names to definitionIds and delegates to setupCredentials', async () => {
  const injectedCalls: string[][] = []
  const injected = await setupLocalCiSecrets(
    ['SOCKET_API_TOKEN', '--source', 'one-password'],
    {
      setup: async args => {
        injectedCalls.push([...args])
        return { exitCode: 0, data: { source: 'one-password' } }
      },
    },
  )
  assert.equal(injected.exitCode, 0)
  assert.deepEqual(injectedCalls, [
    ['github-ci-socket-api-token', '--source', 'one-password'],
  ])

  // Default setupCredentials path without options.setup
  mockState.setupCalls = []
  mockState.setupResult = { exitCode: 0, data: { defaultUsed: true } }
  const defaulted = await setupLocalCiSecrets(['SOCKET_API_TOKEN'])
  assert.equal(defaulted.exitCode, 0)
  assert.deepEqual(mockState.setupCalls, [['github-ci-socket-api-token']])
})

test('CLI entrypoint executes setupLocalCiSecrets via node --import registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-setup-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const setupPath = path.resolve(
    process.cwd(),
    '.vowen/scripts/ci/local/setup.mts',
  )
  const credMockPath = path.join(dir, 'credentials.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    credMockPath,
    'export async function setupCredentials(args) { return { exitCode: 0, data: { args } } }\n',
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/ci/local/setup.mts') &&
      specifier === '../../setup/credentials.mts'
    ) {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(credMockPath).href)} }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const listRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, setupPath, '--list', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(listRun.status, 0, listRun.stderr)
  const listParsed = JSON.parse(listRun.stdout) as {
    exitCode: number
    data: Array<{ name: string }>
  }
  assert.equal(listParsed.exitCode, 0)
  assert.ok(listParsed.data.some(item => item.name === 'SOCKET_API_TOKEN'))

  const setupRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, setupPath, 'SOCKET_API_TOKEN', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(setupRun.status, 0, setupRun.stderr)
  const setupParsed = JSON.parse(setupRun.stdout) as {
    exitCode: number
    data: { args: string[] }
  }
  assert.equal(setupParsed.exitCode, 0)
  assert.deepEqual(setupParsed.data.args, ['github-ci-socket-api-token'])
})
