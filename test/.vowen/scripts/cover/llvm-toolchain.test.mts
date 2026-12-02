import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { LaneCommandRunner } from '../../../../.vowen/scripts/cover/lane-contract.mts'

interface ToolEntry {
  origin: 'gh-asset' | 'system'
  version?: string
}

interface LlvmMockState {
  entry: ToolEntry | undefined
  ensureResult: {
    available: boolean
    binPath: string | undefined
    error?: string | undefined
  }
  loadCalls: string[]
  ensureCalls: Array<{ name: string; repoRoot: string | undefined }>
}

const MOCK_KEY = Symbol.for('vowen.test.llvmToolchainMocks')
const mockState: LlvmMockState = {
  entry: undefined,
  ensureResult: { available: false, binPath: undefined },
  loadCalls: [],
  ensureCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:llvm-manager') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.llvmToolchainMocks')]
          export function loadToolsConfig(options = {}) {
            state.loadCalls.push(options.repoRoot)
            const tools = new Map()
            if (state.entry !== undefined) {
              tools.set('llvm', state.entry)
            }
            return { tools }
          }
          export async function ensureTool(name, options = {}) {
            state.ensureCalls.push({ name, repoRoot: options.repoRoot })
            return state.ensureResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/cover/llvm-toolchain.mts') &&
      specifier === '../external-tools/manager.mts'
    ) {
      return { shortCircuit: true, url: 'mock:llvm-manager' }
    }
    return nextResolve(specifier, context)
  },
})

const { ensureLlvmCoverageTools } =
  await import('../../../../.vowen/scripts/cover/llvm-toolchain.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function setupTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-llvm-toolchain-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mockState.loadCalls.length = 0
  mockState.ensureCalls.length = 0
  return dir
}

function createFakeBinaries(
  dir: string,
  names: readonly string[],
  versionText = '19.1.0',
): void {
  for (const name of names) {
    const filePath = path.join(dir, name)
    writeFileSync(
      filePath,
      `#!/bin/sh\necho "clang version ${versionText}"\n`,
      'utf8',
    )
    chmodSync(filePath, 0o755)
  }
}

test('ensureLlvmCoverageTools rejects missing, non-gh-asset, or unversioned llvm config', async t => {
  const repoRoot = setupTempDir(t)

  mockState.entry = undefined
  await assert.rejects(() => ensureLlvmCoverageTools(repoRoot), {
    message: /missing from the external-tools registry/,
  })

  mockState.entry = { origin: 'system', version: '19.1.0' }
  await assert.rejects(() => ensureLlvmCoverageTools(repoRoot), {
    message: /missing from the external-tools registry/,
  })

  mockState.entry = { origin: 'gh-asset', version: '' }
  await assert.rejects(() => ensureLlvmCoverageTools(repoRoot), {
    message: /missing from the external-tools registry/,
  })
})

test('ensureLlvmCoverageTools rejects failed installation or non-absolute binPath', async t => {
  const repoRoot = setupTempDir(t)
  mockState.entry = { origin: 'gh-asset', version: '19.1.0' }

  mockState.ensureResult = {
    available: false,
    binPath: undefined,
    error: 'download failed',
  }
  await assert.rejects(() => ensureLlvmCoverageTools(repoRoot), {
    message: /installation failed.*download failed/,
  })

  mockState.ensureResult = {
    available: true,
    binPath: undefined,
  }
  await assert.rejects(() => ensureLlvmCoverageTools(repoRoot), {
    message: /no absolute compiler path/,
  })

  mockState.ensureResult = {
    available: true,
    binPath: 'relative/clang',
  }
  await assert.rejects(() => ensureLlvmCoverageTools(repoRoot), {
    message: /no absolute compiler path/,
  })
})

test('ensureLlvmCoverageTools rejects missing sibling executable or version/runner failures', async t => {
  const repoRoot = setupTempDir(t)
  const binDir = path.join(repoRoot, 'bin')
  const clangPath = path.join(binDir, 'clang')
  mockState.entry = { origin: 'gh-asset', version: '19.1.0' }
  mockState.ensureResult = { available: true, binPath: clangPath }

  await assert.rejects(
    () =>
      ensureLlvmCoverageTools(repoRoot, {
        runner: async () => ({
          exitCode: 0,
          stdout: 'clang version 19.1.0',
          stderr: '',
          timedOut: false,
        }),
      }),
    { message: /toolchain is incomplete/ },
  )

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-llvm-bins-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  createFakeBinaries(dir, ['clang', 'clang++', 'llvm-cov', 'llvm-profdata'])
  mockState.ensureResult = {
    available: true,
    binPath: path.join(dir, 'clang'),
  }

  const failingRunners: Array<{ runner: LaneCommandRunner; pattern: RegExp }> =
    [
      {
        runner: async () => ({
          exitCode: 1,
          stdout: 'clang version 19.1.0',
          stderr: 'err',
          timedOut: false,
        }),
        pattern: /version mismatch.*saw 19\.1\.0, wanted 19\.1\.0/,
      },
      {
        runner: async () => ({
          exitCode: 0,
          stdout: 'clang version 19.1.0',
          stderr: '',
          timedOut: true,
        }),
        pattern: /version mismatch.*saw 19\.1\.0, wanted 19\.1\.0/,
      },
      {
        runner: async () => ({
          exitCode: 0,
          stdout: 'clang version 18.0.0',
          stderr: '',
          timedOut: false,
        }),
        pattern: /version mismatch.*saw 18\.0\.0, wanted 19\.1\.0/,
      },
      {
        runner: async () => ({
          exitCode: 0,
          stdout: 'no version string here',
          stderr: '',
          timedOut: false,
        }),
        pattern: /version mismatch.*saw no version, wanted 19\.1\.0/,
      },
    ]

  for (const { runner, pattern } of failingRunners) {
    await assert.rejects(() => ensureLlvmCoverageTools(repoRoot, { runner }), {
      message: pattern,
    })
  }
})

test('ensureLlvmCoverageTools verifies POSIX and .exe toolchains and supports default runner', async t => {
  const repoRoot = setupTempDir(t)
  const posixDir = path.join(repoRoot, 'posix')
  const exeDir = path.join(repoRoot, 'win')
  const { mkdirSync } = await import('node:fs')
  mkdirSync(posixDir, { recursive: true })
  mkdirSync(exeDir, { recursive: true })

  createFakeBinaries(posixDir, [
    'clang',
    'clang++',
    'llvm-cov',
    'llvm-profdata',
  ])
  createFakeBinaries(exeDir, [
    'clang.exe',
    'clang++.exe',
    'llvm-cov.exe',
    'llvm-profdata.exe',
  ])

  mockState.entry = { origin: 'gh-asset', version: '19.1.0' }
  mockState.ensureResult = {
    available: true,
    binPath: path.join(posixDir, 'clang'),
  }

  const posixTools = await ensureLlvmCoverageTools(repoRoot)
  assert.deepEqual(posixTools, {
    clang: path.join(posixDir, 'clang'),
    clangxx: path.join(posixDir, 'clang++'),
    llvmCov: path.join(posixDir, 'llvm-cov'),
    llvmProfdata: path.join(posixDir, 'llvm-profdata'),
    version: '19.1.0',
  })
  assert.deepEqual(mockState.loadCalls, [repoRoot])
  assert.deepEqual(mockState.ensureCalls, [{ name: 'llvm', repoRoot }])

  const seenCommands: string[] = []
  mockState.ensureResult = {
    available: true,
    binPath: path.join(exeDir, 'clang.exe'),
  }
  const exeTools = await ensureLlvmCoverageTools(repoRoot, {
    runner: async (command, args, options) => {
      seenCommands.push(command)
      assert.deepEqual(args, ['--version'])
      assert.equal(options.cwd, repoRoot)
      assert.equal(options.timeoutMs, 10_000)
      return {
        exitCode: 0,
        stdout: 'LLVM (http://llvm.org/):\n  LLVM version 19.1.0\n',
        stderr: '',
        timedOut: false,
      }
    },
  })
  assert.deepEqual(exeTools, {
    clang: path.join(exeDir, 'clang.exe'),
    clangxx: path.join(exeDir, 'clang++.exe'),
    llvmCov: path.join(exeDir, 'llvm-cov.exe'),
    llvmProfdata: path.join(exeDir, 'llvm-profdata.exe'),
    version: '19.1.0',
  })
  assert.deepEqual(seenCommands, [
    exeTools.clang,
    exeTools.clangxx,
    exeTools.llvmCov,
    exeTools.llvmProfdata,
  ])
})
