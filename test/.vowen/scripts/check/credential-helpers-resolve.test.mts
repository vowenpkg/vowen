import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'

import { withEnv } from '../../../../.vowen/scripts/env/rewire.mts'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: unknown
}

const MOCK_KEY = Symbol.for('vowen.test.credentialHelpersMocks')
const mockState = {
  debugCalls: [] as Array<{ ns: string; args: unknown[] }>,
  failMessages: [] as string[],
  spawnCalls: [] as SpawnCall[],
  spawnResult: { status: 0, stdout: '' } as {
    status: number | null
    stdout: unknown
  },
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cred-helpers-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.credentialHelpersMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnResult
          }
        `,
      }
    }
    if (url === 'mock:cred-helpers-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.credentialHelpersMocks')]
          const logger = {
            info() {},
            log() {},
            warn() {},
            error() {},
            fail(msg) { state.failMessages.push(msg) },
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === 'mock:cred-helpers-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.credentialHelpersMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/credential-helpers-resolve.mts',
      )
    ) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:cred-helpers-child-process' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:cred-helpers-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:cred-helpers-debug' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  SCRIPT_META,
  findBrokenHelpers,
  main,
  pinnedHelperPath,
  readHelperEntries,
  repointHelper,
  repointedHelperValue,
  resolveOnPath,
} =
  await import('../../../../.vowen/scripts/check/credential-helpers-resolve.mts')

const originalArgv = [...process.argv]

afterEach(() => {
  mockState.debugCalls = []
  mockState.failMessages = []
  mockState.spawnCalls = []
  mockState.spawnResult = { status: 0, stdout: '' }
  process.argv = [...originalArgv]
})

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('readHelperEntries', () => {
  it('parses git config lines, skipping blanks and reset entries without spaces', () => {
    mockState.spawnResult = {
      status: 0,
      stdout: [
        '',
        'credential.https://github.com.helper',
        'credential.https://github.com.helper !/opt/homebrew/bin/gh auth git-credential',
        'credential.helper osxkeychain',
        '   ',
      ].join('\r\n'),
    }

    const entries = readHelperEntries()

    assert.equal(mockState.spawnCalls.length, 1)
    assert.deepEqual(mockState.spawnCalls[0]?.args, [
      'config',
      '--get-regexp',
      '^credential\\..*helper$',
    ])
    assert.deepEqual(entries, [
      {
        key: 'credential.https://github.com.helper',
        value: '!/opt/homebrew/bin/gh auth git-credential',
      },
      {
        key: 'credential.helper',
        value: 'osxkeychain',
      },
    ])
  })

  it('returns empty array when stdout is not a string', () => {
    mockState.spawnResult = { status: 1, stdout: null }
    assert.deepEqual(readHelperEntries(), [])
  })
})

describe('pinnedHelperPath', () => {
  it('returns undefined for non-bang helpers and relative commands', () => {
    assert.equal(pinnedHelperPath('osxkeychain'), undefined)
    assert.equal(pinnedHelperPath('!gh auth git-credential'), undefined)
    assert.equal(pinnedHelperPath('!   '), undefined)
  })

  it('returns normalized absolute path for pinned helpers', () => {
    assert.equal(
      pinnedHelperPath('!/opt/homebrew/bin/gh auth git-credential'),
      '/opt/homebrew/bin/gh',
    )
  })
})

describe('resolveOnPath', () => {
  it('resolves an existing executable on PATH while skipping empty segments', async t => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cred-path-'))
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))
    const emptyBin = path.join(tmpDir, 'empty-bin')
    const realBin = path.join(tmpDir, 'real-bin')
    mkdirSync(emptyBin, { recursive: true })
    mkdirSync(realBin, { recursive: true })
    const ghPath = path.join(realBin, 'gh')
    writeFileSync(ghPath, '#!/bin/sh\n')
    chmodSync(ghPath, 0o755)

    await withEnv(
      { PATH: `${emptyBin}${path.delimiter}${path.delimiter}${realBin}` },
      () => {
        assert.equal(resolveOnPath('gh'), ghPath.replaceAll('\\', '/'))
        assert.equal(resolveOnPath('missing-tool'), undefined)
      },
    )

    await withEnv({ PATH: undefined }, () => {
      assert.equal(resolveOnPath('gh'), undefined)
    })
  })
})

describe('findBrokenHelpers, repointedHelperValue, repointHelper', () => {
  it('skips non-pinned and existing helpers, and resolves replacements for broken ones', async t => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cred-find-'))
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))
    const validExe = path.join(tmpDir, 'valid-helper')
    writeFileSync(validExe, '')
    const binDir = path.join(tmpDir, 'bin')
    mkdirSync(binDir, { recursive: true })
    const newGh = path.join(binDir, 'gh')
    writeFileSync(newGh, '')

    await withEnv({ PATH: binDir }, () => {
      const findings = findBrokenHelpers([
        { key: 'credential.helper', value: 'osxkeychain' },
        { key: 'credential.helper', value: `!${validExe} get` },
        {
          key: 'credential.https://github.com.helper',
          value: '!/missing/dir/gh auth git-credential',
        },
        {
          key: 'credential.https://example.com.helper',
          value: '!/missing/dir/unknown-helper',
        },
      ])

      assert.deepEqual(findings, [
        {
          key: 'credential.https://github.com.helper',
          missingPath: '/missing/dir/gh',
          replacement: newGh.replaceAll('\\', '/'),
          value: '!/missing/dir/gh auth git-credential',
        },
        {
          key: 'credential.https://example.com.helper',
          missingPath: '/missing/dir/unknown-helper',
          replacement: undefined,
          value: '!/missing/dir/unknown-helper',
        },
      ])
    })
  })

  it('replaces missing path safely even when replacement contains $& or $1', () => {
    assert.equal(
      repointedHelperValue({
        key: 'credential.helper',
        missingPath: '/old/gh',
        replacement: undefined,
        value: '!/old/gh auth',
      }),
      undefined,
    )

    assert.equal(
      repointedHelperValue({
        key: 'credential.helper',
        missingPath: '/old/gh',
        replacement: '/tmp/$&/$1/gh',
        value: '!/old/gh auth git-credential',
      }),
      '!/tmp/$&/$1/gh auth git-credential',
    )
  })

  it('repoints via git config --replace-all and returns false without replacement or on non-zero exit', () => {
    assert.equal(
      repointHelper({
        key: 'credential.helper',
        missingPath: '/old/gh',
        replacement: undefined,
        value: '!/old/gh',
      }),
      false,
    )
    assert.equal(mockState.spawnCalls.length, 0)

    mockState.spawnResult = { status: 0, stdout: '' }
    assert.equal(
      repointHelper({
        key: 'credential.https://github.com.helper',
        missingPath: '/old/gh',
        replacement: '/new/gh',
        value: '!/old/gh auth',
      }),
      true,
    )
    assert.deepEqual(mockState.spawnCalls[0]?.args, [
      'config',
      '--global',
      '--replace-all',
      'credential.https://github.com.helper',
      '!/new/gh auth',
      '^!',
    ])

    mockState.spawnResult = { status: 1, stdout: '' }
    assert.equal(
      repointHelper({
        key: 'credential.https://github.com.helper',
        missingPath: '/old/gh',
        replacement: '/new/gh',
        value: '!/old/gh auth',
      }),
      false,
    )
  })
})

describe('main and SCRIPT_META', () => {
  it('exposes SCRIPT_META and skips under CI', async () => {
    assert.equal(SCRIPT_META.json, 'result')
    await withEnv({ CI: 'true' }, async () => {
      assert.equal(await main(), 0)
    })
    assert.equal(mockState.spawnCalls.length, 0)
  })

  it('logs debug message when no helpers are broken unless --quiet is passed', async () => {
    mockState.spawnResult = {
      status: 0,
      stdout: 'credential.helper osxkeychain\n',
    }

    await withEnv({ CI: undefined }, async () => {
      process.argv = ['node', 'script.mts']
      assert.equal(await main(), 0)
      assert.equal(mockState.debugCalls.length, 1)

      mockState.debugCalls = []
      process.argv = ['node', 'script.mts', '--quiet']
      assert.equal(await main(), 0)
      assert.equal(mockState.debugCalls.length, 0)
    })
  })

  it('reports broken helpers with and without replacements when --fix is not set', async t => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cred-main-'))
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))
    const ghPath = path.join(tmpDir, 'gh')
    writeFileSync(ghPath, '')

    mockState.spawnResult = {
      status: 0,
      stdout: [
        'credential.https://github.com.helper !/missing/gh auth',
        'credential.https://example.com.helper !/missing/absent-bin',
      ].join('\n'),
    }

    await withEnv({ CI: undefined, PATH: tmpDir }, async () => {
      process.argv = ['node', 'script.mts']
      assert.equal(await main(), 1)
    })

    assert.equal(mockState.failMessages.length, 2)
    assert.match(mockState.failMessages[0]!, /Fix: re-run with --fix/u)
    assert.match(mockState.failMessages[1]!, /Fix: install absent-bin/u)
  })

  it('repoints fixable helpers under --fix and returns 1 if any remain unfixed', async t => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cred-fix-'))
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))
    const ghPath = path.join(tmpDir, 'gh')
    writeFileSync(ghPath, '')

    await withEnv({ CI: undefined, PATH: tmpDir }, async () => {
      process.argv = ['node', 'script.mts', '--fix']

      // Case 1: all fixed
      mockState.spawnResult = {
        status: 0,
        stdout: 'credential.https://github.com.helper !/missing/gh auth\n',
      }
      assert.equal(await main(), 0)
      assert.equal(mockState.debugCalls.length, 1)
      assert.match(String(mockState.debugCalls[0]?.args[0]), /repointed to/u)

      // Case 2: unfixable entry remains
      mockState.debugCalls = []
      mockState.failMessages = []
      mockState.spawnResult = {
        status: 0,
        stdout: 'credential.https://example.com.helper !/missing/absent-bin\n',
      }
      assert.equal(await main(), 1)
      assert.equal(mockState.failMessages.length, 1)
    })
  })
})
