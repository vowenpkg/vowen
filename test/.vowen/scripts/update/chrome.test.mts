import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ChromeTool } from '../../../../.vowen/scripts/external-tools/chrome.mts'

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const CHROME_PATH = path.join(SCRIPTS_DIR, 'update/chrome.mts')
const CHROME_URL = pathToFileURL(CHROME_PATH).href

const MOCK_KEY = Symbol.for('vowen.test.updateChromeMocks')

const mockState = {
  curlCalls: [] as string[],
  curlSha512: (_url: string): string | undefined => undefined,
  fetchCalls: [] as string[],
  fetchChromeText: async (_url: string): Promise<string> => '',
  updateCalls: [] as Array<readonly string[]>,
  updateMain: async (_argv: readonly string[]): Promise<number> => 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const CHROME_PACKAGES_URL =
  'https://dl.google.com/linux/chrome/deb/dists/stable/main/binary-amd64/Packages'

function chromeAssetUrl(channel: 'beta' | 'stable', version: string): string {
  const name = `google-chrome-${channel}`
  return `https://dl.google.com/linux/chrome/deb/pool/main/g/${name}/${name}_${version}_amd64.deb`
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:update-chrome-external-chrome') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateChromeMocks')]
          export const CHROME_PACKAGES_URL = ${JSON.stringify(CHROME_PACKAGES_URL)}
          export function chromeChannel(name) {
            if (name === 'google-chrome-beta') return 'beta'
            if (name === 'google-chrome-stable') return 'stable'
            return undefined
          }
          export function chromeAssetUrl(channel, version) {
            const name = 'google-chrome-' + channel
            return 'https://dl.google.com/linux/chrome/deb/pool/main/g/' + name + '/' + name + '_' + version + '_amd64.deb'
          }
          export function fetchChromeText(url) {
            state.fetchCalls.push(url)
            return state.fetchChromeText(url)
          }
        `,
      }
    }
    if (url === 'mock:update-chrome-external-update') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateChromeMocks')]
          export function hexToSri(hex) {
            return 'sha512-' + Buffer.from(hex, 'hex').toString('base64')
          }
          export function curlSha512(url) {
            state.curlCalls.push(url)
            return state.curlSha512(url)
          }
          export function main(argv) {
            state.updateCalls.push(argv)
            return state.updateMain(argv)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/update/chrome.mts')) {
      if (specifier === '../external-tools/chrome.mts') {
        return {
          shortCircuit: true,
          url: 'mock:update-chrome-external-chrome',
        }
      }
      if (specifier === '../external-tools/update.mts') {
        return {
          shortCircuit: true,
          url: 'mock:update-chrome-external-update',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { updateChromePins, verifyChromeCandidate } =
  await import('../../../../.vowen/scripts/update/chrome.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.curlCalls.length = 0
  mockState.curlSha512 = () => undefined
  mockState.fetchCalls.length = 0
  mockState.fetchChromeText = async () => ''
  mockState.updateCalls.length = 0
  mockState.updateMain = async () => 0
}

const VALID_VERSION = '135.0.7049.84-1'
const STABLE_ASSET = chromeAssetUrl('stable', VALID_VERSION)
const SHA256_HEX = createHash('sha256').update('stable-deb').digest('hex')
const OTHER_SHA256_HEX = createHash('sha256').update('other-deb').digest('hex')
const SHA512_HEX = createHash('sha512').update('stable-deb').digest('hex')
const OTHER_SHA512_HEX = createHash('sha512').update('other-deb').digest('hex')
const SHA512_SRI = `sha512-${Buffer.from(SHA512_HEX, 'hex').toString('base64')}`

function makePackagesIndex(sha256: string): string {
  return [
    'Package: google-chrome-stable',
    `Version: ${VALID_VERSION}`,
    `Filename: pool/main/g/google-chrome-stable/google-chrome-stable_${VALID_VERSION}_amd64.deb`,
    `SHA256: ${sha256}`,
    '',
  ].join('\n')
}

function makeObjectTool(
  overrides: Partial<{
    asset: string
    src: string
    value: string
  }> = {},
): ChromeTool {
  return {
    origin: 'node-dist',
    version: VALID_VERSION,
    platforms: {
      'linux-x64': {
        asset: overrides.asset ?? STABLE_ASSET,
        integrity: {
          value: overrides.value ?? `sha256-${SHA256_HEX}`,
          src: overrides.src ?? CHROME_PACKAGES_URL,
          date: '2026-04-15',
        },
      },
    },
  }
}

function makeStringTool(integrity: string = SHA512_SRI): ChromeTool {
  return {
    origin: 'node-dist',
    version: VALID_VERSION,
    platforms: {
      'linux-x64': {
        asset: STABLE_ASSET,
        integrity,
      },
    },
  }
}

test('verifyChromeCandidate rejects invalid channel, asset, or integrity metadata', async () => {
  await assert.rejects(
    () => verifyChromeCandidate('not-chrome', makeObjectTool()),
    /Chrome candidate metadata is invalid for not-chrome/,
  )

  const missingPlatform = {
    origin: 'node-dist',
    version: VALID_VERSION,
    platforms: {},
  } as unknown as ChromeTool
  await assert.rejects(
    () => verifyChromeCandidate('google-chrome-stable', missingPlatform),
    /Chrome candidate metadata is invalid for google-chrome-stable/,
  )

  await assert.rejects(
    () =>
      verifyChromeCandidate(
        'google-chrome-stable',
        makeObjectTool({ asset: 'https://example.com/other.deb' }),
      ),
    /Chrome candidate metadata is invalid/,
  )

  await assert.rejects(
    () =>
      verifyChromeCandidate(
        'google-chrome-stable',
        makeObjectTool({ src: 'https://example.com/Packages' }),
      ),
    /Chrome candidate metadata is invalid/,
  )

  await assert.rejects(
    () =>
      verifyChromeCandidate(
        'google-chrome-stable',
        makeObjectTool({ value: 'sha256-not-hex' }),
      ),
    /Chrome candidate metadata is invalid/,
  )

  await assert.rejects(
    () =>
      verifyChromeCandidate(
        'google-chrome-beta',
        makeStringTool('sha512-invalid'),
      ),
    /Chrome candidate metadata is invalid for google-chrome-beta/,
  )
})

test('verifyChromeCandidate verifies string SRI integrity via custom and default hashAsset', async () => {
  resetMocks()
  const betaAsset = chromeAssetUrl('beta', VALID_VERSION)
  const betaTool: ChromeTool = {
    origin: 'node-dist',
    version: VALID_VERSION,
    platforms: {
      'linux-x64': {
        asset: betaAsset,
        integrity: SHA512_SRI,
      },
    },
  }

  await verifyChromeCandidate('google-chrome-beta', betaTool, {
    hashAsset: url => {
      assert.equal(url, betaAsset)
      return SHA512_HEX
    },
  })

  await assert.rejects(
    () =>
      verifyChromeCandidate('google-chrome-beta', betaTool, {
        hashAsset: () => undefined,
      }),
    /Chrome candidate integrity is invalid.*measured SHA-512 digest/,
  )

  await assert.rejects(
    () =>
      verifyChromeCandidate('google-chrome-beta', betaTool, {
        hashAsset: () => OTHER_SHA512_HEX,
      }),
    /Chrome candidate integrity is invalid.*measured SHA-512 digest/,
  )

  mockState.curlSha512 = () => SHA512_HEX
  await verifyChromeCandidate('google-chrome-stable', makeStringTool())
  assert.deepEqual(mockState.curlCalls, [STABLE_ASSET])
})

test('verifyChromeCandidate verifies object integrity against Packages index via custom and default fetchText', async () => {
  resetMocks()
  const tool = makeObjectTool()

  await verifyChromeCandidate('google-chrome-stable', tool, {
    fetchText: async url => {
      assert.equal(url, CHROME_PACKAGES_URL)
      return makePackagesIndex(SHA256_HEX)
    },
  })

  await assert.rejects(
    () =>
      verifyChromeCandidate('google-chrome-stable', tool, {
        fetchText: async () => makePackagesIndex(OTHER_SHA256_HEX),
      }),
    /Chrome candidate integrity is invalid.*expected sha256-/,
  )

  mockState.fetchChromeText = async () => makePackagesIndex(SHA256_HEX)
  await verifyChromeCandidate('google-chrome-stable', tool)
  assert.deepEqual(mockState.fetchCalls, [CHROME_PACKAGES_URL])
})

test('updateChromePins handles default args, --dry-run, unknown flags, and non-zero exit codes', async t => {
  resetMocks()
  const savedArgv = process.argv
  t.after(() => {
    process.argv = savedArgv
  })
  process.argv = [savedArgv[0]!, savedArgv[1]!, '--json']

  assert.equal(await updateChromePins(), 0)
  assert.deepEqual(mockState.updateCalls, [
    ['--apply', '--tool', 'google-chrome-beta'],
    ['--apply', '--tool', 'google-chrome-stable'],
  ])

  const dryRunCalls: Array<readonly string[]> = []
  const dryRunCode = await updateChromePins({
    argv: ['--dry-run'],
    update: async argv => {
      dryRunCalls.push(argv)
      return argv.includes('google-chrome-beta') ? 2 : 0
    },
  })
  assert.equal(dryRunCode, 2)
  assert.deepEqual(dryRunCalls, [
    ['--tool', 'google-chrome-beta'],
    ['--tool', 'google-chrome-stable'],
  ])

  await assert.rejects(
    () => updateChromePins({ argv: ['--bogus'] }),
    /Unknown Chrome update argument --bogus\. Where: update:chrome\./,
  )
})

test('CLI entrypoint handles --describe, --help, and isolated --import execution', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'update-chrome-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const logPath = path.join(dir, 'calls.json')
  const chromeMockPath = path.join(dir, 'external-chrome-mock.mjs')
  const updateMockPath = path.join(dir, 'external-update-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    chromeMockPath,
    `export const CHROME_PACKAGES_URL = 'https://example.invalid/Packages'
export function chromeChannel() { return undefined }
export function chromeAssetUrl() { return '' }
export async function fetchChromeText() { return '' }
`,
  )
  writeFileSync(
    updateMockPath,
    `import { appendFileSync } from 'node:fs'
export function curlSha512() { return undefined }
export function hexToSri(hex) { return 'sha512-' + Buffer.from(hex, 'hex').toString('base64') }
export async function main(argv) {
  const logFile = process.env.VOWEN_TEST_UPDATE_LOG
  if (logFile) {
    appendFileSync(logFile, JSON.stringify(argv) + '\\n')
  }
  return 0
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(CHROME_URL)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target) {
      if (specifier === '../external-tools/chrome.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(chromeMockPath).href)} }
      }
      if (specifier === '../external-tools/update.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(updateMockPath).href)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const describeRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, CHROME_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'chrome.mts')
  assert.match(manifest.description, /Google Chrome channels/)

  const helpRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, CHROME_PATH, '--help'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/update\/chrome\.mts/,
  )

  const dryRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, CHROME_PATH, '--dry-run'],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, VOWEN_TEST_UPDATE_LOG: logPath },
    },
  )
  assert.equal(dryRun.status, 0, dryRun.stderr)
  const loggedCalls = readFileSync(logPath, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as string[])
  assert.deepEqual(loggedCalls, [
    ['--tool', 'google-chrome-beta'],
    ['--tool', 'google-chrome-stable'],
  ])
})
