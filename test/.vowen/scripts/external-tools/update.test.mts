import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ChromeTool } from '../../../../.vowen/scripts/external-tools/chrome.mts'
import type { NativeClientTool } from '../../../../.vowen/scripts/external-tools/native-client.mts'
import type * as UpdateModule from '../../../../.vowen/scripts/external-tools/update.mts'
import type {
  ExternalToolsJson,
  GithubReleaseTool,
  NpmTool,
  Tool,
  ToolUpdate,
} from '../../../../.vowen/scripts/external-tools/update.mts'

const UPDATE_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/external-tools/update.mts',
    import.meta.url,
  ),
)
const UPDATE_URL = pathToFileURL(UPDATE_PATH).href
const SCRIPTS_DIR = path.resolve(path.dirname(UPDATE_PATH), '..')

function scriptUrl(rel: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, rel)).href
}

const SOAK_RULES_URL = scriptUrl('soak/rules.mts')

interface SpawnResult {
  status: number | null
  stdout?: string | Buffer | undefined
  stderr?: string | Buffer | undefined
}

interface UpdateMockState {
  mirrorWrites: Array<{ path: string; content: string }>
  planChromeUpdate:
    | ((
        name: string,
        tool: ChromeTool,
        soakMinutes: number,
        soakExclude: readonly string[],
      ) => Promise<ToolUpdate | undefined>)
    | undefined
  planGithubUpdate:
    | ((
        name: string,
        tool: GithubReleaseTool,
        soakMinutes: number,
        soakExclude: readonly string[],
      ) => Promise<ToolUpdate | undefined>)
    | undefined
  planNativeClientUpdate:
    | ((
        name: string,
        tool: NativeClientTool,
        soakMinutes: number,
        soakExclude: readonly string[],
      ) => Promise<ToolUpdate | undefined>)
    | undefined
  reconcileGitSubmodules: (
    manifestPath: string,
    tools: Record<string, Tool>,
    options?: { apply?: boolean | undefined },
  ) => Array<{ name: string; changes: string[] }>
  reconcileNpm: () => Promise<void>
  resolveTargets:
    | ((options?: {
        sources?: boolean | undefined
        target?: string | undefined
      }) => string[])
    | undefined
  scriptArgs: string[]
  spawnSync: (
    command: string,
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => SpawnResult
  stdout: string[]
  verifyChromeCandidate: (name: string, tool: ChromeTool) => Promise<void>
}

const MOCK_KEY = Symbol.for('vowen.test.externalToolsUpdateMocks')
const mockState: UpdateMockState = {
  mirrorWrites: [],
  planChromeUpdate: undefined,
  planGithubUpdate: undefined,
  planNativeClientUpdate: undefined,
  reconcileGitSubmodules: () => [],
  reconcileNpm: async () => {},
  resolveTargets: undefined,
  scriptArgs: [],
  spawnSync: () => ({ status: 1, stdout: '' }),
  stdout: [],
  verifyChromeCandidate: async () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

function resetMocks(): void {
  mockState.mirrorWrites = []
  mockState.planChromeUpdate = undefined
  mockState.planGithubUpdate = undefined
  mockState.planNativeClientUpdate = undefined
  mockState.reconcileGitSubmodules = () => []
  mockState.reconcileNpm = async () => {}
  mockState.resolveTargets = undefined
  mockState.scriptArgs = []
  mockState.spawnSync = () => ({ status: 1, stdout: '' })
  mockState.stdout = []
  mockState.verifyChromeCandidate = async () => {}
}

const MOCK_QUERY = '?update-mock=1'

const WRAPPER_SOURCES = new Map<string, string>([
  [
    'mock:update-child-process',
    `
const state = globalThis[Symbol.for('vowen.test.externalToolsUpdateMocks')]
export function spawnSync(command, args, options) {
  return state.spawnSync(command, args, options)
}
`,
  ],
  [
    `${scriptUrl('process/script-output.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('process/script-output.mts')}'
const state = globalThis[Symbol.for('vowen.test.externalToolsUpdateMocks')]
export function getScriptArgs() {
  return state.scriptArgs
}
export function writeScriptStdout(chunk) {
  state.stdout.push(String(chunk))
  return true
}
export const writeScriptStderr = real.writeScriptStderr
export const scriptStdio = real.scriptStdio
export const getScriptLogger = real.getScriptLogger
`,
  ],
  [
    `${scriptUrl('fs/mirror-lock.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.test.externalToolsUpdateMocks')]
export function writeThroughMirrorLock(manifestPath, content) {
  state.mirrorWrites.push({ path: manifestPath, content })
}
`,
  ],
  [
    `${scriptUrl('external-tools/_shared.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('external-tools/_shared.mts')}'
const state = globalThis[Symbol.for('vowen.test.externalToolsUpdateMocks')]
export const npmPackageName = real.npmPackageName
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
    `${scriptUrl('external-tools/github.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('external-tools/github.mts')}'
const state = globalThis[Symbol.for('vowen.test.externalToolsUpdateMocks')]
export const computeSoakBypass = real.computeSoakBypass
export function planGithubUpdate(name, tool, soakMinutes, soakExclude) {
  return state.planGithubUpdate
    ? state.planGithubUpdate(name, tool, soakMinutes, soakExclude)
    : Promise.resolve(undefined)
}
`,
  ],
  [
    `${scriptUrl('external-tools/native-client.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('external-tools/native-client.mts')}'
const state = globalThis[Symbol.for('vowen.test.externalToolsUpdateMocks')]
export const isNativeClientTool = real.isNativeClientTool
export function planNativeClientUpdate(name, tool, soakMinutes, soakExclude) {
  return state.planNativeClientUpdate
    ? state.planNativeClientUpdate(name, tool, soakMinutes, soakExclude)
    : Promise.resolve(undefined)
}
`,
  ],
  [
    `${scriptUrl('external-tools/chrome.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('external-tools/chrome.mts')}'
const state = globalThis[Symbol.for('vowen.test.externalToolsUpdateMocks')]
export const isChromeTool = real.isChromeTool
export function planChromeUpdate(name, tool, soakMinutes, soakExclude) {
  return state.planChromeUpdate
    ? state.planChromeUpdate(name, tool, soakMinutes, soakExclude)
    : Promise.resolve(undefined)
}
`,
  ],
  [
    `${scriptUrl('external-tools/git/submodule.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.test.externalToolsUpdateMocks')]
export function reconcileGitSubmodules(manifestPath, tools, options) {
  return state.reconcileGitSubmodules(manifestPath, tools, options)
}
`,
  ],
  [
    `${scriptUrl('update/npm.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.test.externalToolsUpdateMocks')]
export function reconcileNpm() {
  return state.reconcileNpm()
}
`,
  ],
  [
    `${scriptUrl('update/chrome.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.test.externalToolsUpdateMocks')]
export function verifyChromeCandidate(name, tool) {
  return state.verifyChromeCandidate(name, tool)
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../soak-rules.mts' &&
      context.parentURL?.includes('/.vowen/scripts/')
    ) {
      return { shortCircuit: true, url: SOAK_RULES_URL }
    }
    if (context.parentURL === UPDATE_URL) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:update-child-process' }
      }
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

const updateMod = (await import(UPDATE_URL)) as typeof UpdateModule
const {
  applyNpmRestamp,
  curlAssetDigests,
  curlJson,
  curlSha512,
  fetchNpmVersionIntegrity,
  hexToSri,
  isForwardBump,
  isGithubTool,
  isNpmTool,
  main,
  parseArgs,
  pickNewestSoakedNpm,
  pickNewestSoakedNpmCli,
  planAllUpdates,
  planNpmUpdate,
  readSoakPolicy,
  sweepManifest,
} = updateMod

const VALID_INTEGRITY =
  'sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=='

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-update-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeNpmTool(overrides: Partial<NpmTool> = {}): NpmTool {
  return {
    origin: 'npm',
    repository: 'npm:demo',
    version: '1.0.0',
    integrity: VALID_INTEGRITY,
    ...overrides,
  }
}

function makeGithubTool(
  overrides: Partial<GithubReleaseTool> = {},
): GithubReleaseTool {
  return {
    origin: 'gh-asset',
    repository: 'github:owner/tool',
    version: '1.0.0',
    tag: 'v1.0.0',
    platforms: {
      'linux-x64': {
        asset: 'tool-linux-x64.tar.gz',
        integrity: VALID_INTEGRITY,
      },
    },
    ...overrides,
  }
}

function makeChromeTool(overrides: Partial<ChromeTool> = {}): ChromeTool {
  return {
    origin: 'node-dist',
    version: '130.0.6723.58-1',
    platforms: {
      'linux-x64': {
        asset:
          'https://dl.google.com/linux/chrome/deb/pool/main/g/google-chrome-stable/google-chrome-stable_130.0.6723.58-1_amd64.deb',
        integrity: VALID_INTEGRITY,
      },
    },
    ...overrides,
  }
}

function makeNativeTool(
  overrides: Partial<NativeClientTool> = {},
): NativeClientTool {
  return {
    origin: 'native',
    repository: 'claude',
    version: '1.0.0',
    platforms: {
      'linux-x64': {
        asset: 'claude',
        integrity: `sha256-${'a'.repeat(43)}=`,
      },
    },
    ...overrides,
  }
}

function writeManifest(filePath: string, tools: Record<string, Tool>): string {
  writeFileSync(filePath, `${JSON.stringify({ tools }, null, 2)}\n`)
  return filePath
}

test('type guards and readSoakPolicy inspect tool shapes and yaml soak rules', t => {
  resetMocks()
  assert.equal(isNpmTool(makeNpmTool()), true)
  assert.equal(isNpmTool(makeGithubTool()), false)
  assert.equal(
    isNpmTool({ origin: 'npm', repository: 'npm:x' } as unknown as Tool),
    false,
  )

  assert.equal(isGithubTool(makeGithubTool()), true)
  assert.equal(isGithubTool(makeNpmTool()), false)
  assert.equal(
    isGithubTool({
      origin: 'gh-asset',
      repository: 'github:owner/tool',
      tag: 'v1.0.0',
    } as unknown as Tool),
    false,
  )

  const dir = createTempDir(t)
  const yamlPath = path.join(dir, 'pnpm-workspace.yaml')
  writeFileSync(
    yamlPath,
    [
      'minimumReleaseAge: 10080',
      'minimumReleaseAgeExclude:',
      "  - '@stuie/*'",
      "  - 'socket'",
    ].join('\n'),
  )
  assert.deepEqual(readSoakPolicy(yamlPath), {
    minutes: 10_080,
    exclude: ['@stuie/*', 'socket'],
  })
})

test('curlJson, curlAssetDigests, curlSha512, and hexToSri handle curl output and errors', () => {
  resetMocks()

  assert.equal(
    curlJson('https://example.com', { headers: ['X-Bad: foo\r\nbar'] }),
    undefined,
  )
  assert.equal(
    curlJson('https://example.com', { headers: ['X-Null: a\0b'] }),
    undefined,
  )

  let seenCall: {
    command: string
    args: readonly string[]
    options?: Record<string, unknown> | undefined
  } = { command: '', args: [] }
  mockState.spawnSync = (command, args, options) => {
    seenCall = { command, args, options }
    return { status: 0, stdout: '{"ok":true}' }
  }
  assert.deepEqual(
    curlJson('https://api.example.com/data', {
      headers: ['User-Agent: test-agent'],
    }),
    { ok: true },
  )
  assert.equal(seenCall.command, 'curl')
  assert.equal(
    seenCall.options?.['input'],
    'Accept: application/json\nUser-Agent: test-agent\n',
  )

  mockState.spawnSync = () => ({ status: 2, stdout: '{"ok":true}' })
  assert.equal(curlJson('https://api.example.com/fail'), undefined)

  mockState.spawnSync = () => ({ status: 0, stdout: '{invalid json' })
  assert.equal(curlJson('https://api.example.com/bad-json'), undefined)

  const payload = Buffer.from('binary-asset-bytes')
  const expectedSha256 = crypto
    .createHash('sha256')
    .update(payload)
    .digest('hex')
  const expectedSha512 = crypto
    .createHash('sha512')
    .update(payload)
    .digest('hex')

  mockState.spawnSync = () => ({ status: 0, stdout: payload })
  assert.deepEqual(curlAssetDigests('https://example.com/asset.tgz'), {
    sha256: expectedSha256,
    sha512: expectedSha512,
  })
  assert.equal(curlSha512('https://example.com/asset.tgz'), expectedSha512)
  assert.equal(
    hexToSri(expectedSha512),
    `sha512-${Buffer.from(expectedSha512, 'hex').toString('base64')}`,
  )

  mockState.spawnSync = () => ({ status: 1, stdout: payload })
  assert.equal(curlAssetDigests('https://example.com/fail.tgz'), undefined)
  assert.equal(curlSha512('https://example.com/fail.tgz'), undefined)

  mockState.spawnSync = () => ({ status: 0, stdout: undefined })
  assert.equal(curlAssetDigests('https://example.com/empty.tgz'), undefined)
})

test('fetchNpmVersionIntegrity resolves SRI integrity and tolerates registry errors', async t => {
  resetMocks()

  let mode: 'ok' | 'http-error' | 'throw' | 'non-object' | 'missing-integrity' =
    'ok'
  t.mock.method(globalThis, 'fetch', async () => {
    if (mode === 'throw') {
      throw new Error('socket hang up')
    }
    if (mode === 'http-error') {
      return { ok: false, json: async () => ({}) } as unknown as Response
    }
    if (mode === 'non-object') {
      return {
        ok: true,
        json: async () => 'not-an-object',
      } as unknown as Response
    }
    if (mode === 'missing-integrity') {
      return {
        ok: true,
        json: async () => ({ versions: { '1.2.3': { dist: {} } } }),
      } as unknown as Response
    }
    return {
      ok: true,
      json: async () => ({
        versions: { '1.2.3': { dist: { integrity: 'sha512-abc' } } },
      }),
    } as unknown as Response
  })

  assert.equal(await fetchNpmVersionIntegrity('demo', '1.2.3'), 'sha512-abc')
  mode = 'http-error'
  assert.equal(await fetchNpmVersionIntegrity('demo', '1.2.3'), undefined)
  mode = 'throw'
  assert.equal(await fetchNpmVersionIntegrity('demo', '1.2.3'), undefined)
  mode = 'non-object'
  assert.equal(await fetchNpmVersionIntegrity('demo', '1.2.3'), undefined)
  mode = 'missing-integrity'
  assert.equal(await fetchNpmVersionIntegrity('demo', '1.2.3'), undefined)
})

test('pickNewestSoakedNpm filters time/prerelease entries and selects highest soaked semver', () => {
  resetMocks()

  // Non-metadata response
  mockState.spawnSync = () => ({ status: 0, stdout: JSON.stringify(null) })
  assert.equal(pickNewestSoakedNpm('demo', 10_080, []), undefined)

  const recentIso = new Date(Date.now() - 5 * 60_000).toISOString()
  const oldIso = '2020-01-01T00:00:00.000Z'
  const newerBackportIso = '2021-01-01T00:00:00.000Z'

  // Filters invalid timestamps, created/modified, prereleases, soaking versions,
  // and picks highest semver (12.0.1 over 10.9.9 even though 10.9.9 was published later).
  mockState.spawnSync = () => ({
    status: 0,
    stdout: JSON.stringify({
      time: {
        created: oldIso,
        modified: recentIso,
        '0.9.0': 12_345,
        '0.9.1': 'not-a-date',
        '10.9.9': newerBackportIso,
        '12.0.1': oldIso,
        '13.0.0-rc.1': oldIso,
        '14.0.0': recentIso,
      },
      versions: {
        '10.9.9': { dist: { integrity: 'sha512-backport' } },
        '12.0.1': { dist: { integrity: 'sha512-highest' } },
        '14.0.0': { dist: { integrity: 'sha512-fresh' } },
      },
    }),
  })
  assert.deepEqual(pickNewestSoakedNpm('demo', 10_080, []), {
    version: '12.0.1',
    integrity: 'sha512-highest',
    publishedAt: oldIso,
  })

  // Soak exclusion bypasses window for fresh 14.0.0; vowen-sourced package also bypasses
  assert.deepEqual(pickNewestSoakedNpm('demo', 10_080, ['demo']), {
    version: '14.0.0',
    integrity: 'sha512-fresh',
    publishedAt: recentIso,
  })
  assert.deepEqual(pickNewestSoakedNpm('socket', 10_080, []), {
    version: '14.0.0',
    integrity: 'sha512-fresh',
    publishedAt: recentIso,
  })

  // No candidates at all -> undefined
  mockState.spawnSync = () => ({
    status: 0,
    stdout: JSON.stringify({
      time: { '1.0.0': recentIso },
      versions: { '1.0.0': { dist: { integrity: 'sha512-x' } } },
    }),
  })
  assert.equal(pickNewestSoakedNpm('demo', 10_080, []), undefined)

  // Non-semver candidate where maxVersion returns undefined -> undefined
  mockState.spawnSync = () => ({
    status: 0,
    stdout: JSON.stringify({
      time: { not_semver: oldIso },
      versions: { not_semver: { dist: { integrity: 'sha512-x' } } },
    }),
  })
  assert.equal(pickNewestSoakedNpm('demo', 10_080, []), undefined)

  // Missing integrity for selected version -> undefined
  mockState.spawnSync = () => ({
    status: 0,
    stdout: JSON.stringify({
      time: { '1.2.3': oldIso },
      versions: { '1.2.3': { dist: {} } },
    }),
  })
  assert.equal(pickNewestSoakedNpm('demo', 10_080, []), undefined)
})

test('pickNewestSoakedNpmCli validates endpoints, filters releases, and handles bypass', () => {
  resetMocks()
  const nowMs = Date.parse('2026-11-29T12:00:00.000Z')
  const soakedIso = '2026-11-20T00:00:00.000Z'
  const freshIso = '2026-11-29T11:00:00.000Z'

  // Missing GitHub releases array throws
  mockState.spawnSync = (_cmd, args) => {
    const url = args.at(-1) ?? ''
    if (url.includes('api.github.com')) {
      return { status: 0, stdout: JSON.stringify({ message: 'rate limit' }) }
    }
    return { status: 0, stdout: JSON.stringify({ time: {}, versions: {} }) }
  }
  assert.throws(
    () => pickNewestSoakedNpmCli(10_080, [], { nowMs }),
    /npm\/cli release metadata could not be verified/,
  )

  // Invalid npm metadata throws
  mockState.spawnSync = (_cmd, args) => {
    const url = args.at(-1) ?? ''
    if (url.includes('api.github.com')) {
      return { status: 0, stdout: JSON.stringify([]) }
    }
    return { status: 0, stdout: JSON.stringify(null) }
  }
  assert.throws(
    () => pickNewestSoakedNpmCli(10_080, [], { nowMs }),
    /npm registry metadata could not be verified/,
  )

  // Candidate filtering across drafts, prereleases, bad tags, soak timestamps, missing integrity
  mockState.spawnSync = (_cmd, args) => {
    const url = args.at(-1) ?? ''
    if (url.includes('api.github.com')) {
      return {
        status: 0,
        stdout: JSON.stringify([
          null,
          {
            draft: true,
            prerelease: false,
            tag_name: 'v10.9.9',
            published_at: soakedIso,
          },
          {
            draft: false,
            prerelease: true,
            tag_name: 'v10.9.8',
            published_at: soakedIso,
          },
          {
            draft: false,
            prerelease: false,
            tag_name: 123,
            published_at: soakedIso,
          },
          {
            draft: false,
            prerelease: false,
            tag_name: 'invalid-tag',
            published_at: soakedIso,
          },
          {
            draft: false,
            prerelease: false,
            tag_name: 'v10.9.0-beta.1',
            published_at: soakedIso,
          },
          {
            draft: false,
            prerelease: false,
            tag_name: 'v10.8.0',
            published_at: soakedIso,
          },
          {
            draft: false,
            prerelease: false,
            tag_name: 'v10.7.0',
            published_at: soakedIso,
          },
          {
            draft: false,
            prerelease: false,
            tag_name: 'v10.9.1',
            published_at: soakedIso,
          },
          {
            draft: false,
            prerelease: false,
            tag_name: 'v10.9.2',
            published_at: soakedIso,
          },
          {
            draft: false,
            prerelease: false,
            tag_name: 'v11.0.0',
            published_at: freshIso,
          },
        ]),
      }
    }
    return {
      status: 0,
      stdout: JSON.stringify({
        time: {
          '10.7.0': 'bad-date',
          '10.9.1': soakedIso,
          '10.9.2': soakedIso,
          '11.0.0': freshIso,
        },
        versions: {
          '10.9.1': { dist: { integrity: 'sha512-1091' } },
          '10.9.2': { dist: {} },
          '11.0.0': { dist: { integrity: 'sha512-1100' } },
        },
      }),
    }
  }

  assert.deepEqual(
    { ...pickNewestSoakedNpmCli(10_080, [], { nowMs }) },
    {
      version: '10.9.1',
      publishedAt: soakedIso,
      integrity: 'sha512-1091',
    },
  )

  // With soak exclusion for 'npm', fresh 11.0.0 wins
  assert.deepEqual(
    { ...pickNewestSoakedNpmCli(10_080, ['npm'], { nowMs }) },
    {
      version: '11.0.0',
      publishedAt: freshIso,
      integrity: 'sha512-1100',
    },
  )

  // Empty candidates -> undefined
  mockState.spawnSync = (_cmd, args) => {
    const url = args.at(-1) ?? ''
    if (url.includes('api.github.com')) {
      return { status: 0, stdout: JSON.stringify([]) }
    }
    return { status: 0, stdout: JSON.stringify({ time: {}, versions: {} }) }
  }
  assert.equal(pickNewestSoakedNpmCli(10_080, [], { nowMs }), undefined)
})

test('isForwardBump guards downgrades and invalid versions', () => {
  assert.equal(isForwardBump('1.0.0', '1.1.0'), true)
  assert.equal(isForwardBump('1.0.0', 'v1.1.0'), true)
  assert.equal(isForwardBump('1.1.0', '1.1.0'), false)
  assert.equal(isForwardBump('1.2.0', '1.1.0'), false)
  assert.equal(isForwardBump('not-a-version', '1.1.0'), false)
  assert.equal(isForwardBump('1.0.0', 'not-a-version'), false)
})

test('planNpmUpdate plans bumps, routes npm CLI, and stamps or drops soakBypass', () => {
  resetMocks()

  // Non-npm repository -> undefined
  assert.equal(
    planNpmUpdate(
      'bad',
      makeNpmTool({ repository: 'github:owner/repo' }),
      10_080,
      [],
    ),
    undefined,
  )

  // No newer version / downgrade -> undefined
  const oldIso = '2020-01-01T00:00:00.000Z'
  mockState.spawnSync = () => ({
    status: 0,
    stdout: JSON.stringify({
      time: { '1.0.0': oldIso },
      versions: { '1.0.0': { dist: { integrity: 'sha512-same' } } },
    }),
  })
  assert.equal(planNpmUpdate('demo', makeNpmTool(), 10_080, []), undefined)

  // Soak-cleared bump drops stale soakBypass
  const toolWithBypass = makeNpmTool({
    soakBypass: {
      version: '1.0.0',
      published: '2020-01-01',
      removable: '2020-01-08',
    },
  })
  mockState.spawnSync = () => ({
    status: 0,
    stdout: JSON.stringify({
      time: { '2.0.0': oldIso },
      versions: { '2.0.0': { dist: { integrity: 'sha512-new' } } },
    }),
  })
  const clearedPlan = planNpmUpdate('demo', toolWithBypass, 10_080, [])
  assert.ok(clearedPlan)
  assert.equal(clearedPlan.oldVersion, '1.0.0')
  assert.equal(clearedPlan.newVersion, '2.0.0')
  assert.equal(clearedPlan.npmIntegrity, 'sha512-new')
  assert.equal(clearedPlan.npmPublishedAt, oldIso)
  assert.equal(toolWithBypass.soakBypass, undefined)
  assert.ok(clearedPlan.changes.includes('soakBypass dropped (soak cleared)'))

  // Still-soaking bump excluded by entry name (not npmName) stamps soakBypass
  const freshIso = new Date(Date.now() - 60_000).toISOString()
  const toolFresh = makeNpmTool({ repository: 'npm:@other/pkg' })
  mockState.spawnSync = () => ({
    status: 0,
    stdout: JSON.stringify({
      time: { '2.1.0': freshIso },
      versions: { '2.1.0': { dist: { integrity: 'sha512-fresh210' } } },
    }),
  })
  const bypassPlan = planNpmUpdate('alias-name', toolFresh, 10_080, [
    'alias-name',
  ])
  assert.ok(bypassPlan)
  assert.ok(toolFresh.soakBypass)
  assert.equal(toolFresh.soakBypass.version, '2.1.0')
  assert.ok(bypassPlan.changes.some(c => c.startsWith('soakBypass → 2.1.0')))

  // Entry named 'npm' routes to pickNewestSoakedNpmCli
  mockState.spawnSync = (_cmd, args) => {
    const url = args.at(-1) ?? ''
    if (url.includes('api.github.com')) {
      return {
        status: 0,
        stdout: JSON.stringify([
          {
            draft: false,
            prerelease: false,
            tag_name: 'v11.2.0',
            published_at: oldIso,
          },
        ]),
      }
    }
    return {
      status: 0,
      stdout: JSON.stringify({
        time: { '11.2.0': oldIso },
        versions: { '11.2.0': { dist: { integrity: 'sha512-npm1120' } } },
      }),
    }
  }
  const npmCliPlan = planNpmUpdate(
    'npm',
    makeNpmTool({ repository: 'npm:npm', version: '11.1.0' }),
    10_080,
    [],
  )
  assert.ok(npmCliPlan)
  assert.equal(npmCliPlan.newVersion, '11.2.0')
})

test('planAllUpdates routes every tool type, verifies chrome under apply, and isolates failures', async () => {
  resetMocks()

  const npmTool = makeNpmTool()
  const ghTool = makeGithubTool()
  const ghSameVerTool = makeGithubTool({ repository: 'github:owner/same' })
  const nativeTool = makeNativeTool()
  const chromeApplyTool = makeChromeTool({
    soakBypass: {
      version: '130.0.6723.58-1',
      published: '2026-11-28',
      removable: '2026-12-05',
    },
  })
  const chromeSkipTool = makeChromeTool({ version: '131.0.0.0-1' })
  const gitTool: Tool = {
    origin: 'git',
    repository: 'https://github.com/org/repo.git',
    ref: 'main',
    sha: 'deadbeef',
  }
  const unknownTool = {
    origin: 'cargo',
    crate: 'foo',
    binary: 'foo',
    version: '1.0.0',
  } as Tool

  let verifiedWithDynamicImport = false
  mockState.verifyChromeCandidate = async (name, candidate) => {
    verifiedWithDynamicImport = true
    assert.equal(name, 'google-chrome-stable')
    assert.equal(candidate.version, '132.0.0.0-1')
  }

  const result = await planAllUpdates(
    {
      npmTool,
      ghTool,
      ghSameVerTool,
      nativeTool,
      'google-chrome-stable': chromeApplyTool,
      'google-chrome-beta': chromeSkipTool,
      gitTool,
      unknownTool,
      failingTool: makeNpmTool({ repository: 'npm:fail' }),
    },
    10_080,
    [],
    { apply: true },
    {
      planNpmUpdate: name => {
        if (name === 'failingTool') {
          throw new Error('registry exploded')
        }
        return {
          name,
          oldVersion: '1.0.0',
          newVersion: '1.1.0',
          changes: ['version: 1.0.0 → 1.1.0'],
        }
      },
      planGithubUpdate: async (name, tool) => {
        if (name === 'ghSameVerTool') {
          return {
            name,
            oldVersion: tool.version,
            newVersion: tool.version,
            changes: ['integrity repaired'],
          }
        }
        return {
          name,
          oldVersion: tool.version,
          newVersion: '2.0.0',
          changes: ['version: 1.0.0 → 2.0.0'],
        }
      },
      planNativeClientUpdate: async name => ({
        name,
        oldVersion: '1.0.0',
        newVersion: '1.2.0',
        changes: ['version: 1.0.0 → 1.2.0'],
      }),
      planChromeUpdate: async (name, candidate) => {
        if (name === 'google-chrome-beta') {
          return undefined
        }
        candidate.version = '132.0.0.0-1'
        delete candidate.soakBypass
        return {
          name,
          oldVersion: '130.0.6723.58-1',
          newVersion: '132.0.0.0-1',
          changes: ['version: 130.0.6723.58-1 → 132.0.0.0-1'],
        }
      },
    },
  )

  assert.equal(verifiedWithDynamicImport, true)
  assert.equal(ghTool.version, '2.0.0')
  assert.equal(ghSameVerTool.version, '1.0.0')
  assert.equal(chromeApplyTool.version, '132.0.0.0-1')
  assert.equal(chromeApplyTool.soakBypass, undefined)
  assert.equal(result.updates.length, 5)
  assert.deepEqual(result.failures, [
    { name: 'failingTool', error: 'registry exploded' },
  ])
  assert.ok(
    mockState.stdout.some(line =>
      line.includes('unknownTool: skipped (unknown tool shape)'),
    ),
  )
  assert.ok(
    mockState.stdout.some(line =>
      line.includes('failingTool: FAILED — registry exploded'),
    ),
  )

  // Explicit verifyChromeCandidate dep in dry-run (apply omitted -> false) skips verification,
  // while apply: true invokes custom verifyChromeCandidate
  const chromeWithDep = makeChromeTool()
  let customVerifyCalls = 0
  await planAllUpdates(
    { 'google-chrome-stable': chromeWithDep },
    10_080,
    [],
    undefined,
    {
      planChromeUpdate: async (name, candidate) => {
        candidate.version = '133.0.0.0-1'
        candidate.soakBypass = {
          version: '133.0.0.0-1',
          published: '2026-11-28',
          removable: '2026-12-05',
        }
        return {
          name,
          oldVersion: '130.0.6723.58-1',
          newVersion: '133.0.0.0-1',
          changes: ['bump'],
        }
      },
      verifyChromeCandidate: async () => {
        customVerifyCalls += 1
      },
    },
  )
  assert.equal(customVerifyCalls, 0)
  assert.equal(chromeWithDep.version, '133.0.0.0-1')
  assert.ok(chromeWithDep.soakBypass)

  await planAllUpdates(
    { 'google-chrome-stable': chromeWithDep },
    10_080,
    [],
    { apply: true },
    {
      planChromeUpdate: async name => ({
        name,
        oldVersion: '133.0.0.0-1',
        newVersion: '134.0.0.0-1',
        changes: ['bump'],
      }),
      verifyChromeCandidate: async () => {
        customVerifyCalls += 1
      },
    },
  )
  assert.equal(customVerifyCalls, 1)
})

test('applyNpmRestamp updates npm pins from planned metadata or fallback lookup', () => {
  resetMocks()
  const oldIso = '2020-01-01T00:00:00.000Z'

  const json: ExternalToolsJson = {
    tools: {
      planned: makeNpmTool(),
      fallback: makeNpmTool({ repository: 'npm:fallback' }),
      noFallback: makeNpmTool({ repository: 'npm:none' }),
      badRepo: makeNpmTool({ repository: 'github:owner/repo' }),
      gh: makeGithubTool(),
    },
  }

  mockState.spawnSync = (_cmd, args) => {
    const url = args.at(-1) ?? ''
    if (url.endsWith('/fallback')) {
      return {
        status: 0,
        stdout: JSON.stringify({
          time: { '3.0.0': oldIso },
          versions: { '3.0.0': { dist: { integrity: 'sha512-fallback3' } } },
        }),
      }
    }
    return { status: 1, stdout: '' }
  }

  applyNpmRestamp(
    json,
    [
      {
        name: 'missing',
        oldVersion: '1.0.0',
        newVersion: '2.0.0',
        changes: [],
      },
      {
        name: 'gh',
        oldVersion: '1.0.0',
        newVersion: '2.0.0',
        changes: [],
      },
      {
        name: 'badRepo',
        oldVersion: '1.0.0',
        newVersion: '2.0.0',
        changes: [],
      },
      {
        name: 'planned',
        oldVersion: '1.0.0',
        newVersion: '2.0.0',
        changes: [],
        npmIntegrity: 'sha512-planned2',
        npmPublishedAt: oldIso,
      },
      {
        name: 'fallback',
        oldVersion: '1.0.0',
        newVersion: '3.0.0',
        changes: [],
      },
      {
        name: 'noFallback',
        oldVersion: '1.0.0',
        newVersion: '4.0.0',
        changes: [],
      },
    ],
    10_080,
    [],
  )

  assert.equal((json.tools['planned'] as NpmTool).version, '2.0.0')
  assert.equal((json.tools['planned'] as NpmTool).integrity, 'sha512-planned2')
  assert.equal((json.tools['fallback'] as NpmTool).version, '3.0.0')
  assert.equal(
    (json.tools['fallback'] as NpmTool).integrity,
    'sha512-fallback3',
  )
  assert.equal((json.tools['noFallback'] as NpmTool).version, '1.0.0')

  assert.throws(
    () =>
      applyNpmRestamp(
        json,
        [
          {
            name: 'noFallback',
            oldVersion: '1.0.0',
            newVersion: '4.0.0',
            changes: [],
          },
        ],
        10_080,
        [],
        { requirePlannedCandidate: true },
      ),
    /Missing planned npm candidate/,
  )
})

test('parseArgs parses flags, defaults to getScriptArgs, and rejects unknown flags', () => {
  resetMocks()

  mockState.scriptArgs = ['--apply', '--force-soak', '--tool', 'demo']
  mockState.resolveTargets = options =>
    options?.target ? [options.target] : ['/tmp/a.json']

  assert.deepEqual(parseArgs(), {
    apply: true,
    forceSoak: true,
    targets: ['/tmp/a.json'],
    tool: 'demo',
  })

  assert.deepEqual(parseArgs(['--target', '/tmp/custom.json']), {
    apply: false,
    forceSoak: false,
    targets: ['/tmp/custom.json'],
    tool: undefined,
  })

  assert.throws(() => parseArgs(['--bogus']), /Unknown argument: --bogus/)
})

test('sweepManifest handles invalid files, missing tools, submodule updates, and --apply writes', async t => {
  resetMocks()
  const dir = createTempDir(t)

  // Missing / malformed manifest returns isolated failure
  const missingResult = await sweepManifest(
    path.join(dir, 'missing.json'),
    10_080,
    [],
  )
  assert.equal(missingResult.failures.length, 1)
  assert.deepEqual(missingResult.updates, [])

  const manifestPath = writeManifest(path.join(dir, 'external-tools.json'), {
    demo: makeNpmTool({ repository: 'npm:demo' }),
    subWithVersion: {
      origin: 'git',
      repository: 'https://github.com/org/sub1.git',
      ref: 'v1.0.0',
      sha: 'abc',
      version: '1.2.3',
    },
    subWithRef: {
      origin: 'git',
      repository: 'https://github.com/org/sub2.git',
      ref: 'v2.0.0',
      sha: 'def',
    },
    subFallback: {
      origin: 'gh-asset',
      repository: 'github:org/sub3',
      tag: 'v1.0.0',
      platforms: {
        'linux-x64': {
          asset: 'sub3-linux-x64.tar.gz',
          integrity: VALID_INTEGRITY,
        },
      },
    },
  })

  // Missing --tool returns toolFound: false
  const notFound = await sweepManifest(manifestPath, 10_080, [], {
    tool: 'absent',
  })
  assert.deepEqual(notFound, { failures: [], toolFound: false, updates: [] })

  // Dry-run with zero updates prints "All tools current."
  mockState.spawnSync = () => ({ status: 1, stdout: '' })
  const currentRes = await sweepManifest(manifestPath, 10_080, [])
  assert.equal(currentRes.updates.length, 0)
  assert.ok(mockState.stdout.some(line => line.includes('All tools current.')))

  // Submodule reconcile throwing is isolated in failures
  mockState.stdout = []
  mockState.reconcileGitSubmodules = () => {
    throw new Error('gitmodules broken')
  }
  const subFail = await sweepManifest(manifestPath, 10_080, [], {
    tool: 'demo',
    forceSoak: true,
  })
  assert.equal(subFail.failures.length, 1)
  assert.match(subFail.failures[0]!.error, /gitmodules broken/)

  // Apply with forceSoak across all tools + submodule plans writes manifest via mirror lock
  mockState.stdout = []
  mockState.mirrorWrites = []
  const freshIso = new Date(Date.now() - 60_000).toISOString()
  mockState.spawnSync = () => ({
    status: 0,
    stdout: JSON.stringify({
      time: { '1.5.0': freshIso },
      versions: { '1.5.0': { dist: { integrity: 'sha512-150' } } },
    }),
  })
  mockState.reconcileGitSubmodules = () => [
    { name: 'subWithVersion', changes: ['updated sub1'] },
    { name: 'subWithRef', changes: ['updated sub2'] },
    { name: 'subFallback', changes: ['updated sub3'] },
  ]

  const applied = await sweepManifest(manifestPath, 10_080, [], {
    apply: true,
    forceSoak: true,
  })
  assert.equal(applied.failures.length, 0)
  assert.equal(applied.updates.length, 4)
  assert.equal(applied.updates[1]!.newVersion, '1.2.3')
  assert.equal(applied.updates[2]!.newVersion, 'v2.0.0')
  assert.equal(applied.updates[3]!.newVersion, 'current')
  assert.equal(mockState.mirrorWrites.length, 1)
  const written = JSON.parse(
    mockState.mirrorWrites[0]!.content,
  ) as ExternalToolsJson
  assert.equal((written.tools['demo'] as NpmTool).version, '1.5.0')
  assert.equal((written.tools['demo'] as NpmTool).integrity, 'sha512-150')
  assert.ok(
    mockState.stdout.some(line => line.includes('Proposed updates (4):')),
  )
  assert.ok(mockState.stdout.some(line => line.includes('Wrote ')))
})

test('main orchestrates targets, dry-run/apply output, tool missing, failures, and manager reconciliation', async t => {
  resetMocks()
  const dir = createTempDir(t)
  const oldIso = '2020-01-01T00:00:00.000Z'

  // 1. No manifests found -> returns 1
  mockState.resolveTargets = () => []
  assert.equal(await main([]), 1)
  assert.ok(
    mockState.stdout.some(line =>
      line.includes('No external-tools.json manifests found.'),
    ),
  )

  const manifestPath = writeManifest(path.join(dir, 'external-tools.json'), {
    npm: makeNpmTool({ repository: 'npm:npm', version: '11.0.0' }),
    demo: makeNpmTool({ repository: 'npm:demo', version: '1.0.0' }),
  })
  mockState.resolveTargets = () => [manifestPath]

  // 2. --tool not found -> returns 1
  mockState.stdout = []
  assert.equal(await main(['--tool', 'missing-tool']), 1)
  assert.ok(
    mockState.stdout.some(line =>
      line.includes('Tool missing-tool was not found'),
    ),
  )

  // 3. Dry run with updates prints dry-run notice and returns 0
  mockState.stdout = []
  mockState.spawnSync = (_cmd, args) => {
    const url = args.at(-1) ?? ''
    if (url.endsWith('/demo')) {
      return {
        status: 0,
        stdout: JSON.stringify({
          time: { '1.2.0': oldIso },
          versions: { '1.2.0': { dist: { integrity: 'sha512-demo120' } } },
        }),
      }
    }
    return { status: 1, stdout: '' }
  }
  assert.equal(await main(['--tool', 'demo']), 0)
  assert.ok(
    mockState.stdout.some(line =>
      line.includes('Dry run. Pass --apply to write changes.'),
    ),
  )

  // 4. --apply with package-manager reconciliation failure -> returns 1
  mockState.stdout = []
  mockState.spawnSync = cmd => {
    if (cmd === process.execPath) {
      return { status: 1 }
    }
    return { status: 1, stdout: '' }
  }
  assert.equal(await main(['--apply']), 1)
  assert.ok(
    mockState.stdout.some(line =>
      line.includes('Package-manager reconciliation failed.'),
    ),
  )

  // 5. --apply with npm update succeeds and calls reconcileNpm()
  mockState.stdout = []
  let reconcileNpmCalls = 0
  mockState.reconcileNpm = async () => {
    reconcileNpmCalls += 1
  }
  mockState.spawnSync = (cmd, args) => {
    if (cmd === process.execPath) {
      return { status: 0 }
    }
    const url = args.at(-1) ?? ''
    if (url.includes('api.github.com')) {
      return {
        status: 0,
        stdout: JSON.stringify([
          {
            draft: false,
            prerelease: false,
            tag_name: 'v11.3.0',
            published_at: oldIso,
          },
        ]),
      }
    }
    if (url.endsWith('/npm')) {
      return {
        status: 0,
        stdout: JSON.stringify({
          time: { '11.3.0': oldIso },
          versions: { '11.3.0': { dist: { integrity: 'sha512-npm1130' } } },
        }),
      }
    }
    return { status: 1, stdout: '' }
  }
  assert.equal(await main(['--apply', '--tool', 'npm']), 0)
  assert.equal(reconcileNpmCalls, 1)

  // 6. --apply for non-manager tool skips pnpm reconciliation; isolated manifest failure returns 1
  mockState.stdout = []
  let pnpmSyncInvoked = false
  mockState.spawnSync = cmd => {
    if (cmd === process.execPath) {
      pnpmSyncInvoked = true
      return { status: 0 }
    }
    return { status: 1, stdout: '' }
  }
  mockState.resolveTargets = () => [manifestPath, path.join(dir, 'broken.json')]
  assert.equal(await main(['--apply', '--tool', 'demo']), 1)
  assert.equal(pnpmSyncInvoked, false)
  assert.ok(mockState.stdout.some(line => line.includes('tool(s) FAILED')))
})

test('CLI entrypoint responds to --describe and dry-run flags via import.meta.main', t => {
  const dir = createTempDir(t)
  const manifestPath = writeManifest(path.join(dir, 'external-tools.json'), {
    gitOnly: {
      origin: 'git',
      repository: 'https://github.com/org/repo.git',
      ref: 'main',
      sha: 'deadbeef',
    },
  })

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../soak-rules.mts' &&
      context.parentURL?.includes('/.vowen/scripts/')
    ) {
      return { shortCircuit: true, url: ${JSON.stringify(SOAK_RULES_URL)} }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const describeResult = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(preloadPath).href, UPDATE_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(
    describeResult.stdout,
    /bump external-tools\.json entries to their newest soak-cleared release/,
  )

  const dryRunResult = spawnSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(preloadPath).href,
      UPDATE_PATH,
      '--target',
      manifestPath,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(dryRunResult.status, 0, dryRunResult.stderr)
  assert.match(dryRunResult.stdout, /All tools current\./)
  assert.equal(readFileSync(manifestPath, 'utf8').includes('"gitOnly"'), true)
})
