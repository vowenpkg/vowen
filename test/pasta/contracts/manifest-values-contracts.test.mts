import { expect, it } from 'vitest'
import {
  findPackages,
  jsFindPackages,
} from '../../../packages/pasta/src/eco/manifest/find-packages.mts'
import {
  analyzeLockfile,
  jsAnalyzeLockfile,
} from '../../../packages/pasta/src/eco/manifest/analyze-lockfile.mts'
import {
  getPackage,
  jsGetPackage,
} from '../../../packages/pasta/src/eco/manifest/get-package.mts'
import {
  getPackageVersions,
  jsGetPackageVersions,
} from '../../../packages/pasta/src/eco/manifest/get-package-versions.mts'

function fixture() {
  const packages = [
    { name: 'alpha', version: '1.0.0', depType: 'prod' },
    { name: 'beta', version: '2.0.0', depType: 'dev' },
    { name: 'alpha', version: '3.0.0', depType: 'optional' },
    { name: 'peer-only', version: '1.0.0', depType: 'peer' },
  ]
  const index = Object.assign(Object.create(null), {
    alpha: [0, 2],
    beta: 1,
    outside: 99,
    mixed: [99, 0, 100],
    empty: [],
  })
  return { packages, ecosystem: 'npm', _index: index }
}

it('finds package references from caller-supplied string and regular-expression patterns in source order', () => {
  const lockfile = fixture()
  const expected = [lockfile.packages[0], lockfile.packages[2]]
  expect(findPackages(lockfile, '^alpha$')).toEqual(expected)
  expect(jsFindPackages(lockfile, /^alpha$/)).toEqual(expected)
  expect(jsFindPackages(lockfile, 'not-present')).toEqual([])
  expect(jsFindPackages(lockfile, 'alpha')[0]).toBe(lockfile.packages[0])
  expect(lockfile.packages).toHaveLength(4)
})

it.each([null, undefined, 12, {}, []])(
  'rejects an invalid package-search pattern %#',
  pattern => {
    expect(() => jsFindPackages(fixture(), pattern)).toThrow(
      'pattern must be a string or RegExp',
    )
  },
)

it('bounds both string and regular-expression search patterns and preserves syntax errors', () => {
  const oversized = 'a'.repeat(257)
  expect(() => jsFindPackages(fixture(), oversized)).toThrow(RangeError)
  expect(() => jsFindPackages(fixture(), new RegExp(oversized))).toThrow(
    RangeError,
  )
  expect(() => jsFindPackages(fixture(), '[')).toThrow(SyntaxError)
})

it.each([/alpha/g, /alpha/y])(
  'matches each package independently and preserves caller state for %s',
  pattern => {
    const lockfile = fixture()
    pattern.lastIndex = 2
    const expected = [lockfile.packages[0], lockfile.packages[2]]
    expect(findPackages(lockfile, pattern)).toEqual(expected)
    expect(findPackages(lockfile, pattern)).toEqual(expected)
    expect(pattern.lastIndex).toBe(2)
    Object.freeze(pattern)
    expect(findPackages(lockfile, pattern)).toEqual(expected)
    expect(pattern.lastIndex).toBe(2)
  },
)

it('counts dependency categories and freezes the returned flat-lockfile summary', () => {
  const lockfile = fixture()
  const stats = analyzeLockfile(lockfile)
  expect({ ...stats }).toEqual({
    totalPackages: 4,
    prodDeps: 1,
    devDeps: 1,
    optionalDeps: 1,
    byEcosystem: { npm: 4 },
    maxDepth: 0,
    avgDepth: 0,
  })
  expect(Object.isFrozen(stats)).toBe(true)
  expect(Object.isFrozen(stats.byEcosystem)).toBe(true)
  expect(
    jsAnalyzeLockfile({ packages: [], ecosystem: 'cargo' }).totalPackages,
  ).toBe(0)
})

it('looks up the first package or all versions by the caller-supplied index', () => {
  const lockfile = fixture()
  expect(getPackage(lockfile, 'alpha')).toBe(lockfile.packages[0])
  expect(getPackageVersions(lockfile, 'alpha')).toEqual([
    lockfile.packages[0],
    lockfile.packages[2],
  ])
  expect(jsGetPackage(lockfile, 'beta')).toBe(lockfile.packages[1])
  expect(jsGetPackage(lockfile, 'missing')).toBeUndefined()
  expect(jsGetPackage(lockfile, 'empty')).toBeUndefined()
  expect(jsGetPackageVersions(lockfile, 'missing')).toEqual([])
  expect(jsGetPackageVersions(lockfile, 'outside')).toEqual([])
  expect(jsGetPackageVersions(lockfile, 'beta')).toEqual([lockfile.packages[1]])
  expect(jsGetPackageVersions(lockfile, 'mixed')).toEqual([
    lockfile.packages[0],
  ])
  expect(jsGetPackageVersions(lockfile, 'empty')).toEqual([])
})
