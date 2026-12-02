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

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface SpawnCall {
  args: readonly string[]
  command: string
}

interface UrlSchemeMockState {
  homedir: string
  logs: LogEntry[]
  repoRoot: string
  spawnCalls: SpawnCall[]
  spawnThrows: boolean
}

const tempBase = mkdtempSync(path.join(os.tmpdir(), 'vowen-url-scheme-test-'))
const tempHome = path.join(tempBase, 'home')
const tempRepo = path.join(tempBase, 'repo')
mkdirSync(tempHome, { recursive: true })
mkdirSync(tempRepo, { recursive: true })

const MOCK_KEY = Symbol.for('vowen.test.urlSchemeMocks')
const mockState: UrlSchemeMockState = {
  homedir: tempHome,
  logs: [],
  repoRoot: tempRepo,
  spawnCalls: [],
  spawnThrows: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:url-scheme-os') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realOs from 'node:os'
          const state = globalThis[Symbol.for('vowen.test.urlSchemeMocks')]
          export * from 'node:os'
          export function homedir() {
            return state.homedir
          }
          export default {
            ...realOs,
            homedir() {
              return state.homedir
            },
          }
        `,
      }
    }
    if (url === 'mock:url-scheme-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.urlSchemeMocks')]
          export function spawnSync(command, args) {
            state.spawnCalls.push({ command, args })
            if (state.spawnThrows) {
              throw new Error('lsregister unavailable')
            }
            return { status: 0 }
          }
        `,
      }
    }
    if (url === 'mock:url-scheme-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.urlSchemeMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:url-scheme-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.urlSchemeMocks')]
          export function getScriptLogger() {
            const record = level => message => {
              state.logs.push({ level, message })
            }
            return {
              error: record('error'),
              fail: record('fail'),
              info: record('info'),
              log: record('log'),
              success: record('success'),
              warn: record('warn'),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/setup/url-scheme.mts')) {
      if (specifier === 'node:os') {
        return { shortCircuit: true, url: 'mock:url-scheme-os' }
      }
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:url-scheme-child-process' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:url-scheme-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:url-scheme-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, registerMacos } =
  await import('../../../../.vowen/scripts/setup/url-scheme.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  rmSync(tempBase, { recursive: true, force: true })
})

function resetState(): void {
  mockState.logs.length = 0
  mockState.spawnCalls.length = 0
  mockState.spawnThrows = false
  rmSync(path.join(tempHome, '.vowen'), { recursive: true, force: true })
  rmSync(path.join(tempRepo, 'scripts'), { recursive: true, force: true })
}

async function withPlatform<T>(
  platform: NodeJS.Platform,
  fn: () => Promise<T> | T,
): Promise<T> {
  const desc = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: platform,
  })
  try {
    return await fn()
  } finally {
    if (desc) {
      Object.defineProperty(process, 'platform', desc)
    }
  }
}

test('main returns 0 and logs unsupported message on non-darwin platforms', async () => {
  resetState()
  const code = await withPlatform('linux', () => main())

  assert.equal(code, 0)
  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message:
        'URL scheme registration for x-vowen-security--vowen is not yet implemented for linux.',
    },
  ])
  assert.equal(mockState.spawnCalls.length, 0)
})

test('main returns 1 and logs failure when vowen-url-action.mts is missing', async () => {
  resetState()
  const code = await withPlatform('darwin', () => main())

  assert.equal(code, 1)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /vowen-url-action\.mts not found/u,
  )
  assert.equal(mockState.spawnCalls.length, 0)
})

test('main registers macOS app bundle and invokes lsregister when action script exists', async () => {
  resetState()
  const actionPath = path.join(
    tempRepo,
    'scripts',
    'vowen',
    'vowen-url-action.mts',
  )
  mkdirSync(path.dirname(actionPath), { recursive: true })
  writeFileSync(actionPath, '// stub action\n', 'utf8')

  const code = await withPlatform('darwin', () => main())
  assert.equal(code, 0)

  const appDir = path.join(tempHome, '.vowen', 'app', 'vowen-url-handler.app')
  const execPath = path.join(appDir, 'Contents', 'MacOS', 'vowen-url-handler')
  const plistPath = path.join(appDir, 'Contents', 'Info.plist')

  assert.equal(existsSync(execPath), true)
  assert.equal(existsSync(plistPath), true)

  const execContent = readFileSync(execPath, 'utf8')
  assert.match(execContent, /^#!\/bin\/sh/u)
  assert.ok(execContent.includes(actionPath))
  assert.equal(statSync(execPath).mode & 0o777, 0o755)

  const plistContent = readFileSync(plistPath, 'utf8')
  assert.ok(
    plistContent.includes('<string>dev.vowen.vowen-url-handler</string>'),
  )
  assert.ok(plistContent.includes('<string>x-vowen-security--vowen</string>'))

  assert.deepEqual(mockState.spawnCalls, [
    {
      args: [appDir],
      command:
        '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister',
    },
  ])
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'success')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Registered x-vowen-security--vowen:\/\//u,
  )
})

test('registerMacos succeeds even when lsregister spawnSync throws', () => {
  resetState()
  mockState.spawnThrows = true

  const registered = registerMacos()
  assert.equal(registered, true)
  assert.equal(mockState.spawnCalls.length, 1)
  const plistPath = path.join(
    tempHome,
    '.vowen',
    'app',
    'vowen-url-handler.app',
    'Contents',
    'Info.plist',
  )
  assert.equal(existsSync(plistPath), true)
})

test('CLI entrypoint executes main via isMainModule and supports --describe', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-url-scheme-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const cliHome = path.join(dir, 'home')
  const cliRepo = path.join(dir, 'repo')
  mkdirSync(cliHome, { recursive: true })
  mkdirSync(path.join(cliRepo, 'scripts', 'vowen'), {
    recursive: true,
  })
  writeFileSync(
    path.join(cliRepo, 'scripts', 'vowen', 'vowen-url-action.mts'),
    '// stub\n',
    'utf8',
  )

  const osMockPath = path.join(dir, 'os.mjs')
  const cpMockPath = path.join(dir, 'cp.mjs')
  const pathsMockPath = path.join(dir, 'paths.mjs')
  const outputMockPath = path.join(dir, 'output.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')
  const scriptPath = path.resolve(
    process.cwd(),
    '.vowen/scripts/setup/url-scheme.mts',
  )

  writeFileSync(
    osMockPath,
    `import * as realOs from 'node:os'
export * from 'node:os'
export function homedir() { return process.env.VOWEN_TEST_HOME }
export default { ...realOs, homedir() { return process.env.VOWEN_TEST_HOME } }
`,
  )
  writeFileSync(
    cpMockPath,
    `export function spawnSync() { return { status: 0 } }\n`,
  )
  writeFileSync(
    pathsMockPath,
    `export const REPO_ROOT = process.env.VOWEN_TEST_REPO\n`,
  )
  writeFileSync(
    outputMockPath,
    `export function getScriptLogger() {
  const noop = () => {}
  return { error: noop, fail: noop, info: noop, log: noop, success: noop, warn: noop }
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/setup/url-scheme.mts')) {
      if (specifier === 'node:os') return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(osMockPath).href)} }
      if (specifier === 'node:child_process') return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(cpMockPath).href)} }
      if (specifier === '../paths.mts') return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMockPath).href)} }
      if (specifier === '../process/script-output.mts') return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(outputMockPath).href)} }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const describeRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath, '--describe'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        VOWEN_TEST_HOME: cliHome,
        VOWEN_TEST_REPO: cliRepo,
      },
    },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  assert.match(describeRun.stdout, /x-vowen-security--vowen/u)

  const runRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        VOWEN_TEST_HOME: cliHome,
        VOWEN_TEST_REPO: cliRepo,
      },
    },
  )
  assert.equal(runRes.status, 0, runRes.stderr)
  if (process.platform === 'darwin') {
    assert.equal(
      existsSync(
        path.join(
          cliHome,
          '.vowen',
          'app',
          'vowen-url-handler.app',
          'Contents',
          'Info.plist',
        ),
      ),
      true,
    )
  }
})
