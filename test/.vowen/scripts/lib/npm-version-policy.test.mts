import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { NPM_REGISTRY_URL } from '../../../../.vowen/scripts/constants/npm-registry.mts'
import { SOAK_DAYS } from '../../../../.vowen/scripts/constants/soak.mts'

const HTTP_JSON_KEY = Symbol.for('vowen.test.npmVersionPolicy.httpJson')

type HttpJsonMock = (
  url: string,
  options?: {
    readonly headers?: Record<string, string>
    readonly timeout?: number
  },
) => Promise<unknown>

const httpStubSource = `
export async function httpJson(url, options) {
  const impl = globalThis[Symbol.for('vowen.test.npmVersionPolicy.httpJson')]
  if (typeof impl !== 'function') {
    throw new Error('httpJson mock not installed')
  }
  return impl(url, options)
}
`
const httpStubUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(httpStubSource)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/lib/npm-version-policy.mts',
      ) &&
      specifier === '../http-request.mts'
    ) {
      return { shortCircuit: true, url: httpStubUrl }
    }
    return nextResolve(specifier, context)
  },
})

const {
  chooseNpmUpgradeCandidate,
  decideAdoptableNpmUpgrade,
  fetchNpmPackageVersionMetadata,
  isPastSoak,
  isPrereleaseVersion,
  parseNpmPackument,
  refuseNpmUpgradeReason,
  summarizeDeprecation,
  toNpmVersionRecord,
} = await import('../../../../.vowen/scripts/lib/npm-version-policy.mts')

hook.deregister()

function setHttpJsonMock(t: test.TestContext, impl: HttpJsonMock): void {
  const store = globalThis as Record<symbol, HttpJsonMock | undefined>
  store[HTTP_JSON_KEY] = impl
  t.after(() => {
    delete store[HTTP_JSON_KEY]
  })
}

test('isPrereleaseVersion detects hyphenated semver prereleases', () => {
  assert.equal(isPrereleaseVersion('1.0.0-beta.1'), true)
  assert.equal(isPrereleaseVersion('2.0.0-rc.0'), true)
  assert.equal(isPrereleaseVersion('1.2.3'), false)
})

test('isPastSoak anchors publish at end of UTC day and fails closed on invalid dates', () => {
  assert.equal(isPastSoak('not-a-date', '2026-01-20'), false)
  assert.equal(isPastSoak('2026-01-01', 'invalid'), false)
  assert.equal(isPastSoak('2026-01-01', '2026-01-08'), false)
  assert.equal(isPastSoak('2026-01-01', '2026-01-09'), true)
  assert.equal(isPastSoak('2026-01-01', '2026-01-02', 0), true)
  assert.equal(SOAK_DAYS, 7)
})

test('summarizeDeprecation returns trimmed first line', () => {
  assert.equal(
    summarizeDeprecation('  Use v2 instead  \r\nMore details here'),
    'Use v2 instead',
  )
  assert.equal(summarizeDeprecation('Line one\nLine two'), 'Line one')
})

test('refuseNpmUpgradeReason enforces deprecation, prerelease, latest ceiling, and soak order', () => {
  assert.equal(
    refuseNpmUpgradeReason({
      currentIsPrerelease: false,
      currentMajor: 1,
      currentVersion: '1.0.0',
      latestCeiling: '2.0.0',
      record: {
        deprecated: 'accidental release\nuse 1.x',
        publishedAt: '2026-01-01',
        version: '2.0.0',
      },
      soakDays: 7,
      soakExempt: false,
      today: '2026-02-01',
    }),
    'deprecated: accidental release',
  )

  assert.match(
    refuseNpmUpgradeReason({
      currentIsPrerelease: false,
      currentMajor: 1,
      currentVersion: '1.0.0',
      latestCeiling: '2.0.0',
      record: { publishedAt: '2026-01-01', version: '1.1.0-alpha.1' },
      soakDays: 7,
      soakExempt: false,
      today: '2026-02-01',
    })!,
    /^prerelease —/,
  )

  assert.match(
    refuseNpmUpgradeReason({
      currentIsPrerelease: true,
      currentMajor: 1,
      currentVersion: '1.0.0-alpha.1',
      latestCeiling: '2.0.0',
      record: { publishedAt: '2026-01-01', version: '2.0.0-alpha.1' },
      soakDays: 7,
      soakExempt: false,
      today: '2026-02-01',
    })!,
    /^prerelease —/,
  )

  assert.equal(
    refuseNpmUpgradeReason({
      currentIsPrerelease: true,
      currentMajor: 2,
      currentVersion: '2.0.0-beta.1',
      latestCeiling: undefined,
      record: { publishedAt: '2026-01-01', version: '2.0.0-beta.2' },
      soakDays: 7,
      soakExempt: false,
      today: '2026-02-01',
    }),
    undefined,
  )

  assert.match(
    refuseNpmUpgradeReason({
      currentIsPrerelease: false,
      currentMajor: 14,
      currentVersion: '14.0.0',
      latestCeiling: '14.0.17',
      record: { publishedAt: '2026-01-01', version: '15.0.0' },
      soakDays: 7,
      soakExempt: false,
      today: '2026-02-01',
    })!,
    /sorts above the registry `latest` dist-tag 14\.0\.17/,
  )

  assert.equal(
    refuseNpmUpgradeReason({
      currentIsPrerelease: false,
      currentMajor: 1,
      currentVersion: '1.0.0',
      latestCeiling: '1.2.0',
      record: { version: '1.2.0' },
      soakDays: 7,
      soakExempt: true,
      today: '2026-02-01',
    }),
    undefined,
  )

  assert.match(
    refuseNpmUpgradeReason({
      currentIsPrerelease: false,
      currentMajor: 1,
      currentVersion: '1.0.0',
      latestCeiling: '1.2.0',
      record: { version: '1.2.0' },
      soakDays: 7,
      soakExempt: false,
      today: '2026-02-01',
    })!,
    /no publish date/,
  )

  assert.match(
    refuseNpmUpgradeReason({
      currentIsPrerelease: false,
      currentMajor: 1,
      currentVersion: '1.0.0',
      latestCeiling: '1.2.0',
      record: { publishedAt: '2026-01-30', version: '1.2.0' },
      soakDays: 7,
      soakExempt: false,
      today: '2026-02-01',
    })!,
    /still inside the 7-day soak/,
  )
})

test('decideAdoptableNpmUpgrade covers latest, fallback highest, and no-candidate verdicts', () => {
  assert.deepEqual(
    decideAdoptableNpmUpgrade({
      currentVersion: '1.0.0',
      distTagLatest: '1.2.0',
      eligible: ['1.1.0', '1.2.0'],
      skipped: [],
    }),
    {
      candidate: '1.2.0',
      distTagLatest: '1.2.0',
      isDistTagLatest: true,
      reason: 'the registry `latest` dist-tag 1.2.0 is adoptable',
      skipped: [],
      verified: true,
    },
  )

  const fallbackWithLatest = decideAdoptableNpmUpgrade({
    currentVersion: '1.0.0',
    distTagLatest: '1.3.0',
    eligible: ['1.2.0', '1.1.0'],
    skipped: [{ reason: 'soaking', version: '1.3.0' }],
  })
  assert.equal(fallbackWithLatest.candidate, '1.2.0')
  assert.equal(fallbackWithLatest.isDistTagLatest, false)
  assert.match(
    fallbackWithLatest.reason,
    /`latest` \(1\.3\.0\) is not adoptable/,
  )

  const fallbackNoLatest = decideAdoptableNpmUpgrade({
    currentVersion: '1.0.0',
    distTagLatest: undefined,
    eligible: ['1.1.0', '1.2.0'],
    skipped: [],
  })
  assert.equal(fallbackNoLatest.candidate, '1.2.0')
  assert.equal(fallbackNoLatest.reason, '1.2.0 is the newest adoptable release')

  const noneSkipped = decideAdoptableNpmUpgrade({
    currentVersion: '1.0.0',
    distTagLatest: '1.1.0',
    eligible: [],
    skipped: [{ reason: 'soaking', version: '1.1.0' }],
  })
  assert.equal(noneSkipped.candidate, undefined)
  assert.match(noneSkipped.reason, /1 newer version\(s\) were skipped/)

  const alreadyNewest = decideAdoptableNpmUpgrade({
    currentVersion: '1.0.0',
    distTagLatest: '1.0.0',
    eligible: [],
    skipped: [],
  })
  assert.equal(alreadyNewest.candidate, undefined)
  assert.equal(
    alreadyNewest.reason,
    '1.0.0 is already the newest published version',
  )
})

test('chooseNpmUpgradeCandidate handles absent metadata, latest ceiling, prerelease lines, and unparseable versions', () => {
  const unverified = chooseNpmUpgradeCandidate({
    currentVersion: '1.0.0',
    today: '2026-02-01',
  })
  assert.equal(unverified.verified, false)
  assert.equal(unverified.candidate, undefined)

  const nockLike = chooseNpmUpgradeCandidate({
    currentVersion: '14.0.0',
    metadata: {
      distTagLatest: '14.0.17',
      name: 'nock',
      versions: [
        { publishedAt: '2025-01-01', version: '13.0.0' },
        { publishedAt: '2025-02-01', version: 'not-semver' },
        { publishedAt: '2026-01-01', version: '14.0.17' },
        { publishedAt: '2026-01-02', version: '15.0.0-beta.1' },
        { publishedAt: '2026-01-03', version: '15.0.0' },
      ],
    },
    today: '2026-02-01',
  })
  assert.equal(nockLike.verified, true)
  assert.equal(nockLike.candidate, '14.0.17')
  assert.equal(nockLike.isDistTagLatest, true)
  assert.equal(nockLike.skipped.length, 2)

  const prereleaseLine = chooseNpmUpgradeCandidate({
    currentVersion: '15.0.0-beta.1',
    metadata: {
      distTagLatest: '14.0.17',
      name: 'nock',
      versions: [
        { publishedAt: '2026-01-01', version: '14.0.17' },
        { publishedAt: '2026-01-02', version: '15.0.0-beta.2' },
        { publishedAt: '2026-01-30', version: '15.0.0-beta.3' },
      ],
    },
    today: '2026-02-01',
  })
  assert.equal(prereleaseLine.candidate, '15.0.0-beta.2')
  assert.equal(prereleaseLine.skipped.length, 1)
})

test('toNpmVersionRecord and parseNpmPackument normalize packuments cleanly', () => {
  assert.deepEqual(
    toNpmVersionRecord({ deprecated: '', stamp: 123, version: '1.0.0' }),
    { version: '1.0.0' },
  )
  assert.deepEqual(
    toNpmVersionRecord({
      deprecated: 'old',
      stamp: '2026-01-05T12:34:56.000Z',
      version: '1.0.0',
    }),
    { deprecated: 'old', publishedAt: '2026-01-05', version: '1.0.0' },
  )

  assert.equal(parseNpmPackument('pkg', undefined), undefined)
  assert.equal(parseNpmPackument('pkg', {}), undefined)

  assert.deepEqual(
    parseNpmPackument('fallback-name', {
      'dist-tags': { latest: '' },
      versions: { '1.0.0': undefined },
    }),
    {
      name: 'fallback-name',
      versions: [{ version: '1.0.0' }],
    },
  )

  assert.deepEqual(
    parseNpmPackument('pkg', {
      'dist-tags': { latest: '1.1.0' },
      name: '@vowen/pkg',
      time: {
        created: '2026-01-01T00:00:00.000Z',
        '1.0.0': '2026-01-01T00:00:00.000Z',
        '1.1.0': '2026-01-10T00:00:00.000Z',
      },
      versions: {
        '1.0.0': { deprecated: 'upgrade' },
        '1.1.0': {},
      },
    }),
    {
      distTagLatest: '1.1.0',
      name: '@vowen/pkg',
      versions: [
        {
          deprecated: 'upgrade',
          publishedAt: '2026-01-01',
          version: '1.0.0',
        },
        { publishedAt: '2026-01-10', version: '1.1.0' },
      ],
    },
  )
})

test('fetchNpmPackageVersionMetadata succeeds, retries once on transient error, and fails open', async t => {
  const calls: Array<{ url: string; timeout?: number }> = []
  setHttpJsonMock(t, async (url, options) => {
    calls.push({ timeout: options?.timeout, url })
    assert.equal(options?.headers?.accept, 'application/json')
    return {
      'dist-tags': { latest: '1.0.0' },
      name: '@vowen/cli',
      time: { '1.0.0': '2026-01-01T00:00:00.000Z' },
      versions: { '1.0.0': {} },
    }
  })

  const first = await fetchNpmPackageVersionMetadata('@vowen/cli')
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.url, `${NPM_REGISTRY_URL}/@vowen%2Fcli`)
  assert.equal(calls[0]?.timeout, 15_000)
  assert.equal(first?.distTagLatest, '1.0.0')

  let attempts = 0
  setHttpJsonMock(t, async () => {
    attempts += 1
    if (attempts === 1) {
      throw new Error('transient network blip')
    }
    return {
      'dist-tags': { latest: '2.0.0' },
      name: 'plain-pkg',
      versions: { '2.0.0': {} },
    }
  })

  const retried = await fetchNpmPackageVersionMetadata('plain-pkg')
  assert.equal(attempts, 2)
  assert.equal(retried?.distTagLatest, '2.0.0')

  let failAttempts = 0
  setHttpJsonMock(t, async () => {
    failAttempts += 1
    throw new Error('offline')
  })

  const failedOpen = await fetchNpmPackageVersionMetadata('plain-pkg')
  assert.equal(failAttempts, 2)
  assert.equal(failedOpen, undefined)
})
