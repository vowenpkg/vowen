import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-ast-grep-install-'))
const mockRackDir = path.join(tempRoot, 'rack')
const mockBinDir = path.join(tempRoot, 'bin')

interface InstallMockState {
  detectPlatformValue: string
  installToolImpl: (
    url: string,
    integrity: string,
    destDir: string,
    binName?: string,
  ) => boolean
  jqValues: Record<string, string | undefined>
  shims: Array<{ binDir: string; name: string; exec: string }>
  warnings: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.installAstGrepMocks')
const mockState: InstallMockState = {
  detectPlatformValue: 'darwin-arm64',
  installToolImpl: () => false,
  jqValues: {},
  shims: [],
  warnings: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ast-grep-bootstrap-common') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import path from 'node:path'
          const state = globalThis[Symbol.for('vowen.test.installAstGrepMocks')]
          export const BIN_DIR = ${JSON.stringify(mockBinDir)}
          export const RACK_DIR = ${JSON.stringify(mockRackDir)}
          export function detectPlatform() {
            return state.detectPlatformValue
          }
          export function jq(...keys) {
            return state.jqValues[keys.join('.')]
          }
          export function installTool(url, integrity, destDir, binName) {
            return state.installToolImpl(url, integrity, destDir, binName)
          }
          export function warn(msg) {
            state.warnings.push(String(msg))
          }
          export function writeShim(binDir, name, config) {
            state.shims.push({ binDir, name, exec: config.exec })
            return path.join(binDir, name)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/lib/install-ast-grep.mts',
      ) &&
      specifier === './bootstrap-common.mts'
    ) {
      return { shortCircuit: true, url: 'mock:ast-grep-bootstrap-common' }
    }
    return nextResolve(specifier, context)
  },
})

const { astGrepExecutableName, astGrepReleaseUrl, installAstGrep } =
  await import('../../../../../.vowen/scripts/setup/lib/install-ast-grep.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  rmSync(tempRoot, { recursive: true, force: true })
})

function resetState(overrides?: Partial<InstallMockState['jqValues']>): void {
  rmSync(mockRackDir, { recursive: true, force: true })
  rmSync(mockBinDir, { recursive: true, force: true })
  mockState.detectPlatformValue = 'darwin-arm64'
  mockState.installToolImpl = () => false
  mockState.shims.length = 0
  mockState.warnings.length = 0
  mockState.jqValues = {
    'ast-grep.binaryName': 'ast-grep',
    'ast-grep.platforms.darwin-arm64.asset': 'app-aarch64-apple-darwin.zip',
    'ast-grep.platforms.darwin-arm64.integrity': 'sha512-test',
    'ast-grep.platforms.win32-x64.asset': 'app-x86_64-pc-windows-msvc.zip',
    'ast-grep.platforms.win32-x64.integrity': 'sha512-win',
    'ast-grep.repository': 'github:ast-grep/ast-grep',
    'ast-grep.tag': '0.51.3',
    'ast-grep.version': '0.51.3',
    ...overrides,
  }
}

test('astGrepExecutableName and astGrepReleaseUrl handle platforms and tags', () => {
  assert.equal(astGrepExecutableName('darwin-arm64'), 'ast-grep')
  assert.equal(astGrepExecutableName('linux-x64', 'sg'), 'sg')
  assert.equal(astGrepExecutableName('win32-x64'), 'ast-grep.exe')
  assert.equal(astGrepExecutableName('win32-arm64', 'sg'), 'sg.exe')
  assert.equal(
    astGrepReleaseUrl('github:ast-grep/ast-grep', '0.51.3', 'app.zip'),
    'https://github.com/ast-grep/ast-grep/releases/download/0.51.3/app.zip',
  )
  assert.equal(
    astGrepReleaseUrl('', '0.51.3', 'app.zip'),
    'https://github.com//releases/download/0.51.3/app.zip',
  )
})

test('installAstGrep handles missing pin, install failure, missing binary, fresh install, and cached binary', () => {
  resetState()
  assert.equal(installAstGrep('unsupported-platform'), undefined)
  assert.match(mockState.warnings.at(-1) ?? '', /missing external-tools pin/u)

  // Download/extraction failure
  resetState()
  assert.equal(installAstGrep('darwin-arm64'), undefined)
  assert.match(mockState.warnings.at(-1) ?? '', /install failed/u)

  // Archive extracted without expected binary
  resetState()
  mockState.installToolImpl = (_url, _integrity, destDir) => {
    mkdirSync(destDir, { recursive: true })
    return true
  }
  assert.equal(installAstGrep('darwin-arm64'), undefined)
  assert.match(mockState.warnings.at(-1) ?? '', /did not contain ast-grep/u)

  // Fresh install writes ast-grep and sg shims pointing to racked binary
  resetState({ 'ast-grep.tag': undefined, 'ast-grep.binaryName': undefined })
  let capturedUrl = ''
  mockState.installToolImpl = (url, _integrity, destDir, exe) => {
    capturedUrl = url
    mkdirSync(destDir, { recursive: true })
    writeFileSync(path.join(destDir, exe!), '#!/bin/sh\n')
    return true
  }
  const installed = installAstGrep()
  const expectedBin = path.join(mockRackDir, 'ast-grep', '0.51.3', 'ast-grep')
  assert.equal(installed, expectedBin)
  assert.equal(existsSync(expectedBin), true)
  assert.equal(
    capturedUrl,
    'https://github.com/ast-grep/ast-grep/releases/download/0.51.3/app-aarch64-apple-darwin.zip',
  )
  assert.deepEqual(
    mockState.shims.map(s => s.name),
    ['ast-grep', 'sg'],
  )
  assert.equal(mockState.shims[0]?.exec, expectedBin)
  assert.equal(mockState.shims[1]?.exec, expectedBin)

  // Already-installed fast path skips installTool and refreshes shims
  mockState.shims.length = 0
  mockState.installToolImpl = () => {
    throw new Error('should not re-download when binary already exists')
  }
  assert.equal(installAstGrep('darwin-arm64'), expectedBin)
  assert.deepEqual(
    mockState.shims.map(s => s.name),
    ['ast-grep', 'sg'],
  )

  // Custom binaryName === 'sg' writes only one shim
  resetState({ 'ast-grep.binaryName': 'sg' })
  mockState.installToolImpl = (_url, _integrity, destDir, exe) => {
    mkdirSync(destDir, { recursive: true })
    writeFileSync(path.join(destDir, exe!), 'exe')
    return true
  }
  const winBin = installAstGrep('win32-x64')
  assert.equal(winBin, path.join(mockRackDir, 'ast-grep', '0.51.3', 'sg.exe'))
  assert.deepEqual(
    mockState.shims.map(s => s.name),
    ['sg'],
  )
})
