import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface AgentShieldMockState {
  downloadCalls: Array<{
    binaryName?: string | undefined
    hash?: string | undefined
    spec: string
  }>
  downloadError: Error | undefined
  downloadResult: {
    binaryPath: string
    installed: boolean
    packageDir: string
  }
  isPinnedResult: boolean
  logs: string[]
  warns: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.setupAgentShieldMocks')
const mockState: AgentShieldMockState = {
  downloadCalls: [],
  downloadError: undefined,
  downloadResult: {
    binaryPath: '/tmp/dlx/agentshield',
    installed: true,
    packageDir: '/tmp/dlx/pkg',
  },
  isPinnedResult: true,
  logs: [],
  warns: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const agentshieldUrl = pathToFileURL(
  path.resolve(
    process.cwd(),
    '.vowen/scripts/setup/security/lib/agentshield.mts',
  ),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:agentshield-npm-dlx') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupAgentShieldMocks')]
          export async function downloadNpmPackage(options) {
            state.downloadCalls.push(options)
            if (state.downloadError) {
              throw state.downloadError
            }
            return state.downloadResult
          }
        `,
      }
    }
    if (url === 'mock:agentshield-managed-scanners') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupAgentShieldMocks')]
          export function agentShieldPackageSpec() {
            return '@anthropic-ai/agentshield@1.0.0'
          }
          export function isPinnedAgentShieldPackage() {
            return state.isPinnedResult
          }
        `,
      }
    }
    if (url === 'mock:agentshield-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupAgentShieldMocks')]
          export function getScriptLogger() {
            return {
              info(msg) { state.logs.push(msg) },
              log(msg) { state.logs.push(msg) },
              warn(msg) { state.warns.push(msg) },
              error(msg) { state.warns.push(msg) },
              fail(msg) { state.warns.push(msg) },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === agentshieldUrl) {
      if (specifier === './npm-dlx.mts') {
        return { shortCircuit: true, url: 'mock:agentshield-npm-dlx' }
      }
      if (specifier === './managed-scanners.mts') {
        return {
          shortCircuit: true,
          url: 'mock:agentshield-managed-scanners',
        }
      }
      if (specifier === '../../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:agentshield-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { runSetupAgentShield } =
  await import('../../../../../../.vowen/scripts/setup/security/lib/agentshield.mts')

describe('agentshield.mts', () => {
  it('installs, reports cached packages, rejects unpinned versions, and propagates dlx errors', async () => {
    mockState.downloadCalls = []
    mockState.downloadError = undefined
    mockState.isPinnedResult = true
    mockState.logs = []
    mockState.warns = []
    mockState.downloadResult = {
      binaryPath: '/tmp/dlx/agentshield',
      installed: true,
      packageDir: '/tmp/dlx/pkg',
    }

    assert.equal(await runSetupAgentShield(), true)
    assert.equal(mockState.downloadCalls.length, 1)
    assert.equal(mockState.downloadCalls[0]?.binaryName, 'agentshield')
    assert.ok(
      mockState.logs.some(line =>
        line.startsWith('Installed: /tmp/dlx/agentshield'),
      ),
    )

    mockState.logs = []
    mockState.downloadResult = {
      binaryPath: '/tmp/dlx/agentshield',
      installed: false,
      packageDir: '/tmp/dlx/pkg',
    }
    assert.equal(await runSetupAgentShield(), true)
    assert.ok(
      mockState.logs.some(line =>
        line.startsWith('Cached: /tmp/dlx/agentshield'),
      ),
    )

    mockState.warns = []
    mockState.isPinnedResult = false
    assert.equal(await runSetupAgentShield(), false)
    assert.ok(
      mockState.warns.some(line =>
        line.includes('does not match pinned version'),
      ),
    )

    mockState.downloadError = new Error('dlx unavailable')
    await assert.rejects(() => runSetupAgentShield(), /dlx unavailable/)

    hooks.deregister()
  })
})
