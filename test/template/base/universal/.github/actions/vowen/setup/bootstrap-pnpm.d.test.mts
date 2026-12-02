import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  NpmDist,
  SemverComparator,
  SemverComparatorOp,
  SemverTriple,
  compareSemverTriples as CompareSemverTriplesDecl,
  extractNpmDist as ExtractNpmDistDecl,
  npmPackumentUrl as NpmPackumentUrlDecl,
  npmVersionManifestUrl as NpmVersionManifestUrlDecl,
  parseSemverComparator as ParseSemverComparatorDecl,
  parseSemverRange as ParseSemverRangeDecl,
  parseSemverTriple as ParseSemverTripleDecl,
  readPnpmDevEngine as ReadPnpmDevEngineDecl,
  resolveHighestSatisfying as ResolveHighestSatisfyingDecl,
  satisfiesSemverRange as SatisfiesSemverRangeDecl,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/setup/bootstrap-pnpm.d.mts'

import type * as BootstrapPnpmModule from '../../../../../../../../template/base/universal/.github/actions/vowen/setup/bootstrap-pnpm.mts'

const origArgv1 = process.argv[1]
let loadedModule: typeof BootstrapPnpmModule
try {
  process.argv[1] = ''
  loadedModule =
    await import('../../../../../../../../template/base/universal/.github/actions/vowen/setup/bootstrap-pnpm.mts')
} finally {
  process.argv[1] = origArgv1
}

const {
  compareSemverTriples,
  extractNpmDist,
  npmPackumentUrl,
  npmVersionManifestUrl,
  parseSemverComparator,
  parseSemverRange,
  parseSemverTriple,
  readPnpmDevEngine,
  resolveHighestSatisfying,
  satisfiesSemverRange,
} = loadedModule

const declPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/setup/bootstrap-pnpm.d.mts',
    import.meta.url,
  ),
)

describe('bootstrap-pnpm.d.mts', () => {
  it('declares all exported types and functions matching bootstrap-pnpm.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export declare function npmVersionManifestUrl(',
      'export declare function npmPackumentUrl(pkgName: string): string',
      'export interface NpmDist {',
      'export declare function extractNpmDist(manifest: unknown): NpmDist | undefined',
      'export type SemverTriple = readonly [number, number, number]',
      'export declare function parseSemverTriple(',
      'export declare function compareSemverTriples(',
      "export type SemverComparatorOp = '=' | '<' | '<=' | '>' | '>='",
      'export interface SemverComparator {',
      'export declare function parseSemverComparator(',
      'export declare function parseSemverRange(',
      'export declare function satisfiesSemverRange(',
      'export declare function resolveHighestSatisfying(',
      'export declare function readPnpmDevEngine(',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedManifestUrl: typeof NpmVersionManifestUrlDecl =
      npmVersionManifestUrl
    const typedPackumentUrl: typeof NpmPackumentUrlDecl = npmPackumentUrl
    const typedExtractNpmDist: typeof ExtractNpmDistDecl = extractNpmDist
    const typedParseSemverTriple: typeof ParseSemverTripleDecl =
      parseSemverTriple
    const typedCompareSemverTriples: typeof CompareSemverTriplesDecl =
      compareSemverTriples
    const typedParseSemverComparator: typeof ParseSemverComparatorDecl =
      parseSemverComparator
    const typedParseSemverRange: typeof ParseSemverRangeDecl = parseSemverRange
    const typedSatisfiesSemverRange: typeof SatisfiesSemverRangeDecl =
      satisfiesSemverRange
    const typedResolveHighestSatisfying: typeof ResolveHighestSatisfyingDecl =
      resolveHighestSatisfying
    const typedReadPnpmDevEngine: typeof ReadPnpmDevEngineDecl =
      readPnpmDevEngine

    assert.equal(
      typedManifestUrl('pnpm', '10.0.0'),
      'https://registry.npmjs.org/pnpm/10.0.0',
    )
    assert.equal(typedPackumentUrl('pnpm'), 'https://registry.npmjs.org/pnpm')

    const dist: NpmDist | undefined = typedExtractNpmDist({
      dist: {
        integrity: 'sha512-abc',
        tarball: 'https://registry.npmjs.org/pnpm/-/pnpm-10.0.0.tgz',
      },
    })
    assert.deepEqual(dist, {
      integrity: 'sha512-abc',
      tarball: 'https://registry.npmjs.org/pnpm/-/pnpm-10.0.0.tgz',
    })
    assert.equal(typedExtractNpmDist(undefined), undefined)

    const lower: SemverTriple | undefined = typedParseSemverTriple('10.1.2')
    const upper: SemverTriple | undefined = typedParseSemverTriple('10.2.0')
    assert.deepEqual(lower, [10, 1, 2])
    assert.deepEqual(upper, [10, 2, 0])
    assert.equal(typedParseSemverTriple(undefined), undefined)
    assert.ok(lower && upper)
    assert.ok(typedCompareSemverTriples(lower, upper) < 0)

    const op: SemverComparatorOp = '>='
    const comparator: SemverComparator | undefined = typedParseSemverComparator(
      `${op}10.1.0`,
    )
    assert.deepEqual(comparator, { op: '>=', triple: [10, 1, 0] })
    assert.equal(typedParseSemverComparator(undefined), undefined)

    const range = typedParseSemverRange('^10.1.0')
    assert.ok(range)
    assert.equal(typedSatisfiesSemverRange(lower, range), true)
    assert.equal(typedParseSemverRange(undefined), undefined)

    assert.equal(
      typedResolveHighestSatisfying('^10.1.0 || >=11.0.0', [
        '10.0.9',
        '10.2.3',
        '11.1.0',
      ]),
      '11.1.0',
    )
    assert.equal(typedResolveHighestSatisfying(undefined, []), undefined)

    const devEngine = typedReadPnpmDevEngine({
      devEngines: {
        packageManager: { name: 'pnpm', version: '^10.1.0' },
      },
    })
    assert.deepEqual(devEngine && { ...devEngine }, {
      name: 'pnpm',
      version: '^10.1.0',
    })
    assert.equal(typedReadPnpmDevEngine(null), undefined)
  })
})
