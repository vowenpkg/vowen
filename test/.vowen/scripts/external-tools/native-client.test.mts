import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { PACK_APP_TRIPLETS } from '../../../../.vowen/scripts/util/pack-app-triplets.mts'
import type {
  NativeCandidate,
  NativeClientTool,
} from '../../../../.vowen/scripts/external-tools/native-client.mts'

const MOCK_KEY = Symbol.for('vowen.test.nativeClientDefaultFetch')
const mockState: {
  fetchImpl: (
    repository: NativeClientTool['repository'],
    cutoff: number,
  ) => Promise<NativeCandidate | undefined>
} = {
  fetchImpl: async () => undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:native-client-fetch') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeClientDefaultFetch')]
          export async function fetchNativeClientCandidate(repository, cutoff) {
            return state.fetchImpl(repository, cutoff)
          }
        `,
      }
    }
    if (url === 'mock:native-client-update') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function curlJson() {
            throw new Error('Unexpected curlJson call')
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === './native-client-fetch.mts' &&
      context.parentURL?.endsWith(
        '/.vowen/scripts/external-tools/native-client.mts',
      )
    ) {
      return { shortCircuit: true, url: 'mock:native-client-fetch' }
    }
    if (
      specifier === '../update.mts' &&
      context.parentURL?.endsWith(
        '/.vowen/scripts/external-tools/opencode/metadata.mts',
      )
    ) {
      return { shortCircuit: true, url: 'mock:native-client-update' }
    }
    return nextResolve(specifier, context)
  },
})

const { openCodePlatformArtifact } =
  await import('../../../../.vowen/scripts/external-tools/opencode/metadata.mts')
const { isNativeClientTool, nativeClientCandidate, planNativeClientUpdate } =
  await import('../../../../.vowen/scripts/external-tools/native-client.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const CLAUDE_CHECKSUM = 'ab'.repeat(32)
const CLAUDE_INTEGRITY = `sha256-${Buffer.from(CLAUDE_CHECKSUM, 'hex').toString('base64')}`
const OPENCODE_INTEGRITY = `sha512-${'B'.repeat(86)}==`

function makeClaudeMetadata(
  version = '2.0.0',
  buildDate = '2026-07-01T00:00:00.000Z',
) {
  const platforms: Record<string, unknown> = {}
  for (const platform of PACK_APP_TRIPLETS) {
    platforms[platform] = {
      checksum: CLAUDE_CHECKSUM,
      size: 1024,
      binary: `claude${platform.startsWith('win32') ? '.exe' : ''}`,
    }
  }
  return { version, buildDate, platforms }
}

function makeOpenCodeCandidate(
  version = '2.1.0',
  published = '2026-07-01T00:00:00.000Z',
): NativeCandidate {
  const platforms: NativeCandidate['platforms'] = {}
  for (const platform of PACK_APP_TRIPLETS) {
    platforms[platform] = {
      ...openCodePlatformArtifact(platform, version),
      integrity: OPENCODE_INTEGRITY,
    }
  }
  return { version, published, platforms }
}

function makeTool(
  repository: NativeClientTool['repository'] = 'claude',
  version = '1.0.0',
): NativeClientTool {
  return {
    origin: 'native',
    repository,
    version,
    platforms: {},
  }
}

test('isNativeClientTool identifies valid claude and opencode tools', () => {
  assert.equal(isNativeClientTool(makeTool('claude')), true)
  assert.equal(isNativeClientTool(makeTool('opencode')), true)
  assert.equal(isNativeClientTool(null), false)
  assert.equal(isNativeClientTool('native'), false)
  assert.equal(
    isNativeClientTool({ origin: 'npm', repository: 'claude' }),
    false,
  )
  assert.equal(
    isNativeClientTool({ origin: 'native', repository: 'other' }),
    false,
  )
})

test('nativeClientCandidate validates claude metadata and delegates opencode', () => {
  const opencodeCandidate = makeOpenCodeCandidate('2.2.0')
  assert.deepEqual(
    nativeClientCandidate('opencode', opencodeCandidate),
    opencodeCandidate,
  )

  const claude = nativeClientCandidate('claude', makeClaudeMetadata('2.3.4'))
  assert.equal(claude.version, '2.3.4')
  assert.equal(claude.published, '2026-07-01T00:00:00.000Z')
  assert.equal(claude.platforms['darwin-arm64']?.integrity, CLAUDE_INTEGRITY)
  assert.equal(claude.platforms['win32-x64']?.binary, 'claude.exe')
  assert.equal(
    claude.platforms['win32-x64']?.source,
    'https://downloads.claude.ai/claude-code-releases/2.3.4/win32-x64/claude.exe',
  )

  for (const bad of [null, [], 'str']) {
    assert.throws(
      () => nativeClientCandidate('claude', bad),
      /Invalid native client metadata/,
    )
  }

  for (const version of [123, '1.2']) {
    assert.throws(
      () =>
        nativeClientCandidate('claude', { ...makeClaudeMetadata(), version }),
      /Invalid native client version/,
    )
  }

  for (const buildDate of [123, 'invalid-date']) {
    assert.throws(
      () =>
        nativeClientCandidate('claude', { ...makeClaudeMetadata(), buildDate }),
      /Invalid native publication time/,
    )
  }

  assert.throws(
    () =>
      nativeClientCandidate('claude', {
        ...makeClaudeMetadata(),
        platforms: null,
      }),
    /Missing native integrity/,
  )

  const base = makeClaudeMetadata()
  for (const entry of [
    null,
    { checksum: 'bad', size: 10, binary: 'claude' },
    { checksum: CLAUDE_CHECKSUM, size: 0, binary: 'claude' },
    { checksum: CLAUDE_CHECKSUM, size: 1.5, binary: 'claude' },
  ]) {
    assert.throws(
      () =>
        nativeClientCandidate('claude', {
          ...base,
          platforms: { ...base.platforms, 'darwin-arm64': entry },
        }),
      /Missing native integrity/,
    )
  }

  assert.throws(
    () =>
      nativeClientCandidate('claude', {
        ...base,
        platforms: {
          ...base.platforms,
          'darwin-arm64': {
            checksum: CLAUDE_CHECKSUM,
            size: 10,
            binary: 'claude.exe',
          },
        },
      }),
    /Unexpected Claude binary name/,
  )
})

test('planNativeClientUpdate handles default fetch, pending soak window, and promotion', async () => {
  const now = Date.UTC(2026, 6, 10, 12, 0, 0)
  const soakMinutes = 60 * 24 * 7

  mockState.fetchImpl = async () => undefined
  assert.equal(
    await planNativeClientUpdate('claude', makeTool('claude'), soakMinutes, []),
    undefined,
  )

  const recentCandidate = nativeClientCandidate(
    'claude',
    makeClaudeMetadata('2.0.0', new Date(now - 60_000).toISOString()),
  )
  const tool = makeTool('claude', '1.0.0')
  const pendingUpdate = await planNativeClientUpdate(
    'claude',
    tool,
    soakMinutes,
    [],
    {
      now,
      fetch: async () => recentCandidate,
    },
  )
  assert.deepEqual(pendingUpdate, {
    name: 'claude',
    oldVersion: '1.0.0',
    newVersion: '1.0.0',
    changes: [
      'record 2.0.0 pending the central soak window; no binary activated',
    ],
  })
  assert.equal(tool.pending, recentCandidate)

  assert.equal(
    await planNativeClientUpdate('claude', tool, soakMinutes, [], { now }),
    undefined,
  )

  const maturedNow = now + soakMinutes * 60_000
  const promoted = await planNativeClientUpdate(
    'claude',
    tool,
    soakMinutes,
    [],
    {
      now: maturedNow,
    },
  )
  assert.deepEqual(promoted, {
    name: 'claude',
    oldVersion: '1.0.0',
    newVersion: '2.0.0',
    changes: ['promote verified native metadata after the central soak window'],
  })
  assert.equal(tool.version, '2.0.0')
  assert.equal(tool.pending, undefined)

  assert.equal(
    await planNativeClientUpdate('claude', tool, soakMinutes, [], {
      now: maturedNow,
      fetch: async () => recentCandidate,
    }),
    undefined,
  )

  const uninstalledOpenCode = makeTool('opencode', 'uninstalled')
  const openCodeCandidate = makeOpenCodeCandidate(
    '2.1.0',
    new Date(now - soakMinutes * 60_000 - 1000).toISOString(),
  )
  const openCodePromoted = await planNativeClientUpdate(
    'opencode',
    uninstalledOpenCode,
    soakMinutes,
    [],
    {
      now,
      fetch: async () => openCodeCandidate,
    },
  )
  assert.equal(openCodePromoted?.oldVersion, 'uninstalled')
  assert.equal(openCodePromoted?.newVersion, '2.1.0')
})

test('planNativeClientUpdate rejects invalid dates and retained candidate corruption', async () => {
  const now = Date.UTC(2026, 6, 10)
  const validCandidate = nativeClientCandidate(
    'claude',
    makeClaudeMetadata('2.0.0', '2026-07-01T00:00:00.000Z'),
  )

  await assert.rejects(
    () =>
      planNativeClientUpdate('claude', makeTool('claude'), 10, [], {
        now,
        fetch: async () => ({ ...validCandidate, published: 'not-a-date' }),
      }),
    /Invalid native candidate date/,
  )

  await assert.rejects(
    () =>
      planNativeClientUpdate('claude', makeTool('claude'), 10, [], {
        now,
        fetch: async () => ({
          ...validCandidate,
          published: new Date(now + 1000).toISOString(),
        }),
      }),
    /Invalid native candidate date/,
  )

  const badVersionTool = makeTool('claude', 'uninstalled')
  badVersionTool.pending = { ...validCandidate, version: '2.0' }
  await assert.rejects(
    () => planNativeClientUpdate('claude', badVersionTool, 10, [], { now }),
    /Invalid retained native version/,
  )

  const incompleteTool = makeTool('claude', '1.0.0')
  const partialPlatforms = { ...validCandidate.platforms }
  delete partialPlatforms['darwin-arm64']
  incompleteTool.pending = { ...validCandidate, platforms: partialPlatforms }
  await assert.rejects(
    () => planNativeClientUpdate('claude', incompleteTool, 10, [], { now }),
    /Incomplete retained native candidate/,
  )

  const tamperedTool = makeTool('claude', '1.0.0')
  tamperedTool.pending = {
    ...validCandidate,
    platforms: {
      ...validCandidate.platforms,
      'win32-x64': {
        ...validCandidate.platforms['win32-x64']!,
        integrity: 'sha256-tampered',
      },
    },
  }
  await assert.rejects(
    () => planNativeClientUpdate('claude', tamperedTool, 10, [], { now }),
    /Invalid retained native candidate integrity/,
  )
})
