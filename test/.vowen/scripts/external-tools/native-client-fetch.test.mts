import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { NativeCandidate } from '../../../../.vowen/scripts/external-tools/native-client.mts'

const SIGNING_FINGERPRINT = '31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE'

interface NativeFetchMockState {
  openCodeCandidate: NativeCandidate
  openCodeCalls: number
  gitHubResponse: unknown
  gitHubCalls: Array<{ url: string; options: unknown }>
  spawnSyncImpl: (
    command: string,
    args: readonly string[],
    options?: unknown,
  ) => { status: number | null; stdout: string; stderr: string }
  nativeCandidateImpl: (
    repository: 'claude' | 'opencode',
    metadata: unknown,
  ) => NativeCandidate
}

const DEFAULT_CANDIDATE: NativeCandidate = {
  version: '2.1.0',
  published: '2026-07-01T00:00:00.000Z',
  platforms: {},
}

const MOCK_KEY = Symbol.for('vowen.test.nativeClientFetchMocks')
const mockState: NativeFetchMockState = {
  openCodeCandidate: DEFAULT_CANDIDATE,
  openCodeCalls: 0,
  gitHubResponse: [],
  gitHubCalls: [],
  spawnSyncImpl: () => ({ status: 0, stdout: '', stderr: '' }),
  nativeCandidateImpl: (_repo, metadata) => ({
    version: String((metadata as { version: string }).version),
    published: '2026-07-01T00:00:00.000Z',
    platforms: {},
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ncf-opencode') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeClientFetchMocks')]
          export function fetchOpenCodeCandidate() {
            state.openCodeCalls += 1
            return state.openCodeCandidate
          }
        `,
      }
    }
    if (url === 'mock:ncf-github') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeClientFetchMocks')]
          export async function fetchGitHub(url, options) {
            state.gitHubCalls.push({ url, options })
            return state.gitHubResponse
          }
        `,
      }
    }
    if (url === 'mock:ncf-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeClientFetchMocks')]
          export function spawnSync(command, args, options) {
            return state.spawnSyncImpl(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:ncf-native-client') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeClientFetchMocks')]
          export function nativeClientCandidate(repository, metadata) {
            return state.nativeCandidateImpl(repository, metadata)
          }
        `,
      }
    }
    if (url === 'mock:ncf-github-constants') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const GITHUB_RELEASES_TIMEOUT_MS = 380_000`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/external-tools/native-client-fetch.mts',
      )
    ) {
      const map: Record<string, string> = {
        './opencode/metadata.mts': 'mock:ncf-opencode',
        './github.mts': 'mock:ncf-github-constants',
        '../github/request.mts': 'mock:ncf-github',
        'node:child_process': 'mock:ncf-child-process',
        './native-client.mts': 'mock:ncf-native-client',
      }
      if (map[specifier]) {
        return { shortCircuit: true, url: map[specifier] }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { fetchNativeClientCandidate, verifyClaudeNativeManifest } =
  await import('../../../../.vowen/scripts/external-tools/native-client-fetch.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.openCodeCandidate = DEFAULT_CANDIDATE
  mockState.openCodeCalls = 0
  mockState.gitHubResponse = []
  mockState.gitHubCalls.length = 0
  mockState.spawnSyncImpl = () => ({ status: 0, stdout: '', stderr: '' })
  mockState.nativeCandidateImpl = (_repo, metadata) => ({
    version: String((metadata as { version: string }).version),
    published: '2026-07-01T00:00:00.000Z',
    platforms: {},
  })
}

function makeSpawnSyncMock(options: {
  curlFailOn?: string
  gpgImportStatus?: number
  gpgVerifyStatus?: number
  gpgVerifyStdout?: string
  manifestJson?: string
}): NativeFetchMockState['spawnSyncImpl'] {
  return (command, args) => {
    if (command === 'curl') {
      const outputIndex = args.indexOf('-o')
      const outPath = args[outputIndex + 1]!
      if (options.curlFailOn && outPath.endsWith(options.curlFailOn)) {
        return { status: 22, stdout: '', stderr: 'curl failed' }
      }
      if (outPath.endsWith('manifest.json')) {
        writeFileSync(
          outPath,
          options.manifestJson ?? JSON.stringify({ version: '1.2.3' }),
          'utf8',
        )
      } else {
        writeFileSync(outPath, 'sig-or-key', 'utf8')
      }
      return { status: 0, stdout: '', stderr: '' }
    }
    if (command === 'gpg' && args.includes('--import')) {
      return {
        status: options.gpgImportStatus ?? 0,
        stdout: '',
        stderr: '',
      }
    }
    if (command === 'gpg' && args.includes('--verify')) {
      return {
        status: options.gpgVerifyStatus ?? 0,
        stdout:
          options.gpgVerifyStdout ??
          `[GNUPG:] VALIDSIG ${SIGNING_FINGERPRINT} `,
        stderr: '',
      }
    }
    return { status: 1, stdout: '', stderr: '' }
  }
}

test('verifyClaudeNativeManifest rejects invalid version format', () => {
  resetMocks()
  assert.throws(
    () => verifyClaudeNativeManifest('1.2.3-beta.1'),
    /Invalid Claude release version/,
  )
})

test('verifyClaudeNativeManifest handles curl, gpg import, gpg verify, and manifest validation failures', () => {
  resetMocks()

  mockState.spawnSyncImpl = makeSpawnSyncMock({
    curlFailOn: 'manifest.json.sig',
  })
  assert.throws(
    () => verifyClaudeNativeManifest('1.2.3'),
    /Claude signed metadata download failed/,
  )

  mockState.spawnSyncImpl = makeSpawnSyncMock({ gpgImportStatus: 2 })
  assert.throws(
    () => verifyClaudeNativeManifest('1.2.3'),
    /Claude release signing key import failed/,
  )

  mockState.spawnSyncImpl = makeSpawnSyncMock({ gpgVerifyStatus: 1 })
  assert.throws(
    () => verifyClaudeNativeManifest('1.2.3'),
    /Claude manifest signature does not match/,
  )

  mockState.spawnSyncImpl = makeSpawnSyncMock({
    gpgVerifyStatus: 0,
    gpgVerifyStdout: '[GNUPG:] VALIDSIG DEADBEEF ',
  })
  assert.throws(
    () => verifyClaudeNativeManifest('1.2.3'),
    /Claude manifest signature does not match/,
  )

  mockState.spawnSyncImpl = makeSpawnSyncMock({
    manifestJson: JSON.stringify(['not-an-object']),
  })
  assert.throws(
    () => verifyClaudeNativeManifest('1.2.3'),
    /Claude manifest version mismatch/,
  )

  mockState.spawnSyncImpl = makeSpawnSyncMock({
    manifestJson: JSON.stringify({ version: '9.9.9' }),
  })
  assert.throws(
    () => verifyClaudeNativeManifest('1.2.3'),
    /Claude manifest version mismatch/,
  )
})

test('verifyClaudeNativeManifest returns parsed manifest when signature and version match', () => {
  resetMocks()
  mockState.spawnSyncImpl = makeSpawnSyncMock({
    manifestJson: JSON.stringify({ version: '1.2.3', buildDate: '2026-07-01' }),
  })

  assert.deepEqual(verifyClaudeNativeManifest('1.2.3'), {
    version: '1.2.3',
    buildDate: '2026-07-01',
  })
})

test('fetchNativeClientCandidate delegates opencode and handles claude release selection', async () => {
  resetMocks()

  const opencodeResult = await fetchNativeClientCandidate('opencode', 0)
  assert.equal(opencodeResult, DEFAULT_CANDIDATE)
  assert.equal(mockState.openCodeCalls, 1)

  mockState.gitHubResponse = { message: 'not an array' }
  await assert.rejects(
    () => fetchNativeClientCandidate('claude', Date.UTC(2026, 6, 10)),
    /Claude release metadata unavailable/,
  )

  const cutoff = Date.UTC(2026, 6, 10)
  mockState.gitHubResponse = [
    null,
    {
      tag_name: 'v1.0.0',
      published_at: '2026-07-01T00:00:00Z',
      draft: true,
      prerelease: false,
    },
    {
      tag_name: 'v1.0.1',
      published_at: '2026-07-01T00:00:00Z',
      draft: false,
      prerelease: true,
    },
    {
      tag_name: 'v1.0.2-rc.1',
      published_at: '2026-07-01T00:00:00Z',
      draft: false,
      prerelease: false,
    },
    {
      tag_name: 'v1.0.3',
      published_at: '2026-07-20T00:00:00Z',
      draft: false,
      prerelease: false,
    },
  ]
  assert.equal(await fetchNativeClientCandidate('claude', cutoff), undefined)

  mockState.gitHubResponse = [
    {
      tag_name: 'v1.2.3',
      published_at: '2026-07-05T00:00:00Z',
      draft: false,
      prerelease: false,
    },
  ]
  mockState.spawnSyncImpl = makeSpawnSyncMock({
    manifestJson: JSON.stringify({ version: '1.2.3' }),
  })
  const candidate = await fetchNativeClientCandidate('claude', cutoff)
  assert.equal(candidate?.version, '1.2.3')
  assert.equal(mockState.gitHubCalls.length, 3)
})
