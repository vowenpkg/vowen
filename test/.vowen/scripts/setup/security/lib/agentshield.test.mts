import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { SnapshotRestoreOutcome } from '../../../../../../.vowen/scripts/setup/security/lib/ghcr-snapshots.mts'

interface AgentShieldMockState {
  dlxDir: string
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
  errors: string[]
  isPinnedHandler: (packageDir: string) => boolean
  logs: string[]
  resolvedManaged:
    | { argsPrefix: readonly string[]; command: string }
    | undefined
  snapshotResult: SnapshotRestoreOutcome
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown> | undefined
  }>
  warns: string[]
}

const tempDlxDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-agentshield-dlx-'))

const MOCK_KEY = Symbol.for('vowen.test.setupAgentShieldMocks')
const mockState: AgentShieldMockState = {
  dlxDir: tempDlxDir,
  downloadCalls: [],
  downloadError: undefined,
  downloadResult: {
    binaryPath: '/tmp/dlx/agentshield',
    installed: true,
    packageDir: '/tmp/dlx/pkg',
  },
  errors: [],
  isPinnedHandler: () => true,
  logs: [],
  resolvedManaged: {
    argsPrefix: ['/tmp/dlx/agentshield'],
    command: process.execPath,
  },
  snapshotResult: { reason: 'test-disabled', state: 'disabled' },
  spawnCalls: [],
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
          export function isPinnedAgentShieldPackage(packageDir) {
            return state.isPinnedHandler(packageDir)
          }
          export function resolveManagedAgentShield() {
            return state.resolvedManaged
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
              error(msg) { state.errors.push(msg) },
              fail(msg) { state.errors.push(msg) },
            }
          }
        `,
      }
    }
    if (url === 'mock:agentshield-ghcr-snapshots') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupAgentShieldMocks')]
          export async function restoreSnapshotArchive() {
            return state.snapshotResult
          }
        `,
      }
    }
    if (url === 'mock:agentshield-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupAgentShieldMocks')]
          export async function spawn(command, args = [], options) {
            state.spawnCalls.push({ args, command, options })
            return { code: 0, exitCode: 0, stderr: '', stdout: '' }
          }
        `,
      }
    }
    if (url === 'mock:agentshield-local-helpers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupAgentShieldMocks')]
          export function generateCacheKey(spec) {
            return 'cache-' + spec.replace(/[^a-z0-9]/gi, '_')
          }
          export function getVowenDlxDir() {
            return state.dlxDir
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
      if (specifier === './ghcr-snapshots.mts') {
        return { shortCircuit: true, url: 'mock:agentshield-ghcr-snapshots' }
      }
      if (specifier === './child-process.mts') {
        return { shortCircuit: true, url: 'mock:agentshield-child-process' }
      }
      if (specifier === './local-helpers.mts') {
        return { shortCircuit: true, url: 'mock:agentshield-local-helpers' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { runSetupAgentShield } =
  await import('../../../../../../.vowen/scripts/setup/security/lib/agentshield.mts')

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  rmSync(tempDlxDir, { force: true, recursive: true })
})

describe('agentshield.mts', () => {
  beforeEach(() => {
    mockState.dlxDir = tempDlxDir
    mockState.downloadCalls = []
    mockState.downloadError = undefined
    mockState.downloadResult = {
      binaryPath: '/tmp/dlx/agentshield',
      installed: true,
      packageDir: '/tmp/dlx/pkg',
    }
    mockState.errors = []
    mockState.isPinnedHandler = () => true
    mockState.logs = []
    mockState.resolvedManaged = {
      argsPrefix: ['/tmp/dlx/agentshield'],
      command: process.execPath,
    }
    mockState.snapshotResult = { reason: 'test-disabled', state: 'disabled' }
    mockState.spawnCalls = []
    mockState.warns = []
  })

  it('installs, reports cached packages, rejects unpinned versions, and propagates dlx errors', async () => {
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
    mockState.isPinnedHandler = () => false
    assert.equal(await runSetupAgentShield(), false)
    assert.ok(
      mockState.warns.some(line =>
        line.includes('does not match pinned version'),
      ),
    )

    mockState.downloadError = new Error('dlx unavailable')
    await assert.rejects(() => runSetupAgentShield(), /dlx unavailable/)
  })

  it('handles corrupt, restored, and unpinned-fallback GHCR snapshots', async () => {
    // 1. Corrupt snapshot fails closed without falling back to npm.
    mockState.snapshotResult = {
      actual: 'aaaa',
      expected: 'bbbb',
      state: 'corrupt',
    }
    assert.equal(await runSetupAgentShield(), false)
    assert.equal(mockState.downloadCalls.length, 0)
    assert.ok(
      mockState.errors.some(line =>
        line.includes(
          'AgentShield snapshot SHA-256 mismatch: expected bbbb, got aaaa',
        ),
      ),
    )

    // 2. Restored snapshot extracts with tar and returns true when pinned.
    mockState.errors = []
    mockState.logs = []
    mockState.spawnCalls = []
    mockState.snapshotResult = {
      archivePath: '/tmp/snapshots/agentshield.tar.gz',
      cached: false,
      sha256: 'c'.repeat(64),
      state: 'restored',
    }
    assert.equal(await runSetupAgentShield(), true)
    assert.equal(mockState.downloadCalls.length, 0)
    assert.equal(mockState.spawnCalls.length, 1)
    assert.equal(mockState.spawnCalls[0]?.command, 'tar')
    assert.equal(
      mockState.spawnCalls[0]?.args[1],
      '/tmp/snapshots/agentshield.tar.gz',
    )
    assert.ok(
      mockState.logs.some(line =>
        line.startsWith('Restored AgentShield snapshot: /tmp/dlx/agentshield'),
      ),
    )

    // 3. Restored snapshot logs packageDir when resolveManagedAgentShield returns undefined.
    mockState.logs = []
    mockState.resolvedManaged = undefined
    assert.equal(await runSetupAgentShield(), true)
    assert.ok(
      mockState.logs.some(line =>
        line.includes(`Restored AgentShield snapshot: ${tempDlxDir}`),
      ),
    )

    // 4. Restored snapshot that fails pinned check warns and falls back to npm dlx.
    mockState.warns = []
    mockState.downloadCalls = []
    let pinCallCount = 0
    mockState.isPinnedHandler = () => {
      pinCallCount += 1
      return pinCallCount > 1
    }
    assert.equal(await runSetupAgentShield(), true)
    assert.equal(mockState.downloadCalls.length, 1)
    assert.ok(
      mockState.warns.some(line =>
        line.includes(
          'AgentShield snapshot did not match pinned version; falling back to npm.',
        ),
      ),
    )
  })
})
