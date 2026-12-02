import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

interface HttpMockResponse {
  ok: boolean
  status: number
  text: () => Promise<string>
}

interface ChromeMockState {
  httpHandler: (
    url: string,
    options?: Record<string, unknown>,
  ) => Promise<HttpMockResponse>
  curlSha512Handler: (url: string) => string | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.chromeMocks')
const mockState: ChromeMockState = {
  httpHandler: async url => ({
    ok: false,
    status: 500,
    text: async () => `unexpected request to ${url}`,
  }),
  curlSha512Handler: () => undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SOAK_RULES_URL = pathToFileURL(
  path.resolve('.vowen/scripts/soak/rules.mts'),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:chrome-http-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.chromeMocks')]
          export function httpRequest(url, options) {
            return state.httpHandler(url, options)
          }
        `,
      }
    }
    if (url === 'mock:chrome-update') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.chromeMocks')]
          export function curlSha512(url) {
            return state.curlSha512Handler(url)
          }
          export function hexToSri(hex) {
            return 'sha512-' + Buffer.from(hex, 'hex').toString('base64')
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (specifier === '../soak-rules.mts') {
      return { shortCircuit: true, url: SOAK_RULES_URL }
    }
    if (
      context.parentURL?.endsWith('/.vowen/scripts/external-tools/chrome.mts')
    ) {
      if (specifier === '../http-request.mts') {
        return { shortCircuit: true, url: 'mock:chrome-http-request' }
      }
      if (specifier === './update.mts') {
        return { shortCircuit: true, url: 'mock:chrome-update' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  CHROME_PACKAGES_URL,
  chromeAssetUrl,
  chromeChannel,
  compareChromeVersions,
  fetchChromeText,
  findChromeRelease,
  isChromeTool,
  planChromeUpdate,
} = await import('../../../../.vowen/scripts/external-tools/chrome.mts')

test('chromeChannel and isChromeTool identify supported Chrome tool entries', () => {
  assert.equal(chromeChannel('google-chrome-stable'), 'stable')
  assert.equal(chromeChannel('google-chrome-beta'), 'beta')
  assert.equal(chromeChannel('chromium'), undefined)

  assert.equal(
    isChromeTool('google-chrome-stable', {
      origin: 'node-dist',
      version: '130.0.6723.58-1',
    }),
    true,
  )
  assert.equal(
    isChromeTool('google-chrome-beta', {
      origin: 'node-dist',
      version: '131.0.6778.13-1',
    }),
    true,
  )
  assert.equal(
    isChromeTool('other-tool', {
      origin: 'node-dist',
      version: '130.0.6723.58-1',
    }),
    false,
  )
  assert.equal(isChromeTool('google-chrome-stable', null), false)
  assert.equal(
    isChromeTool('google-chrome-stable', {
      origin: 'npm',
      version: '130.0.6723.58-1',
    }),
    false,
  )
  assert.equal(
    isChromeTool('google-chrome-stable', {
      origin: 'node-dist',
      version: 130,
    }),
    false,
  )
})

test('compareChromeVersions and chromeAssetUrl validate and order Chrome versions', () => {
  assert.equal(compareChromeVersions('130.0.6723.58', '130.0.6723.58-0'), 0)
  assert.equal(compareChromeVersions('130.0.6723.58-1', '130.0.6723.58-2'), -1)
  assert.equal(compareChromeVersions('131.0.0.0-1', '130.9.9999.99-9'), 1)

  assert.throws(
    () => compareChromeVersions('130.0.6723', '130.0.6723.58'),
    /Invalid Chrome version/,
  )
  assert.throws(
    () => compareChromeVersions('130.0.6723.58', 'bad-version'),
    /Invalid Chrome version/,
  )

  assert.equal(
    chromeAssetUrl('stable', '130.0.6723.58-1'),
    'https://dl.google.com/linux/chrome/deb/pool/main/g/google-chrome-stable/google-chrome-stable_130.0.6723.58-1_amd64.deb',
  )
  assert.equal(
    chromeAssetUrl('beta', '131.0.6778.13-1'),
    'https://dl.google.com/linux/chrome/deb/pool/main/g/google-chrome-beta/google-chrome-beta_131.0.6778.13-1_amd64.deb',
  )
  assert.throws(
    () => chromeAssetUrl('stable', 'invalid'),
    /Invalid Chrome version/,
  )
})

test('fetchChromeText returns response text on 2xx and throws on HTTP error', async () => {
  mockState.httpHandler = async (url, options) => {
    assert.equal(url, 'https://example.invalid/chrome')
    assert.deepEqual(options, { timeout: 30_000 })
    return {
      ok: true,
      status: 200,
      text: async () => 'chrome-body',
    }
  }
  assert.equal(
    await fetchChromeText('https://example.invalid/chrome'),
    'chrome-body',
  )

  mockState.httpHandler = async () => ({
    ok: false,
    status: 503,
    text: async () => 'unavailable',
  })
  await assert.rejects(
    fetchChromeText('https://example.invalid/chrome'),
    /Chrome metadata request failed: HTTP 503 at https:\/\/example\.invalid\/chrome/,
  )
})

test('findChromeRelease filters by cutoff/exclusions, paginates, and validates payload', async () => {
  const cutoff = Date.parse('2026-10-10T00:00:00Z')
  const requestedUrls: string[] = []

  const release = await findChromeRelease('stable', cutoff, {
    chromeVersionExclusions: [{ version: '130.0.6723.60-1', reason: 'broken' }],
    fetchText: async url => {
      requestedUrls.push(url)
      if (!url.includes('pageToken=')) {
        return JSON.stringify({
          releases: [
            {
              version: '130.0.6723.61',
              serving: { startTime: '2026-10-12T00:00:00Z' },
            },
            {
              version: '130.0.6723.60',
              serving: { startTime: '2026-10-08T00:00:00Z' },
            },
          ],
          nextPageToken: 'page-2',
        })
      }
      return JSON.stringify({
        releases: [
          {
            version: '130.0.6723.58',
            serving: { startTime: '2026-10-05T00:00:00Z' },
          },
          {
            version: '130.0.6723.59',
            serving: { startTime: '2026-10-06T00:00:00Z' },
          },
          {
            version: '130.0.6723.57',
            serving: { startTime: '2026-10-04T00:00:00Z' },
          },
        ],
      })
    },
  })

  assert.deepEqual(release, {
    version: '130.0.6723.59',
    published: '2026-10-06T00:00:00Z',
  })
  assert.equal(requestedUrls.length, 2)
  assert.match(requestedUrls[1]!, /pageToken=page-2/)

  // Default fetchText path when options omitted and no eligible releases exist
  mockState.httpHandler = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ releases: [] }),
  })
  assert.equal(await findChromeRelease('beta', cutoff), undefined)

  // Validation error cases
  await assert.rejects(
    findChromeRelease('stable', cutoff, {
      fetchText: async () => JSON.stringify(null),
    }),
    /Chrome version history has no releases array/,
  )
  await assert.rejects(
    findChromeRelease('stable', cutoff, {
      fetchText: async () => JSON.stringify({ releases: ['bad'] }),
    }),
    /Chrome version history has an invalid version or publication date/,
  )
  await assert.rejects(
    findChromeRelease('stable', cutoff, {
      fetchText: async () =>
        JSON.stringify({
          releases: [
            { version: '130.0.6723.58', serving: { startTime: 'not-a-date' } },
          ],
        }),
    }),
    /Chrome version history has an invalid version or publication date/,
  )
  await assert.rejects(
    findChromeRelease('stable', cutoff, {
      fetchText: async () =>
        JSON.stringify({ releases: [], nextPageToken: 42 }),
    }),
    /Chrome version history has an invalid page token/,
  )
  await assert.rejects(
    findChromeRelease('stable', cutoff, {
      fetchText: async () =>
        JSON.stringify({ releases: [], nextPageToken: 'always-more' }),
    }),
    /Chrome version history exceeded ten pages/,
  )
})

test('planChromeUpdate updates via Packages sha256 or curlSha512 fallback and manages soakBypass', async t => {
  t.after(() => hooks.deregister())

  const toolBase = () => ({
    origin: 'node-dist' as const,
    version: '130.0.6723.50-1',
    platforms: {
      'linux-x64': {
        asset: 'old.deb',
        integrity: 'sha256-' + '0'.repeat(64),
      },
    },
  })

  // Unsupported package name
  await assert.rejects(
    planChromeUpdate('not-chrome', toolBase(), 10_080, []),
    /Unsupported Chrome package: not-chrome/,
  )

  const now = Date.parse('2026-10-20T12:00:00Z')

  // No release available -> undefined
  assert.equal(
    await planChromeUpdate('google-chrome-stable', toolBase(), 60, [], {
      now,
      fetchText: async () => JSON.stringify({ releases: [] }),
    }),
    undefined,
  )

  // Already up to date -> undefined
  assert.equal(
    await planChromeUpdate(
      'google-chrome-stable',
      { ...toolBase(), version: '130.0.6723.58-1' },
      60,
      [],
      {
        now,
        fetchText: async () =>
          JSON.stringify({
            releases: [
              {
                version: '130.0.6723.58',
                serving: { startTime: '2026-10-01T00:00:00Z' },
              },
            ],
          }),
      },
    ),
    undefined,
  )

  // Update using Packages SHA256 when available and drop stale soakBypass when cleared
  const hex256 = 'a'.repeat(64)
  const clearedTool = {
    ...toolBase(),
    soakBypass: {
      version: '130.0.6723.50-1',
      published: '2026-10-01',
      removable: '2026-10-08',
    },
  }
  const clearedUpdate = await planChromeUpdate(
    'google-chrome-stable',
    clearedTool,
    60,
    [],
    {
      now,
      fetchText: async url => {
        if (url === CHROME_PACKAGES_URL) {
          return [
            'Package: google-chrome-stable',
            'Filename: pool/main/g/google-chrome-stable/google-chrome-stable_130.0.6723.58-1_amd64.deb',
            `SHA256: ${hex256}`,
            '',
          ].join('\n')
        }
        return JSON.stringify({
          releases: [
            {
              version: '130.0.6723.58',
              serving: { startTime: '2026-10-01T00:00:00Z' },
            },
          ],
        })
      },
    },
  )
  assert.deepEqual(clearedUpdate, {
    name: 'google-chrome-stable',
    oldVersion: '130.0.6723.50-1',
    newVersion: '130.0.6723.58-1',
    changes: [
      'version → 130.0.6723.58-1',
      'linux-x64 asset and integrity updated',
    ],
  })
  assert.equal(clearedTool.soakBypass, undefined)
  assert.deepEqual(clearedTool.platforms['linux-x64'].integrity, {
    value: `sha256-${hex256}`,
    src: CHROME_PACKAGES_URL,
    date: '2026-10-20',
  })

  // Update using default deps (mocked httpRequest + curlSha512) with soak-excluded recent release -> sets soakBypass
  const hex512 = 'b'.repeat(128)
  const soakTool = toolBase()
  const recentPublished = new Date(Date.now() - 60_000).toISOString()
  mockState.httpHandler = async url => ({
    ok: true,
    status: 200,
    text: async () =>
      url === CHROME_PACKAGES_URL
        ? 'Package: other\n'
        : JSON.stringify({
            releases: [
              {
                version: '131.0.6778.13',
                serving: { startTime: recentPublished },
              },
            ],
          }),
  })
  mockState.curlSha512Handler = () => hex512

  const betaUpdate = await planChromeUpdate(
    'google-chrome-beta',
    soakTool,
    10_080,
    ['google-chrome-beta'],
  )
  assert.equal(betaUpdate?.newVersion, '131.0.6778.13-1')
  assert.equal(
    soakTool.platforms['linux-x64'].integrity,
    `sha512-${Buffer.from(hex512, 'hex').toString('base64')}`,
  )
  assert.equal(soakTool.soakBypass?.version, '131.0.6778.13-1')

  // Invalid/missing hashAsset measurement throws
  const failTool = toolBase()
  await assert.rejects(
    planChromeUpdate('google-chrome-stable', failTool, 60, [], {
      now,
      fetchText: async url =>
        url === CHROME_PACKAGES_URL
          ? ''
          : JSON.stringify({
              releases: [
                {
                  version: '130.0.6723.58',
                  serving: { startTime: '2026-10-01T00:00:00Z' },
                },
              ],
            }),
      hashAsset: () => 'short',
    }),
    /Chrome integrity measurement failed/,
  )
})
