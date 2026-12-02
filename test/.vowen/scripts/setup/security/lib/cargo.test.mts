import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  CargoToolEntry,
  ToolEntry,
} from '../../../../../../.vowen/scripts/setup/security/lib/tool-config.mts'

interface CargoMockState {
  errors: string[]
  logs: string[]
  spawnCalls: Array<{ args: readonly string[]; command: string }>
  spawnHandler: (
    command: string,
    args: readonly string[],
  ) => Promise<{
    code: number
    exitCode: number
    stderr: string
    stdout: string
  }>
  whichHandler: (command: string) => string | null
}

const MOCK_KEY = Symbol.for('vowen.test.setupCargoMocks')
const mockState: CargoMockState = {
  errors: [],
  logs: [],
  spawnCalls: [],
  spawnHandler: async () => ({ code: 0, exitCode: 0, stderr: '', stdout: '' }),
  whichHandler: () => null,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const cargoUrl = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/setup/security/lib/cargo.mts'),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cargo-executable') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupCargoMocks')]
          export function whichSync(command) {
            return state.whichHandler(command)
          }
        `,
      }
    }
    if (url === 'mock:cargo-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupCargoMocks')]
          export async function spawn(command, args) {
            state.spawnCalls.push({ command, args })
            return await state.spawnHandler(command, args)
          }
        `,
      }
    }
    if (url === 'mock:cargo-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupCargoMocks')]
          export function getScriptLogger() {
            return {
              info(msg) { state.logs.push(msg) },
              log(msg) { state.logs.push(msg) },
              warn(msg) { state.errors.push(msg) },
              error(msg) { state.errors.push(msg) },
              fail(msg) { state.errors.push(msg) },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === cargoUrl) {
      if (specifier === './executable.mts') {
        return { shortCircuit: true, url: 'mock:cargo-executable' }
      }
      if (specifier === './child-process.mts') {
        return { shortCircuit: true, url: 'mock:cargo-child-process' }
      }
      if (specifier === '../../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:cargo-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { checkCargoToolVersion, runSetupCargoInstallTool } =
  await import('../../../../../../.vowen/scripts/setup/security/lib/cargo.mts')

function resetLogs(): void {
  mockState.errors = []
  mockState.logs = []
  mockState.spawnCalls = []
}

describe('cargo.mts', () => {
  it('checks installed cargo tool versions via spawn', async () => {
    resetLogs()
    mockState.spawnHandler = async () => ({
      code: 0,
      exitCode: 0,
      stderr: '',
      stdout: 'cargo-fixit 0.4.1\n',
    })
    assert.equal(await checkCargoToolVersion('cargo-fixit', '0.4.1'), true)
    assert.equal(await checkCargoToolVersion('cargo-fixit', '0.5.0'), false)

    mockState.spawnHandler = async () => {
      throw new Error('not found')
    }
    assert.equal(await checkCargoToolVersion('cargo-fixit', '0.4.1'), false)
  })

  it('validates cargo tool config fields', async () => {
    resetLogs()
    const nonCargo = {
      origin: 'system',
      version: '1.0.0',
    } as unknown as ToolEntry
    assert.equal(
      await runSetupCargoInstallTool({
        displayName: 'Fixit',
        name: 'cargo-fixit',
        tool: nonCargo,
      }),
      false,
    )
    assert.ok(
      mockState.errors.some(line =>
        line.includes('expected cargo origin in external-tools.json'),
      ),
    )

    resetLogs()
    assert.equal(
      await runSetupCargoInstallTool({
        displayName: 'Fixit',
        name: 'cargo-fixit',
        tool: {
          crate: '',
          origin: 'cargo',
          version: '0.4.1',
        } as CargoToolEntry,
      }),
      false,
    )
    assert.ok(mockState.errors.some(line => line.includes('missing `crate`')))

    resetLogs()
    assert.equal(
      await runSetupCargoInstallTool({
        displayName: 'Fixit',
        name: 'cargo-fixit',
        tool: {
          crate: 'cargo-fixit',
          origin: 'cargo',
          version: '',
        } as CargoToolEntry,
      }),
      false,
    )
    assert.ok(mockState.errors.some(line => line.includes('missing `version`')))
  })

  it('short-circuits when pinned binary is already on PATH, or fails cleanly on missing cargo / install errors', async () => {
    const tool = {
      binary: 'cargo-fixit',
      crate: 'cargo-fixit',
      origin: 'cargo',
      version: '0.4.1',
    } as unknown as ToolEntry

    // Already on PATH at pinned version
    resetLogs()
    mockState.whichHandler = cmd =>
      cmd === 'cargo-fixit' ? '/usr/local/bin/cargo-fixit' : null
    mockState.spawnHandler = async () => ({
      code: 0,
      exitCode: 0,
      stderr: '',
      stdout: 'cargo-fixit 0.4.1\n',
    })
    assert.equal(
      await runSetupCargoInstallTool({
        displayName: 'Fixit',
        name: 'cargo-fixit',
        tool,
      }),
      true,
    )
    assert.ok(
      mockState.logs.some(line =>
        line.includes('Found on PATH at version 0.4.1'),
      ),
    )

    // Found on PATH with wrong version, and cargo is missing
    resetLogs()
    mockState.whichHandler = cmd =>
      cmd === 'cargo-fixit' ? '/usr/local/bin/cargo-fixit' : null
    mockState.spawnHandler = async () => ({
      code: 0,
      exitCode: 0,
      stderr: '',
      stdout: 'cargo-fixit 0.3.0\n',
    })
    assert.equal(
      await runSetupCargoInstallTool({
        displayName: 'Fixit',
        name: 'cargo-fixit',
        tool,
      }),
      false,
    )
    assert.ok(
      mockState.logs.some(line =>
        line.includes('version differs — reinstalling'),
      ),
    )
    assert.ok(mockState.errors.some(line => line.includes('cargo not on PATH')))

    // cargo install fails
    resetLogs()
    mockState.whichHandler = cmd => (cmd === 'cargo' ? '/usr/bin/cargo' : null)
    mockState.spawnHandler = async () => {
      throw new Error('compile error')
    }
    assert.equal(
      await runSetupCargoInstallTool({
        displayName: 'Fixit',
        name: 'cargo-fixit',
        tool: {
          crate: 'cargo-fixit',
          origin: 'cargo',
          version: '0.4.1',
        } as CargoToolEntry,
      }),
      false,
    )
    assert.ok(
      mockState.errors.some(line =>
        line.includes('cargo install cargo-fixit@0.4.1 --locked failed'),
      ),
    )

    // cargo install succeeds, but binary is not on PATH afterward
    resetLogs()
    mockState.whichHandler = cmd => (cmd === 'cargo' ? '/usr/bin/cargo' : null)
    mockState.spawnHandler = async () => ({
      code: 0,
      exitCode: 0,
      stderr: '',
      stdout: '',
    })
    assert.equal(
      await runSetupCargoInstallTool({
        displayName: 'Fixit',
        name: 'cargo-fixit',
        tool,
      }),
      false,
    )
    assert.ok(
      mockState.errors.some(line =>
        line.includes(
          'cargo install succeeded but `cargo-fixit` is not on PATH',
        ),
      ),
    )

    // cargo install succeeds and binary is on PATH, but --version mismatches
    resetLogs()
    let lookCount = 0
    mockState.whichHandler = cmd => {
      if (cmd === 'cargo') {
        return '/usr/bin/cargo'
      }
      lookCount += 1
      return lookCount === 1 ? null : '/home/user/.cargo/bin/cargo-fixit'
    }
    mockState.spawnHandler = async (_cmd, args) => {
      if (args[0] === '--version') {
        return { code: 0, exitCode: 0, stderr: '', stdout: 'cargo-fixit 0.1.0' }
      }
      return { code: 0, exitCode: 0, stderr: '', stdout: '' }
    }
    assert.equal(
      await runSetupCargoInstallTool({
        displayName: 'Fixit',
        name: 'cargo-fixit',
        tool,
      }),
      false,
    )
    assert.ok(
      mockState.errors.some(line => line.includes('does not contain 0.4.1')),
    )

    // Full successful install path
    resetLogs()
    lookCount = 0
    mockState.whichHandler = cmd => {
      if (cmd === 'cargo') {
        return '/usr/bin/cargo'
      }
      lookCount += 1
      return lookCount === 1 ? null : '/home/user/.cargo/bin/cargo-fixit'
    }
    mockState.spawnHandler = async (_cmd, args) => {
      if (args[0] === '--version') {
        return { code: 0, exitCode: 0, stderr: '', stdout: 'cargo-fixit 0.4.1' }
      }
      return { code: 0, exitCode: 0, stderr: '', stdout: '' }
    }
    assert.equal(
      await runSetupCargoInstallTool({
        displayName: 'Fixit',
        name: 'cargo-fixit',
        tool,
      }),
      true,
    )
    assert.ok(
      mockState.logs.some(line =>
        line.includes('Installed: /home/user/.cargo/bin/cargo-fixit (0.4.1)'),
      ),
    )

    hooks.deregister()
  })
})
