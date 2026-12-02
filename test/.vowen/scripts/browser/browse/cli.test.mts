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
import process from 'node:process'
import test from 'node:test'

interface WhichCall {
  binName: string
  options: { cwd?: string | undefined } | undefined
}

interface CliMockState {
  whichCalls: WhichCall[]
  whichResult: string | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.browserBrowseCliMocks')

const mockState: CliMockState = {
  whichCalls: [],
  whichResult: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:browse-cli-which') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.browserBrowseCliMocks')]
          export function whichLocalBin(binName, options) {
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
      context.parentURL?.endsWith('/.vowen/scripts/browser/browse/cli.mts') &&
      specifier === '../../exe/path/which.mts'
    ) {
      return { shortCircuit: true, url: 'mock:browse-cli-which' }
    }
    return nextResolve(specifier, context)
  },
})

const { resolveBrowseCliPath } =
  await import('../../../../../.vowen/scripts/browser/browse/cli.mts')
const { REPO_ROOT } = await import('../../../../../.vowen/scripts/paths.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function withBrowseBinEnv(value: string | undefined, fn: () => void): void {
  const hadKey = Object.prototype.hasOwnProperty.call(
    process.env,
    'VOWEN_BROWSE_BIN',
  )
  const previous = process.env['VOWEN_BROWSE_BIN']
  if (value === undefined) {
    delete process.env['VOWEN_BROWSE_BIN']
  } else {
    process.env['VOWEN_BROWSE_BIN'] = value
  }
  try {
    fn()
  } finally {
    if (hadKey && previous !== undefined) {
      process.env['VOWEN_BROWSE_BIN'] = previous
    } else {
      delete process.env['VOWEN_BROWSE_BIN']
    }
  }
}

test('resolveBrowseCliPath returns VOWEN_BROWSE_BIN when it is an existing absolute path', t => {
  mockState.whichCalls.length = 0
  mockState.whichResult = undefined
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'browse-cli-test-'))
  t.after(() => rmSync(tmpDir, { force: true, recursive: true }))

  const binPath = path.join(tmpDir, 'browse')
  writeFileSync(binPath, '#!/bin/sh\n', 'utf8')

  withBrowseBinEnv(binPath, () => {
    assert.equal(resolveBrowseCliPath(), binPath)
  })
  assert.equal(mockState.whichCalls.length, 0)
})

test('resolveBrowseCliPath throws when VOWEN_BROWSE_BIN is relative or missing', t => {
  mockState.whichCalls.length = 0
  mockState.whichResult = undefined
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'browse-cli-test-'))
  t.after(() => rmSync(tmpDir, { force: true, recursive: true }))

  withBrowseBinEnv('relative/browse', () => {
    assert.throws(
      () => resolveBrowseCliPath(),
      /VOWEN_BROWSE_BIN must name an installed absolute executable\./,
    )
  })

  const missingPath = path.join(tmpDir, 'missing-browse')
  assert.equal(existsSync(missingPath), false)
  withBrowseBinEnv(missingPath, () => {
    assert.throws(
      () => resolveBrowseCliPath(),
      /VOWEN_BROWSE_BIN must name an installed absolute executable\./,
    )
  })
})

test('resolveBrowseCliPath returns the PATH binary from whichLocalBin', () => {
  mockState.whichCalls.length = 0
  mockState.whichResult = '/opt/homebrew/bin/browse'

  withBrowseBinEnv(undefined, () => {
    assert.equal(resolveBrowseCliPath(), '/opt/homebrew/bin/browse')
  })
  assert.deepEqual(mockState.whichCalls, [
    { binName: 'browse', options: { cwd: REPO_ROOT } },
  ])
})

test('resolveBrowseCliPath falls back to ~/.local/bin/browse when present', t => {
  mockState.whichCalls.length = 0
  mockState.whichResult = undefined
  const tmpHome = mkdtempSync(path.join(os.tmpdir(), 'browse-cli-home-'))
  t.after(() => rmSync(tmpHome, { force: true, recursive: true }))

  t.mock.method(os, 'homedir', () => tmpHome)
  const userBin = path.join(tmpHome, '.local', 'bin', 'browse')
  mkdirSync(path.dirname(userBin), { recursive: true })
  writeFileSync(userBin, '#!/bin/sh\n', 'utf8')

  withBrowseBinEnv(undefined, () => {
    assert.equal(resolveBrowseCliPath(), userBin)
  })
  assert.deepEqual(mockState.whichCalls, [
    { binName: 'browse', options: { cwd: REPO_ROOT } },
  ])
})

test('resolveBrowseCliPath throws when browse cannot be found anywhere', t => {
  mockState.whichCalls.length = 0
  mockState.whichResult = undefined
  const tmpHome = mkdtempSync(path.join(os.tmpdir(), 'browse-cli-empty-'))
  t.after(() => rmSync(tmpHome, { force: true, recursive: true }))

  t.mock.method(os, 'homedir', () => tmpHome)

  withBrowseBinEnv(undefined, () => {
    assert.throws(
      () => resolveBrowseCliPath(),
      /Browse is not installed or is not on PATH\. Install and pair Browse with Chrome, then retry\./,
    )
  })
})
