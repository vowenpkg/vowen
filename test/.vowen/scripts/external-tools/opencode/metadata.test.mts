import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { PACK_APP_TRIPLETS } from '../../../../../.vowen/scripts/util/pack-app-triplets.mts'
import type { PackAppTriplet } from '../../../../../.vowen/scripts/util/pack-app-triplets.mts'

const VALID_INTEGRITY = `sha512-${'A'.repeat(86)}==`
const MOCK_KEY = Symbol.for('vowen.test.opencodeMetadataCurlJson')

type ReadJsonFn = (url: string) => unknown

const mockState: { readJson: ReadJsonFn } = {
  readJson: url => {
    throw new Error(`Unexpected curlJson call: ${url}`)
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:opencode-metadata-update') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.opencodeMetadataCurlJson')]
          export function curlJson(targetUrl) {
            return state.readJson(targetUrl)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../update.mts' &&
      context.parentURL?.endsWith(
        '/.vowen/scripts/external-tools/opencode/metadata.mts',
      )
    ) {
      return { shortCircuit: true, url: 'mock:opencode-metadata-update' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  fetchOpenCodeCandidate,
  openCodePlatformArtifact,
  validateOpenCodeCandidate,
} =
  await import('../../../../../.vowen/scripts/external-tools/opencode/metadata.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function platformTarget(platform: PackAppTriplet): string {
  return platform.replace('win32', 'windows').replace('x64', 'x64-baseline')
}

function makeValidCandidate(version = '2.3.4') {
  const platforms: Record<string, unknown> = {}
  for (const platform of PACK_APP_TRIPLETS) {
    platforms[platform] = {
      ...openCodePlatformArtifact(platform, version),
      integrity: VALID_INTEGRITY,
    }
  }
  return {
    version,
    published: '2026-07-01T12:00:00.000Z',
    platforms,
  }
}

function makeRegistryReader(
  version = '2.3.4',
  overrides: {
    cliPackument?: (base: Record<string, unknown>) => unknown
    platformPackument?: (
      platform: PackAppTriplet,
      name: string,
      base: Record<string, unknown>,
    ) => unknown
  } = {},
): ReadJsonFn {
  const optionalDependencies: Record<string, string> = {}
  for (const platform of PACK_APP_TRIPLETS) {
    optionalDependencies[`@opencode/cli-${platformTarget(platform)}`] = version
  }
  const baseCli: Record<string, unknown> = {
    'dist-tags': { latest: version },
    time: { [version]: '2026-07-01T10:00:00.000Z' },
    versions: {
      [version]: {
        name: '@opencode/cli',
        version,
        optionalDependencies,
      },
    },
  }
  return url => {
    if (url === 'https://registry.npmjs.org/@opencode/cli') {
      return overrides.cliPackument ? overrides.cliPackument(baseCli) : baseCli
    }
    for (const platform of PACK_APP_TRIPLETS) {
      const target = platformTarget(platform)
      const name = `@opencode/cli-${target}`
      if (url === `https://registry.npmjs.org/${name}`) {
        const expected = openCodePlatformArtifact(platform, version)
        const basePlatform: Record<string, unknown> = {
          time: {
            [version]:
              platform === 'win32-x64'
                ? '2026-07-01T12:30:00.000Z'
                : '2026-07-01T09:00:00.000Z',
          },
          versions: {
            [version]: {
              name,
              version,
              dist: {
                tarball: expected.source,
                integrity: VALID_INTEGRITY,
              },
            },
          },
        }
        return overrides.platformPackument
          ? overrides.platformPackument(platform, name, basePlatform)
          : basePlatform
      }
    }
    throw new Error(`Unexpected URL: ${url}`)
  }
}

test('openCodePlatformArtifact builds platform-specific artifact metadata', () => {
  assert.deepEqual(openCodePlatformArtifact('darwin-arm64', '2.1.0'), {
    asset: 'cli-darwin-arm64-2.1.0.tgz',
    binary: 'package/bin/opencode',
    source:
      'https://registry.npmjs.org/@opencode/cli-darwin-arm64/-/cli-darwin-arm64-2.1.0.tgz',
    integrity: '',
  })
  assert.deepEqual(openCodePlatformArtifact('win32-x64', '2.1.0'), {
    asset: 'cli-windows-x64-baseline-2.1.0.tgz',
    binary: 'package/bin/opencode.exe',
    source:
      'https://registry.npmjs.org/@opencode/cli-windows-x64-baseline/-/cli-windows-x64-baseline-2.1.0.tgz',
    integrity: '',
  })
})

test('validateOpenCodeCandidate accepts valid candidates and rejects malformed fields', () => {
  const valid = makeValidCandidate('2.3.4')
  const validated = validateOpenCodeCandidate({
    ...valid,
    published: '2026-07-01T12:00:00Z',
  })
  assert.equal(validated.version, '2.3.4')
  assert.equal(validated.published, '2026-07-01T12:00:00.000Z')
  assert.equal(
    Object.keys(validated.platforms).length,
    PACK_APP_TRIPLETS.length,
  )

  for (const bad of [null, [], 'str']) {
    assert.throws(
      () => validateOpenCodeCandidate(bad),
      /Invalid OpenCode registry metadata/,
    )
  }

  for (const version of [123, '2.3', '1.9.9']) {
    assert.throws(
      () => validateOpenCodeCandidate({ ...valid, version }),
      /Invalid OpenCode native version/,
    )
  }

  for (const published of [123, 'not-a-date']) {
    assert.throws(
      () => validateOpenCodeCandidate({ ...valid, published }),
      /Invalid OpenCode publication date/,
    )
  }

  assert.throws(
    () => validateOpenCodeCandidate({ ...valid, platforms: [] }),
    /Invalid OpenCode registry metadata/,
  )

  const missingPlatform = { ...valid.platforms }
  delete missingPlatform['darwin-arm64']
  assert.throws(
    () => validateOpenCodeCandidate({ ...valid, platforms: missingPlatform }),
    /Incomplete OpenCode platform integrity/,
  )

  assert.throws(
    () =>
      validateOpenCodeCandidate({
        ...valid,
        platforms: {
          ...valid.platforms,
          'darwin-arm64': {
            ...(valid.platforms['darwin-arm64'] as Record<string, unknown>),
            source: 'https://evil.example/a.tgz',
          },
        },
      }),
    /Unexpected OpenCode artifact URL or filename integrity/,
  )

  assert.throws(
    () =>
      validateOpenCodeCandidate({
        ...valid,
        platforms: {
          ...valid.platforms,
          'darwin-arm64': {
            ...(valid.platforms['darwin-arm64'] as Record<string, unknown>),
            integrity: 'sha256-invalid',
          },
        },
      }),
    /Invalid OpenCode artifact integrity/,
  )
})

test('fetchOpenCodeCandidate resolves latest candidate and validates registry metadata', () => {
  const reader = makeRegistryReader('2.5.0')
  const candidate = fetchOpenCodeCandidate({ readJson: reader })
  assert.equal(candidate.version, '2.5.0')
  assert.equal(candidate.published, '2026-07-01T12:30:00.000Z')
  assert.equal(
    candidate.platforms['linux-x64-musl']?.integrity,
    VALID_INTEGRITY,
  )

  mockState.readJson = reader
  const defaultResult = fetchOpenCodeCandidate()
  assert.equal(defaultResult.version, '2.5.0')

  assert.throws(
    () =>
      fetchOpenCodeCandidate({
        readJson: makeRegistryReader('2.5.0', {
          cliPackument: base => ({
            ...base,
            'dist-tags': { latest: '1.0.0' },
          }),
        }),
      }),
    /Invalid OpenCode stable release/,
  )

  assert.throws(
    () =>
      fetchOpenCodeCandidate({
        readJson: makeRegistryReader('2.5.0', {
          cliPackument: base => ({
            ...base,
            versions: {
              '2.5.0': {
                name: '@wrong/cli',
                version: '2.5.0',
                optionalDependencies: {},
              },
            },
          }),
        }),
      }),
    /Unexpected OpenCode package identity/,
  )

  assert.throws(
    () =>
      fetchOpenCodeCandidate({
        readJson: makeRegistryReader('2.5.0', {
          cliPackument: base => {
            const versions = base['versions'] as Record<
              string,
              Record<string, unknown>
            >
            const cli = versions['2.5.0']!
            return {
              ...base,
              versions: {
                '2.5.0': {
                  ...cli,
                  optionalDependencies: {
                    ...(cli['optionalDependencies'] as Record<string, string>),
                    '@opencode/cli-darwin-arm64': '2.4.0',
                  },
                },
              },
            }
          },
        }),
      }),
    /OpenCode native dependency version mismatch/,
  )

  assert.throws(
    () =>
      fetchOpenCodeCandidate({
        readJson: makeRegistryReader('2.5.0', {
          platformPackument: (platform, name, base) => {
            if (platform !== 'darwin-arm64') {
              return base
            }
            return {
              ...base,
              versions: {
                '2.5.0': {
                  name: `${name}-wrong`,
                  version: '2.5.0',
                  dist: {},
                },
              },
            }
          },
        }),
      }),
    /Unexpected OpenCode platform package identity/,
  )

  assert.throws(
    () =>
      fetchOpenCodeCandidate({
        readJson: makeRegistryReader('2.5.0', {
          platformPackument: (platform, name, base) => {
            if (platform !== 'darwin-arm64') {
              return base
            }
            return {
              ...base,
              versions: {
                '2.5.0': {
                  name,
                  version: '2.5.0',
                  dist: {
                    tarball: 'https://evil.example/bad.tgz',
                    integrity: VALID_INTEGRITY,
                  },
                },
              },
            }
          },
        }),
      }),
    /Unexpected OpenCode registry artifact URL or integrity/,
  )
})
