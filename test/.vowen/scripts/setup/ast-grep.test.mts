import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface AstGrepMockState {
  detectCalls: number
  installCalls: string[]
  installResult: string | undefined
  loggerErrors: string[]
  platform: string
  scriptArgs: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.astGrepMocks')
const mockState: AstGrepMockState = {
  detectCalls: 0,
  installCalls: [],
  installResult: '/mock/rack/ast-grep/0.51.3/ast-grep',
  loggerErrors: [],
  platform: 'darwin-arm64',
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ast-grep-common') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.astGrepMocks')]
          export function detectPlatform() {
            state.detectCalls += 1
            return state.platform
          }
        `,
      }
    }
    if (url === 'mock:ast-grep-install') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.astGrepMocks')]
          export function installAstGrep(platform) {
            state.installCalls.push(platform)
            return state.installResult
          }
        `,
      }
    }
    if (url === 'mock:ast-grep-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.astGrepMocks')]
          export function getScriptArgs() {
            return [...state.scriptArgs]
          }
          export function getScriptLogger() {
            return {
              error(message) {
                state.loggerErrors.push(String(message))
              },
              fail(message) {
                state.loggerErrors.push(String(message))
              },
              info() {},
              log() {},
              warn() {},
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/setup/ast-grep.mts')) {
      if (specifier === './lib/bootstrap-common.mts') {
        return { shortCircuit: true, url: 'mock:ast-grep-common' }
      }
      if (specifier === './lib/install-ast-grep.mts') {
        return { shortCircuit: true, url: 'mock:ast-grep-install' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:ast-grep-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, SCRIPT_META, setupAstGrep } =
  await import('../../../../.vowen/scripts/setup/ast-grep.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMocks(): void {
  mockState.detectCalls = 0
  mockState.installCalls.length = 0
  mockState.installResult = '/mock/rack/ast-grep/0.51.3/ast-grep'
  mockState.loggerErrors.length = 0
  mockState.platform = 'darwin-arm64'
  mockState.scriptArgs = []
}

test('SCRIPT_META describes setup:ast-grep', () => {
  assert.equal(
    SCRIPT_META.describe,
    'installs the pinned ast-grep (sg) binary into the vowen rack',
  )
  assert.equal(
    SCRIPT_META.help,
    'Usage: node .vowen/scripts/setup/ast-grep.mts',
  )
  assert.equal(SCRIPT_META.json, 'result')
})

test('setupAstGrep uses default detectPlatform and installAstGrep when options are omitted', () => {
  resetMocks()
  mockState.platform = 'linux-x64'
  mockState.installResult = '/rack/ast-grep/ast-grep'

  const result = setupAstGrep()
  assert.equal(result, '/rack/ast-grep/ast-grep')
  assert.equal(mockState.detectCalls, 1)
  assert.deepEqual(mockState.installCalls, ['linux-x64'])
})

test('setupAstGrep uses injected detectPlatform and install callbacks', () => {
  resetMocks()
  const installed: string[] = []
  const result = setupAstGrep({
    detectPlatform: () => 'win32-x64',
    install: platform => {
      installed.push(platform)
      return undefined
    },
  })
  assert.equal(result, undefined)
  assert.equal(mockState.detectCalls, 0)
  assert.deepEqual(installed, ['win32-x64'])
})

test('main returns 0 on install success, 1 on failure, and 2 on unexpected argv', async () => {
  resetMocks()
  assert.equal(
    await main({
      argv: [],
      detectPlatform: () => 'darwin-arm64',
      install: () => '/rack/ast-grep',
    }),
    0,
  )

  assert.equal(
    await main({
      argv: [],
      detectPlatform: () => 'darwin-arm64',
      install: () => undefined,
    }),
    1,
  )

  mockState.scriptArgs = ['--extra']
  assert.equal(await main(), 2)
  assert.equal(mockState.loggerErrors.length, 1)
  assert.match(mockState.loggerErrors[0] ?? '', /unexpected argument/u)
})

test('CLI entrypoint executes --describe, ok exit 0, fail exit 1, and extra-arg exit 2', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ast-grep-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const scriptPath = fileURLToPath(
    new URL('../../../../.vowen/scripts/setup/ast-grep.mts', import.meta.url),
  )
  const commonMock = path.join(dir, 'mock-common.mjs')
  const installMock = path.join(dir, 'mock-install.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    commonMock,
    `export function detectPlatform() { return 'darwin-arm64' }\n`,
  )
  writeFileSync(
    installMock,
    `export function installAstGrep() {
      return process.env.MOCK_AST_GREP_OK === '1' ? '/tmp/rack/ast-grep' : undefined
    }\n`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/ast-grep.mts')) {
      if (specifier === './lib/bootstrap-common.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(commonMock).href)} }
      }
      if (specifier === './lib/install-ast-grep.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(installMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const describeRun = spawnSync(
    process.execPath,
    ['--import', preload, scriptPath, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  assert.match(describeRun.stdout, /ast-grep \(sg\) binary/u)

  const okRun = spawnSync(process.execPath, ['--import', preload, scriptPath], {
    encoding: 'utf8',
    env: { ...process.env, MOCK_AST_GREP_OK: '1' },
  })
  assert.equal(okRun.status, 0, okRun.stderr)

  const failRun = spawnSync(
    process.execPath,
    ['--import', preload, scriptPath],
    {
      encoding: 'utf8',
      env: { ...process.env, MOCK_AST_GREP_OK: '0' },
    },
  )
  assert.equal(failRun.status, 1)

  const argRun = spawnSync(
    process.execPath,
    ['--import', preload, scriptPath, '--bogus'],
    {
      encoding: 'utf8',
      env: { ...process.env, MOCK_AST_GREP_OK: '1' },
    },
  )
  assert.equal(argRun.status, 2)
  assert.match(argRun.stderr, /unexpected argument/u)
})
