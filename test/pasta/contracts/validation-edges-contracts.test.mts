import { expect, it } from 'vitest'
import { ansiRegex } from '../../../packages/pasta/src/term/ansi/strip.mts'
import {
  assertAttestationExpectation,
  parseAttestationStatement,
} from '../../../packages/pasta/src/attestations/_internal/statement.mts'
import { compareSemverVersions } from '../../../packages/pasta/src/packages/advisory.mts'
import { findRedundantPackages } from '../../../packages/pasta/src/packages/lockfile-redundancy.mts'
import { setMaxEventTargetListeners } from '../../../packages/pasta/src/events/warning/handler.mts'
import { TokenBucketLimiter } from '../../../packages/pasta/src/native-messaging/rate-limit.mts'
import { formatGitHubRateLimitStatus } from '../../../packages/pasta/src/github/rate-limit.mts'
import { parsePnpmPackageIdV5 } from '../../../packages/pasta/src/eco/npm/pnpm/lockfile/package/id-v5.mts'
import {
  parseGitDep,
  refFromFragment,
} from '../../../packages/pasta/src/eco/npm/parse-git-dep.mts'

it('limits ANSI matching to the first escape when explicitly requested', () => {
  const text = '\u001b[31mred\u001b[0m'
  const first = ansiRegex({ onlyFirst: true })
  expect(first.global).toBe(false)
  const match = text.match(first)
  expect(Array.from(match ?? [])).toEqual(['\u001b[31m'])
  expect(match?.index).toBe(0)
  expect(match?.input).toBe(text)
  expect(match?.groups).toBeUndefined()
  expect(text.match(ansiRegex({ onlyFirst: false }))).toEqual([
    '\u001b[31m',
    '\u001b[0m',
  ])
})

it('defaults missing package versions and leaves absent or empty git references undefined', () => {
  expect(parsePnpmPackageIdV5('/@scope/name')).toEqual({
    name: '@scope/name',
    version: '0.0.0',
  })
  expect(parsePnpmPackageIdV5('alpha')).toEqual({
    name: 'alpha',
    version: '0.0.0',
  })
  expect(
    parseGitDep({ type: 'git', repo: 'https://example.test/source.git' }),
  ).toEqual({ url: 'https://example.test/source.git', commit: undefined })
  expect(refFromFragment('commit=')).toBeUndefined()
})

it('rejects missing subject expectations and matching subjects without the required SHA256', () => {
  const predicateType = 'https://example.test/vowen-predicate'
  const expected = { name: 'fixture', digest: { sha256: '0'.repeat(64) } }
  expect(() => assertAttestationExpectation(undefined, predicateType)).toThrow(
    TypeError,
  )
  const statement = {
    _type: 'https://in-toto.io/Statement/v1',
    predicateType,
    predicate: {},
    subject: [{ name: 'other', digest: { sha256: '1'.repeat(64) } }, expected],
  }
  expect(
    parseAttestationStatement(
      JSON.stringify(statement),
      expected,
      predicateType,
    ),
  ).toEqual(statement)
  expect(() =>
    parseAttestationStatement(
      JSON.stringify({
        ...statement,
        subject: [
          { name: 'fixture', digest: { sha512: 'known-other-digest' } },
        ],
      }),
      expected,
      predicateType,
    ),
  ).toThrow('Attestation subject digest does not match')
})

it('compares shortened version components using zero for missing parts', () => {
  expect(compareSemverVersions('1', '1.0.1')).toBe(-1)
  expect(compareSemverVersions('1.2.3', '1')).toBe(1)
  expect(compareSemverVersions('1.0', '1')).toBe(0)
})

it('ignores empty package basenames and unversioned lock entries while retaining real duplicates', () => {
  expect(
    findRedundantPackages(
      JSON.stringify({
        packages: {
          'node_modules/': { version: '1.0.0' },
          'node_modules/unversioned': {},
          alpha: { version: '1.0.0' },
          'nested/node_modules/alpha': { version: '2.0.0' },
        },
      }),
    ),
  ).toEqual([
    {
      name: 'alpha',
      reason: 'Installed at 2 versions (1.0.0, 2.0.0); collapse to one.',
    },
  ])
})

it('leaves a portable event target without Node private symbols intact', () => {
  const target = {
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
  }
  const keys = Reflect.ownKeys(target)
  expect(setMaxEventTargetListeners(target, 50)).toBeUndefined()
  expect(Reflect.ownKeys(target)).toEqual(keys)
})

it('promotes a middle LRU origin before evicting an untouched oldest origin', () => {
  const limiter = new TokenBucketLimiter({
    capacity: 2,
    refillIntervalMs: 1000,
    maxKeys: 3,
  })
  for (const key of ['first', 'second', 'third']) {
    expect(limiter.consume(key, 0)).toBe(true)
  }
  expect(limiter.consume('second', 0)).toBe(true)
  expect(limiter.consume('fourth', 0)).toBe(true)
  expect(limiter.peek('first')).toBeUndefined()
  expect(limiter.peek('second')).toBe(0)
  expect(limiter.size()).toBe(3)
})

it('formats unknown reset information using its default clock without inventing a budget', () => {
  expect(
    formatGitHubRateLimitStatus({ snapshot: { resource: 'fixture' } }),
  ).toBe('GitHub rate limit (fixture): no budget reported')
})
