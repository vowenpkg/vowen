import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

interface ExecutableMockState {
  whichCalls: Array<{ binName: string; options: unknown }>
  whichResult: string | string[] | null
  win32: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.mcpClaudeExecutableMocks')
const mockState: ExecutableMockState = {
  whichCalls: [],
  whichResult: null,
  win32: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:claude-exe-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpClaudeExecutableMocks')]
          export function isWin32() {
            return state.win32
          }
        `,
      }
    }
    if (url === 'mock:claude-exe-which') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpClaudeExecutableMocks')]
          export function whichSync(binName, options) {
            state.whichCalls.push({ binName, options })
            return state.whichResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/mcp/claude/executable.mts')
    ) {
      if (specifier === '../../constants/platform.mts') {
        return { shortCircuit: true, url: 'mock:claude-exe-platform' }
      }
      if (specifier === '../../exe/path/which.mts') {
        return { shortCircuit: true, url: 'mock:claude-exe-which' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { resolveClaudeNativeExecutable } =
  await import('../../../../../.vowen/scripts/mcp/claude/executable.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.whichCalls.length = 0
  mockState.whichResult = null
  mockState.win32 = false
}

test('resolveClaudeNativeExecutable handles missing, relative, array which results, directories, and non-native files', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-claude-exe-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  resetMocks()
  assert.equal(resolveClaudeNativeExecutable(), undefined)
  assert.deepEqual(mockState.whichCalls, [
    { binName: 'claude', options: { nothrow: true } },
  ])

  resetMocks()
  mockState.whichResult = 'relative/claude'
  assert.equal(resolveClaudeNativeExecutable(), undefined)

  resetMocks()
  assert.equal(
    resolveClaudeNativeExecutable({ candidate: path.join(dir, 'missing') }),
    undefined,
  )

  const subDir = path.join(dir, 'subdir')
  mkdirSync(subDir)
  assert.equal(resolveClaudeNativeExecutable({ candidate: subDir }), undefined)

  const tinyFile = path.join(dir, 'tiny')
  writeFileSync(tinyFile, Buffer.from([0x4d]))
  chmodSync(tinyFile, 0o755)
  assert.equal(
    resolveClaudeNativeExecutable({ candidate: tinyFile }),
    undefined,
  )

  const scriptFile = path.join(dir, 'claude-shim')
  writeFileSync(scriptFile, '#!/bin/sh\necho claude\n')
  chmodSync(scriptFile, 0o755)
  assert.equal(
    resolveClaudeNativeExecutable({ candidate: scriptFile }),
    undefined,
  )

  const nonExecNative = path.join(dir, 'non-exec-elf')
  writeFileSync(nonExecNative, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00]))
  chmodSync(nonExecNative, 0o644)
  assert.equal(
    resolveClaudeNativeExecutable({ candidate: nonExecNative }),
    undefined,
  )
})

test('resolveClaudeNativeExecutable accepts native executable headers, symlinks, array discovery, and win32 skip of X_OK', t => {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-claude-native-')),
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const magics: Array<[string, number[]]> = [
    ['pe', [0x4d, 0x5a, 0x90, 0x00]],
    ['elf', [0x7f, 0x45, 0x4c, 0x46]],
    ['fat-macho', [0xca, 0xfe, 0xba, 0xbe]],
    ['macho-le64', [0xcf, 0xfa, 0xed, 0xfe]],
    ['macho-be64', [0xfe, 0xed, 0xfa, 0xcf]],
  ]

  for (const [label, bytes] of magics) {
    resetMocks()
    const binPath = path.join(dir, `claude-${label}`)
    writeFileSync(binPath, Buffer.from([...bytes, 0x00, 0x00]))
    chmodSync(binPath, 0o755)
    assert.equal(resolveClaudeNativeExecutable({ candidate: binPath }), binPath)
  }

  const realTarget = path.join(dir, 'real-claude')
  writeFileSync(realTarget, Buffer.from([0xcf, 0xfa, 0xed, 0xfe]))
  chmodSync(realTarget, 0o755)
  const linkPath = path.join(dir, 'claude-link')
  symlinkSync(realTarget, linkPath)

  resetMocks()
  mockState.whichResult = [linkPath, '/ignored/other']
  assert.equal(resolveClaudeNativeExecutable(), realTarget)

  resetMocks()
  mockState.whichResult = realTarget
  assert.equal(resolveClaudeNativeExecutable(), realTarget)

  const winBinary = path.join(dir, 'claude.exe')
  writeFileSync(winBinary, Buffer.from([0x4d, 0x5a]))
  chmodSync(winBinary, 0o644)
  resetMocks()
  mockState.win32 = true
  assert.equal(
    resolveClaudeNativeExecutable({ candidate: winBinary }),
    winBinary,
  )
})
