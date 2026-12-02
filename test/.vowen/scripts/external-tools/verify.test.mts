import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as VerifyModule from '../../../../.vowen/scripts/external-tools/verify.mts'

const VERIFY_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/external-tools/verify.mts',
    import.meta.url,
  ),
)
const VERIFY_URL = pathToFileURL(VERIFY_PATH).href
const SCRIPTS_DIR = path.resolve(path.dirname(VERIFY_PATH), '..')

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

interface VerifyMockState {
  curlSha512: (url: string) => string | undefined
  errors: string[]
  fails: string[]
  resolveTargets:
    | ((options?: { sources?: boolean; target?: string }) => string[])
    | undefined
  scriptArgs: string[]
  successes: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.externalToolsVerifyMocks')
const mockState: VerifyMockState = {
  curlSha512: () => undefined,
  errors: [],
  fails: [],
  resolveTargets: undefined,
  scriptArgs: [],
  successes: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_QUERY = '?verify-mock=1'

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('process/script-output.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('process/script-output.mts')}'
const state = globalThis[Symbol.for('vowen.test.externalToolsVerifyMocks')]
const loggerProxy = {
  info() {},
  log() {},
  warn() {},
  error(message) { state.errors.push(message) },
  fail(message) { state.fails.push(message) },
  success(message) { state.successes.push(message) },
}
export function getScriptLogger() {
  return loggerProxy
}
export function getScriptArgs() {
  return state.scriptArgs
}
export const writeScriptStdout = real.writeScriptStdout
export const writeScriptStderr = real.writeScriptStderr
export const scriptStdio = real.scriptStdio
`,
  ],
  [
    `${scriptUrl('external-tools/_shared.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('external-tools/_shared.mts')}'
const state = globalThis[Symbol.for('vowen.test.externalToolsVerifyMocks')]
export const loadManifest = real.loadManifest
export const relPath = real.relPath
export const requireValue = real.requireValue
export function resolveTargets(options) {
  return state.resolveTargets
    ? state.resolveTargets(options)
    : real.resolveTargets(options)
}
`,
  ],
  [
    `${scriptUrl('external-tools/update.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.test.externalToolsVerifyMocks')]
export function hexToSri(hex) {
  return 'sha512-' + Buffer.from(hex, 'hex').toString('base64')
}
export function curlSha512(url) {
  return state.curlSha512(url)
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === VERIFY_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
})

const { main, parseArgs, verifyGithubIntegrities } = (await import(
  VERIFY_URL
)) as typeof VerifyModule

function resetMocks(): void {
  mockState.curlSha512 = () => undefined
  mockState.errors = []
  mockState.fails = []
  mockState.resolveTargets = undefined
  mockState.scriptArgs = []
  mockState.successes = []
}

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-external-tools-verify-'),
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function hexToSriLocal(hex: string): string {
  return `sha512-${Buffer.from(hex, 'hex').toString('base64')}`
}

test('parseArgs parses defaults, flags, and rejects invalid arguments', () => {
  resetMocks()
  mockState.scriptArgs = ['--quiet', '--target', 'custom.json']
  assert.deepEqual(parseArgs(), { target: 'custom.json', quiet: true })
  assert.deepEqual(parseArgs({}), { target: 'custom.json', quiet: true })

  assert.deepEqual(parseArgs({ argv: [] }), {
    target: undefined,
    quiet: false,
  })
  assert.deepEqual(parseArgs({ argv: ['--quiet'] }), {
    target: undefined,
    quiet: true,
  })
  assert.deepEqual(parseArgs({ argv: ['--target', 'manifest.json'] }), {
    target: 'manifest.json',
    quiet: false,
  })

  assert.throws(
    () => parseArgs({ argv: ['--target'] }),
    /--target requires a value/,
  )
  assert.throws(
    () => parseArgs({ argv: ['--bogus'] }),
    /Unknown argument: --bogus/,
  )
  assert.throws(() => parseArgs({ argv: ['-q'] }), /Unknown argument: -q/)
  assert.throws(
    () => parseArgs({ argv: ['extra'] }),
    /Unexpected positional argument: extra/,
  )
})

test('verifyGithubIntegrities validates gh-asset entries and reports mismatches', () => {
  const hexA = 'aa'.repeat(64)
  const hexB = 'bb'.repeat(64)
  const hexWrong = 'cc'.repeat(64)
  const sriA = hexToSriLocal(hexA)
  const sriB = hexToSriLocal(hexB)
  const fetchedUrls: string[] = []

  const tools = {
    npmTool: {
      origin: 'npm',
      repository: 'npm:example',
      version: '1.0.0',
    },
    noPlatforms: {
      origin: 'gh-asset',
      repository: 'github:owner/no-platforms',
      version: 'v1.0.0',
    },
    alpha: {
      origin: 'gh-asset',
      repository: 'github:owner/alpha',
      version: 'v1.2.3',
      platforms: {
        'linux-x64': {
          asset: 'alpha-linux.tar.gz',
          integrity: sriA,
        },
        'darwin-arm64': {
          asset: 'alpha-darwin.tar.gz',
          integrity: { value: sriB, src: 'github-release', date: '2026-01-01' },
        },
      },
    },
    beta: {
      origin: 'gh-asset',
      repository: 'owner/beta',
      version: '2.0.0',
      platforms: {
        'missing-integrity': {
          asset: 'beta-none.tar.gz',
        },
        'fetch-fail': {
          asset: 'beta-missing.tar.gz',
          integrity: sriA,
        },
        'hash-drift': {
          asset: 'beta-drift.tar.gz',
          integrity: sriB,
        },
      },
    },
  }

  const mismatches = verifyGithubIntegrities(tools, {
    curlSha512: url => {
      fetchedUrls.push(url)
      if (url.endsWith('/alpha-linux.tar.gz')) {
        return hexA
      }
      if (url.endsWith('/alpha-darwin.tar.gz')) {
        return hexB
      }
      if (url.endsWith('/beta-missing.tar.gz')) {
        return undefined
      }
      if (url.endsWith('/beta-drift.tar.gz')) {
        return hexWrong
      }
      return undefined
    },
    hexToSri: hexToSriLocal,
  })

  assert.deepEqual(fetchedUrls, [
    'https://github.com/owner/alpha/releases/download/v1.2.3/alpha-linux.tar.gz',
    'https://github.com/owner/alpha/releases/download/v1.2.3/alpha-darwin.tar.gz',
    'https://github.com/owner/beta/releases/download/2.0.0/beta-missing.tar.gz',
    'https://github.com/owner/beta/releases/download/2.0.0/beta-drift.tar.gz',
  ])

  assert.deepEqual(mismatches, [
    {
      tool: 'beta',
      platform: 'missing-integrity',
      expected: '(missing)',
      actual: '(no integrity recorded)',
    },
    {
      tool: 'beta',
      platform: 'fetch-fail',
      expected: sriA,
      actual: '(fetch failed)',
    },
    {
      tool: 'beta',
      platform: 'hash-drift',
      expected: sriB,
      actual: hexToSriLocal(hexWrong),
    },
  ])
})

test('main verifies manifests, handles quiet/unreadable/empty-tools, and reports mismatches', async t => {
  const dir = createTempDir(t)
  const hexGood = '11'.repeat(64)
  const hexBad = '22'.repeat(64)
  const sriGood = hexToSriLocal(hexGood)

  const passingPath = path.join(dir, 'passing.json')
  writeFileSync(
    passingPath,
    JSON.stringify({
      tools: {
        goodTool: {
          origin: 'gh-asset',
          repository: 'github:owner/good',
          version: 'v1.0.0',
          platforms: {
            'linux-x64': {
              asset: 'good.tar.gz',
              integrity: sriGood,
            },
          },
        },
      },
    }),
    'utf8',
  )

  const emptyToolsPath = path.join(dir, 'empty-tools.json')
  writeFileSync(emptyToolsPath, JSON.stringify({}), 'utf8')

  const failingPath = path.join(dir, 'failing.json')
  writeFileSync(
    failingPath,
    JSON.stringify({
      tools: {
        badTool: {
          origin: 'gh-asset',
          repository: 'github:owner/bad',
          version: 'v2.0.0',
          platforms: {
            'linux-x64': {
              asset: 'bad.tar.gz',
              integrity: sriGood,
            },
          },
        },
      },
    }),
    'utf8',
  )

  const unreadablePath = path.join(dir, 'does-not-exist.json')

  // Default main() using getScriptArgs() with passing manifest
  resetMocks()
  mockState.scriptArgs = ['--target', passingPath]
  mockState.curlSha512 = () => hexGood
  assert.equal(await main(), 0)
  assert.equal(mockState.fails.length, 0)
  assert.equal(mockState.errors.length, 0)
  assert.equal(mockState.successes.length, 1)
  assert.match(mockState.successes[0]!, /all integrities match\./)

  // --quiet suppresses success output
  resetMocks()
  mockState.curlSha512 = () => hexGood
  assert.equal(await main({ argv: ['--target', passingPath, '--quiet'] }), 0)
  assert.equal(mockState.successes.length, 0)
  assert.equal(mockState.fails.length, 0)

  // Manifest with missing tools object falls back to {}
  resetMocks()
  assert.equal(await main({ argv: ['--target', emptyToolsPath] }), 0)
  assert.equal(mockState.successes.length, 1)

  // Multiple targets: unreadable skipped, failing sets exit code 1, subsequent passing still logs success
  resetMocks()
  mockState.resolveTargets = () => [unreadablePath, failingPath, passingPath]
  mockState.curlSha512 = url => (url.includes('/bad.tar.gz') ? hexBad : hexGood)
  assert.equal(await main({ argv: [] }), 1)
  assert.equal(mockState.fails.length, 1)
  assert.match(mockState.fails[0]!, /1 mismatch\(es\)/)
  assert.equal(mockState.errors.length, 1)
  assert.match(
    mockState.errors[0]!,
    /badTool \[linux-x64\]: expected sha512-.*…, got sha512-.*…/,
  )
  assert.equal(mockState.successes.length, 1)
})

test('CLI entrypoint runs via import.meta.main with --describe, --quiet, and mismatch exit 1', t => {
  const dir = createTempDir(t)
  const hexGood = '33'.repeat(64)
  const sriGood = hexToSriLocal(hexGood)

  const manifestPath = path.join(dir, 'manifest.json')
  writeFileSync(
    manifestPath,
    JSON.stringify({
      tools: {
        cliTool: {
          origin: 'gh-asset',
          repository: 'github:owner/cli-tool',
          version: 'v1.0.0',
          platforms: {
            'linux-x64': {
              asset: 'cli-tool.tar.gz',
              integrity: sriGood,
            },
          },
        },
      },
    }),
    'utf8',
  )

  const preloadPath = path.join(dir, 'preload.mjs')
  const updateUrl = scriptUrl('external-tools/update.mts')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
const mockUrl = ${JSON.stringify(`${updateUrl}?cli-mock=1`)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context)
    if (resolved.url === ${JSON.stringify(updateUrl)}) {
      return { ...resolved, url: mockUrl }
    }
    return resolved
  },
  load(url, context, nextLoad) {
    if (url === mockUrl) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function hexToSri(hex) {
            return 'sha512-' + Buffer.from(hex, 'hex').toString('base64')
          }
          export function curlSha512() {
            return process.env.TEST_CURL_HEX || undefined
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
    'utf8',
  )

  const preloadUrl = pathToFileURL(preloadPath).href

  const describeResult = spawnSync(
    process.execPath,
    ['--import', preloadUrl, VERIFY_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(
    describeResult.stdout,
    /re-download \+ re-hash every gh-asset platform/,
  )

  const passResult = spawnSync(
    process.execPath,
    ['--import', preloadUrl, VERIFY_PATH, '--target', manifestPath, '--quiet'],
    {
      encoding: 'utf8',
      env: { ...process.env, TEST_CURL_HEX: hexGood },
    },
  )
  assert.equal(passResult.status, 0, passResult.stderr)

  const failResult = spawnSync(
    process.execPath,
    ['--import', preloadUrl, VERIFY_PATH, '--target', manifestPath],
    {
      encoding: 'utf8',
      env: { ...process.env, TEST_CURL_HEX: '' },
    },
  )
  assert.equal(failResult.status, 1)
  assert.match(failResult.stderr, /1 mismatch\(es\)/)
  assert.match(failResult.stderr, /cliTool \[linux-x64\]/)
})
