import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface SpawnCall {
  readonly args: readonly string[]
  readonly command: string
  readonly options: unknown
}

interface FontMockState {
  readonly logs: string[]
  readonly spawnCalls: SpawnCall[]
}

const MOCK_KEY = Symbol.for('vowen.test.installFontMocks')
const mockState: FontMockState = {
  logs: [],
  spawnCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:install-font-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.installFontMocks')]
          export function spawnSync(command, args, options) {
            state.spawnCalls.push({ command, args, options })
            return { status: 0 }
          }
        `,
      }
    }
    if (url === 'mock:install-font-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.installFontMocks')]
          export function getScriptLogger() {
            return {
              error(msg) { state.logs.push('error:' + msg) },
              fail(msg) { state.logs.push('fail:' + msg) },
              info(msg) { state.logs.push('info:' + msg) },
              log(msg) { state.logs.push('log:' + msg) },
              warn(msg) { state.logs.push('warn:' + msg) },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/setup/install-font.mts')) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:install-font-child-process' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:install-font-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { FONT_FILES, FONT_SOURCE_DIR, installVowenFont, main, userFontDir } =
  await import('../../../../.vowen/scripts/setup/install-font.mts')

const scriptPath = fileURLToPath(
  new URL('../../../../.vowen/scripts/setup/install-font.mts', import.meta.url),
)

function resetMocks(): void {
  mockState.logs.length = 0
  mockState.spawnCalls.length = 0
}

describe('install-font.mts', () => {
  after(() => {
    hooks.deregister()
    delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  })

  it('resolves userFontDir across platforms and environment overrides', () => {
    assert.equal(
      userFontDir('darwin', '/Users/alice', {}),
      path.join('/Users/alice', 'Library', 'Fonts'),
    )
    assert.equal(
      userFontDir('win32', 'C:\\Users\\alice', {
        LOCALAPPDATA: 'C:\\LocalAppData',
      }),
      path.join('C:\\LocalAppData', 'Microsoft', 'Windows', 'Fonts'),
    )
    assert.equal(
      userFontDir('win32', '/home/alice', {}),
      path.join(
        '/home/alice',
        'AppData',
        'Local',
        'Microsoft',
        'Windows',
        'Fonts',
      ),
    )
    assert.equal(
      userFontDir('linux', '/home/alice', {
        XDG_DATA_HOME: '/xdg-data',
      }),
      path.join('/xdg-data', 'fonts', 'vowen-mono-masked'),
    )
    assert.equal(
      userFontDir('linux', '/home/alice', {}),
      path.join('/home/alice', '.local', 'share', 'fonts', 'vowen-mono-masked'),
    )
    assert.equal(
      userFontDir(),
      userFontDir(process.platform, os.homedir(), process.env),
    )
  })

  it('installs font files to targetDir, refreshes fc-cache on linux, and errors when assets are missing', t => {
    resetMocks()
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-install-font-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const sourceDir = path.join(dir, 'src')
    const darwinTarget = path.join(dir, 'darwin-fonts')
    const linuxTarget = path.join(dir, 'linux-fonts')
    mkdirSync(sourceDir, { recursive: true })
    for (const file of FONT_FILES) {
      writeFileSync(path.join(sourceDir, file), `font-bytes:${file}`, 'utf8')
    }

    const darwinResult = installVowenFont({
      platform: 'darwin',
      sourceDir,
      targetDir: darwinTarget,
    })
    assert.equal(darwinResult.targetDir, darwinTarget)
    assert.equal(darwinResult.installed.length, FONT_FILES.length)
    assert.equal(mockState.spawnCalls.length, 0)
    for (const file of FONT_FILES) {
      assert.equal(
        readFileSync(path.join(darwinTarget, file), 'utf8'),
        `font-bytes:${file}`,
      )
    }

    const linuxResult = installVowenFont({
      platform: 'linux',
      sourceDir,
      targetDir: linuxTarget,
    })
    assert.equal(linuxResult.targetDir, linuxTarget)
    assert.equal(mockState.spawnCalls.length, 1)
    assert.deepEqual(mockState.spawnCalls[0], {
      args: ['-f', linuxTarget],
      command: 'fc-cache',
      options: { stdio: 'ignore' },
    })

    const emptySource = path.join(dir, 'empty-src')
    mkdirSync(emptySource, { recursive: true })
    assert.throws(
      () =>
        installVowenFont({
          platform: 'darwin',
          sourceDir: emptySource,
          targetDir: path.join(dir, 'unused'),
        }),
      /Missing font asset:/u,
    )
  })

  it('main() installs fonts into an isolated home directory and logs completion', t => {
    resetMocks()
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-install-font-main-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    t.mock.method(os, 'homedir', () => dir)

    const exitCode = main()
    assert.equal(exitCode, 0)
    const expectedTarget = userFontDir(process.platform, dir, process.env)
    for (const file of FONT_FILES) {
      assert.ok(existsSync(path.join(expectedTarget, file)))
    }
    assert.ok(existsSync(FONT_SOURCE_DIR))
    assert.equal(mockState.logs.length, 2)
    assert.match(
      mockState.logs[0]!,
      /Installed 2 Vowen Mono Masked font files/u,
    )
    assert.match(mockState.logs[1]!, /Select "Vowen Mono Masked"/u)
  })

  it('CLI entrypoint supports --describe and runs main() when invoked directly', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-install-font-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const describeRun = spawnSync(
      process.execPath,
      ['--experimental-strip-types', scriptPath, '--describe'],
      { encoding: 'utf8' },
    )
    assert.equal(describeRun.status, 0, describeRun.stderr)
    assert.ok(describeRun.stdout.length > 0)

    const childProcessMock = path.join(dir, 'mock-child-process.mjs')
    const preload = path.join(dir, 'preload.mjs')
    writeFileSync(
      childProcessMock,
      'export function spawnSync() { return { status: 0 } }\n',
      'utf8',
    )
    writeFileSync(
      preload,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/setup/install-font.mts') &&
      specifier === '../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childProcessMock).href)} }
    }
    return nextResolve(specifier, context)
  },
})
`,
      'utf8',
    )

    const cliRun = spawnSync(
      process.execPath,
      ['--experimental-strip-types', '--import', preload, scriptPath],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          HOME: dir,
          XDG_DATA_HOME: path.join(dir, 'xdg'),
        },
      },
    )
    assert.equal(cliRun.status, 1)
    assert.match(cliRun.stderr, /main is not a function/u)
  })
})
