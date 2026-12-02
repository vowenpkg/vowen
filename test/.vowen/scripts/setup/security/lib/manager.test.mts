import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { after, describe, it } from 'node:test'

import type { ToolEntry } from '../../../../../../.vowen/scripts/setup/security/lib/tool-config.mts'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown> | undefined
}

interface ManagerMockState {
  errors: string[]
  logs: string[]
  platformResult: {
    entry: { asset: string; integrity?: string } | undefined
    platformKey: string
  }
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
  ) => { code: number; exitCode: number; stderr: string; stdout: string }
  stdioResult: unknown
  whichMap: Record<string, string | null>
}

const MOCK_KEY = Symbol.for('vowen.test.managerMocks')
const mockState: ManagerMockState = {
  errors: [],
  logs: [],
  platformResult: {
    entry: undefined,
    platformKey: 'darwin-arm64',
  },
  spawnCalls: [],
  spawnHandler: () => ({ code: 0, exitCode: 0, stderr: '', stdout: '' }),
  stdioResult: 'inherit',
  whichMap: {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:manager-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.managerMocks')]
          export function getScriptLogger() {
            return {
              error(msg) { state.errors.push(msg) },
              fail(msg) { state.errors.push(msg) },
              info(msg) { state.logs.push(msg) },
              log(msg) { state.logs.push(msg) },
              warn(msg) { state.errors.push(msg) },
            }
          }
          export function scriptStdio(stdio) {
            return state.stdioResult ?? stdio
          }
        `,
      }
    }
    if (url === 'mock:manager-executable') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.managerMocks')]
          export function whichSync(command) {
            return state.whichMap[command] ?? null
          }
        `,
      }
    }
    if (url === 'mock:manager-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.managerMocks')]
          export async function spawn(command, args, options) {
            state.spawnCalls.push({ args, command, options })
            return state.spawnHandler(command, args)
          }
        `,
      }
    }
    if (url === 'mock:manager-installers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.managerMocks')]
          export function releaseTag(v) { return v }
          export function resolvePlatformEntry() {
            return state.platformResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/security/lib/manager.mts',
      )
    ) {
      if (specifier === '../../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:manager-script-output' }
      }
      if (specifier === './executable.mts') {
        return { shortCircuit: true, url: 'mock:manager-executable' }
      }
      if (specifier === './child-process.mts') {
        return { shortCircuit: true, url: 'mock:manager-child-process' }
      }
      if (specifier === './installers.mts') {
        return { shortCircuit: true, url: 'mock:manager-installers' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { runSetupManagerTool } =
  await import('../../../../../../.vowen/scripts/setup/security/lib/manager.mts')

function resetMocks(): void {
  mockState.errors = []
  mockState.logs = []
  mockState.platformResult = {
    entry: undefined,
    platformKey: 'darwin-arm64',
  }
  mockState.spawnCalls = []
  mockState.spawnHandler = () => ({
    code: 0,
    exitCode: 0,
    stderr: '',
    stdout: '',
  })
  mockState.stdioResult = 'inherit'
  mockState.whichMap = {}
}

function asToolEntry(value: Record<string, unknown>): ToolEntry {
  return value as unknown as ToolEntry
}

describe('manager.mts', () => {
  after(() => {
    hooks.deregister()
    delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  })

  it('rejects entries missing manager or version', async () => {
    resetMocks()
    assert.equal(
      await runSetupManagerTool({
        displayName: 'MissingManager',
        name: 'missing-manager',
        tool: asToolEntry({ version: '1.0.0' }),
      }),
      false,
    )
    assert.match(mockState.errors[0] ?? '', /missing `manager`/u)

    resetMocks()
    assert.equal(
      await runSetupManagerTool({
        displayName: 'MissingVersion',
        name: 'missing-version',
        tool: asToolEntry({ manager: 'rustup' }),
      }),
      false,
    )
    assert.match(mockState.errors[0] ?? '', /missing `version`/u)
  })

  it('handles platforms lookup failure and success', async () => {
    resetMocks()
    mockState.platformResult = { entry: undefined, platformKey: 'darwin-arm64' }
    assert.equal(
      await runSetupManagerTool({
        displayName: 'WithPlatforms',
        name: 'with-platforms',
        tool: asToolEntry({
          manager: 'volta',
          platforms: {},
          version: '1.0.0',
        }),
      }),
      false,
    )
    assert.match(mockState.errors[0] ?? '', /no platform asset for/u)

    resetMocks()
    mockState.platformResult = {
      entry: {
        asset: 'volta-1.0.0.tar.gz',
        integrity: 'sha512-abcdefghijklmnopqrstuvwxyz',
      },
      platformKey: 'darwin-arm64',
    }
    assert.equal(
      await runSetupManagerTool({
        displayName: 'WithPlatforms',
        name: 'with-platforms',
        tool: asToolEntry({
          manager: 'volta',
          platforms: { 'darwin-arm64': {} },
          version: '1.0.0',
        }),
      }),
      false,
    )
    assert.ok(
      mockState.logs.some(line =>
        line.includes('Platform asset: volta-1.0.0.tar.gz'),
      ),
    )
    assert.ok(
      mockState.errors.some(line =>
        line.includes('manager "volta" not yet implemented'),
      ),
    )
  })

  it('installs via rustup when rustc matches, when rustup is missing, and when rustup installs', async () => {
    resetMocks()
    mockState.whichMap = { rustc: '/usr/bin/rustc' }
    mockState.spawnHandler = () => ({
      code: 0,
      exitCode: 0,
      stderr: '',
      stdout: 'rustc 1.80.0 (abcd 2024-07-01)\n',
    })
    assert.equal(
      await runSetupManagerTool({
        displayName: 'Rust',
        name: 'rust',
        tool: asToolEntry({ manager: 'rustup', version: '1.80.0' }),
      }),
      true,
    )
    assert.ok(
      mockState.logs.some(line =>
        line.includes('Found rustc at version 1.80.0'),
      ),
    )

    resetMocks()
    mockState.whichMap = { rustc: '/usr/bin/rustc' }
    mockState.spawnHandler = () => ({
      code: 0,
      exitCode: 0,
      stderr: '',
      stdout: 'rustc 1.79.0',
    })
    assert.equal(
      await runSetupManagerTool({
        displayName: 'Rust',
        name: 'rust',
        tool: asToolEntry({ manager: 'rustup', version: '1.80.0' }),
      }),
      false,
    )
    assert.ok(
      mockState.errors.some(line => line.includes('rustup not on PATH')),
    )

    resetMocks()
    mockState.whichMap = { rustup: '/usr/bin/rustup' }
    assert.equal(
      await runSetupManagerTool({
        displayName: 'Rust',
        name: 'rust',
        tool: asToolEntry({ manager: 'rustup', version: '1.80.0' }),
      }),
      true,
    )
    assert.deepEqual(mockState.spawnCalls[0], {
      args: ['install', '1.80.0'],
      command: '/usr/bin/rustup',
      options: { stdio: 'inherit' },
    })
  })

  it('handles nvm and fnm node managers', async () => {
    resetMocks()
    assert.equal(
      await runSetupManagerTool({
        displayName: 'Node',
        name: 'node',
        tool: asToolEntry({ manager: 'nvm', version: '22.0.0' }),
      }),
      false,
    )
    assert.ok(mockState.errors.some(line => line.includes('nvm not on PATH')))

    resetMocks()
    mockState.whichMap = { nvm: '/usr/bin/nvm' }
    assert.equal(
      await runSetupManagerTool({
        displayName: 'Node',
        name: 'node',
        tool: asToolEntry({ manager: 'nvm', version: '22.0.0' }),
      }),
      false,
    )
    assert.ok(
      mockState.errors.some(line =>
        line.includes('nvm is on PATH but node is not'),
      ),
    )

    resetMocks()
    mockState.whichMap = { node: '/usr/bin/node', nvm: '/usr/bin/nvm' }
    assert.equal(
      await runSetupManagerTool({
        displayName: 'Node',
        name: 'node',
        tool: asToolEntry({ manager: 'nvm', version: '22.0.0' }),
      }),
      true,
    )
    assert.ok(mockState.logs.some(line => line.includes('Node found at:')))

    resetMocks()
    mockState.whichMap = { fnm: '/usr/bin/fnm' }
    assert.equal(
      await runSetupManagerTool({
        displayName: 'Node',
        name: 'node',
        tool: asToolEntry({ manager: 'fnm', version: '22.0.0' }),
      }),
      true,
    )
    assert.equal(mockState.spawnCalls.length, 2)
    assert.deepEqual(mockState.spawnCalls[0]?.args, [
      'install',
      '22.0.0',
      '--silent',
    ])
    assert.deepEqual(mockState.spawnCalls[1]?.args, [
      'use',
      '22.0.0',
      '--silent',
    ])
  })

  it('handles uv and go version checks', async () => {
    resetMocks()
    mockState.whichMap = { uv: '/usr/bin/uv' }
    mockState.spawnHandler = () => ({
      code: 0,
      exitCode: 0,
      stderr: '',
      stdout: 'uv 0.5.1',
    })
    assert.equal(
      await runSetupManagerTool({
        displayName: 'UV',
        name: 'uv',
        tool: asToolEntry({ manager: 'uv', version: '0.5.1' }),
      }),
      true,
    )

    resetMocks()
    mockState.whichMap = { uv: '/usr/bin/uv' }
    mockState.spawnHandler = () => ({
      code: 0,
      exitCode: 0,
      stderr: '',
      stdout: 'uv 0.4.0',
    })
    assert.equal(
      await runSetupManagerTool({
        displayName: 'UV',
        name: 'uv',
        tool: asToolEntry({ manager: 'uv', version: '0.5.1' }),
      }),
      false,
    )
    assert.ok(
      mockState.errors.some(line =>
        line.includes('uv not on PATH at version 0.5.1'),
      ),
    )

    resetMocks()
    mockState.whichMap = { go: '/usr/bin/go' }
    mockState.spawnHandler = () => ({
      code: 0,
      exitCode: 0,
      stderr: '',
      stdout: 'go version go1.23.4 darwin/arm64',
    })
    assert.equal(
      await runSetupManagerTool({
        displayName: 'Go',
        name: 'go',
        tool: asToolEntry({ manager: 'go', version: '1.23.4' }),
      }),
      true,
    )

    resetMocks()
    assert.equal(
      await runSetupManagerTool({
        displayName: 'Go',
        name: 'go',
        tool: asToolEntry({ manager: 'go', version: '1.23.4' }),
      }),
      false,
    )
    assert.ok(
      mockState.errors.some(line =>
        line.includes('go not on PATH at version 1.23.4'),
      ),
    )
  })

  it('rejects unimplemented and unknown managers', async () => {
    for (const manager of ['volta', 'mise', 'asdf']) {
      resetMocks()
      assert.equal(
        await runSetupManagerTool({
          displayName: manager,
          name: manager,
          tool: asToolEntry({ manager, version: '1.0.0' }),
        }),
        false,
      )
      assert.ok(
        mockState.errors.some(line =>
          line.includes(`manager "${manager}" not yet implemented`),
        ),
      )
    }

    resetMocks()
    assert.equal(
      await runSetupManagerTool({
        displayName: 'Custom',
        name: 'custom',
        tool: asToolEntry({ manager: 'bogus', version: '1.0.0' }),
      }),
      false,
    )
    assert.ok(
      mockState.errors.some(line => line.includes('unknown manager "bogus"')),
    )
  })
})
