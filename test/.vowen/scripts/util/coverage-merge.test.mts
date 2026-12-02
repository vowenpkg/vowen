import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  COVERAGE_FINAL_CHILDREN_PATH,
  COVERAGE_FINAL_ISOLATED_PATH,
  COVERAGE_FINAL_MAIN_PATH,
  COVERAGE_FINAL_PATH,
  COVERAGE_SUMMARY_PATH,
  REPO_ROOT,
} from '../../../../.vowen/scripts/paths.mts'
import {
  MissingTierCoverageError,
  coverageRates,
  coveredCounts,
  foldChildrenTier,
  foldTemplateTwins,
  mergeCoverageFinal,
  mergeFileFinal,
  tallyMergedFile,
} from '../../../../.vowen/scripts/util/coverage-merge.mts'
import type { CoverageFileFinal } from '../../../../.vowen/scripts/util/coverage-merge.mts'

function loc(
  startLine: number,
  startCol: number,
  endLine: number,
  endCol: number,
) {
  return {
    start: { line: startLine, column: startCol },
    end: { line: endLine, column: endCol },
  }
}

function makeSimpleEntry(
  overrides: Partial<CoverageFileFinal> = {},
): CoverageFileFinal {
  return {
    statementMap: {
      '0': loc(1, 0, 1, 10),
      '1': loc(2, 0, 2, 10),
    },
    fnMap: {
      '0': {
        name: 'fnA',
        decl: loc(1, 0, 1, 8),
        loc: loc(1, 9, 2, 1),
      },
    },
    branchMap: {
      '0': {
        type: 'if',
        loc: loc(2, 0, 2, 10),
        locations: [loc(2, 0, 2, 5), loc(2, 6, 2, 10)],
      },
    },
    s: { '0': 1, '1': 0 },
    f: { '0': 1 },
    b: { '0': [1, 0] },
    ...overrides,
  }
}

describe('coverage-merge', () => {
  it('constructs MissingTierCoverageError with missing tier metadata', () => {
    const err = new MissingTierCoverageError(['shared', 'isolated'])
    assert.equal(err.name, 'MissingTierCoverageError')
    assert.deepEqual(err.missingTiers, ['shared', 'isolated'])
    assert.match(err.message, /shared, isolated/)
  })

  it('merges file entries with undefined sides and aligned reordered IDs', () => {
    assert.deepEqual(mergeFileFinal(undefined, undefined), {
      b: {},
      f: {},
      s: {},
      statementMap: {},
    })

    const left = makeSimpleEntry()
    assert.deepEqual(mergeFileFinal(left, undefined), {
      ...left,
      b: { '0': [1, 0] },
      f: { '0': 1 },
      s: { '0': 1, '1': 0 },
    })

    const rightOnly = makeSimpleEntry({
      s: { '0': 0, '1': 3 },
      f: { '0': 2 },
      b: { '0': [0, 4] },
    })
    assert.deepEqual(mergeFileFinal(undefined, rightOnly), {
      ...rightOnly,
      b: { '0': [0, 4] },
      f: { '0': 2 },
      s: { '0': 0, '1': 3 },
    })

    // Reordered statement/fn/branch IDs in `right` get aligned to `left`'s IDs.
    const reorderedRight: CoverageFileFinal = {
      statementMap: {
        '10': loc(2, 0, 2, 10),
        '11': loc(1, 0, 1, 10),
      },
      fnMap: {
        '20': {
          name: 'fnA',
          decl: loc(1, 0, 1, 8),
          loc: loc(1, 9, 2, 1),
        },
      },
      branchMap: {
        '30': {
          type: 'if',
          loc: loc(2, 0, 2, 10),
          locations: [loc(2, 0, 2, 5), loc(2, 6, 2, 10)],
        },
      },
      s: { '10': 2, '11': 0 },
      f: { '20': 4 },
      b: { '30': [0, 3] },
    }
    const merged = mergeFileFinal(left, reorderedRight)
    assert.deepEqual(merged.s, { '0': 1, '1': 2 })
    assert.deepEqual(merged.f, { '0': 4 })
    assert.deepEqual(merged.b, { '0': [1, 3] })
  })

  it('folds byte-identical template/live twins and leaves diverged or missing ones alone', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'coverage-merge-twins-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const relIdenticalWithLive = path.join('src', 'identical-both.mts')
    const relIdenticalNoLive = path.join('src', 'identical-only-tpl.mts')
    const relDiverged = path.join('src', 'diverged.mts')
    const relMissingLive = path.join('src', 'missing-live.mts')

    const tplBase = path.join(dir, 'template', 'base', 'universal')
    for (const rel of [
      relIdenticalWithLive,
      relIdenticalNoLive,
      relDiverged,
      relMissingLive,
    ]) {
      mkdirSync(path.dirname(path.join(tplBase, rel)), { recursive: true })
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    }

    const tplIdenticalBoth = path.join(tplBase, relIdenticalWithLive)
    const liveIdenticalBoth = path.join(dir, relIdenticalWithLive)
    writeFileSync(tplIdenticalBoth, 'export const a = 1\n')
    writeFileSync(liveIdenticalBoth, 'export const a = 1\n')

    const tplIdenticalNoLive = path.join(tplBase, relIdenticalNoLive)
    const liveIdenticalNoLive = path.join(dir, relIdenticalNoLive)
    writeFileSync(tplIdenticalNoLive, 'export const b = 2\n')
    writeFileSync(liveIdenticalNoLive, 'export const b = 2\n')

    const tplDiverged = path.join(tplBase, relDiverged)
    const liveDiverged = path.join(dir, relDiverged)
    writeFileSync(tplDiverged, 'export const c = 1\n')
    writeFileSync(liveDiverged, 'export const c = 2\n')

    const tplMissingLive = path.join(tplBase, relMissingLive)
    writeFileSync(tplMissingLive, 'export const d = 1\n')

    const regularFile = path.join(dir, 'src', 'regular.mts')

    const report: Record<string, CoverageFileFinal> = {
      [regularFile]: makeSimpleEntry(),
      [tplIdenticalBoth]: makeSimpleEntry({
        s: { '0': 0, '1': 5 },
        f: { '0': 2 },
        b: { '0': [0, 2] },
      }),
      [liveIdenticalBoth]: makeSimpleEntry({
        s: { '0': 3, '1': 0 },
        f: { '0': 1 },
        b: { '0': [1, 0] },
      }),
      [tplIdenticalNoLive]: makeSimpleEntry({ s: { '0': 1, '1': 1 } }),
      [tplDiverged]: makeSimpleEntry({ s: { '0': 1, '1': 0 } }),
      [liveDiverged]: makeSimpleEntry({ s: { '0': 0, '1': 1 } }),
      [tplMissingLive]: makeSimpleEntry({ s: { '0': 1, '1': 0 } }),
    }

    const folded = await foldTemplateTwins(report)
    assert.equal(folded, 2)
    assert.equal(tplIdenticalBoth in report, false)
    assert.equal(tplIdenticalNoLive in report, false)
    assert.equal(tplDiverged in report, true)
    assert.equal(tplMissingLive in report, true)
    assert.equal(regularFile in report, true)
    assert.deepEqual(report[liveIdenticalBoth]?.s, { '0': 3, '1': 5 })
    assert.deepEqual(report[liveIdenticalNoLive]?.s, { '0': 1, '1': 1 })
  })

  it('computes coveredCounts and coverageRates across empty and populated entries', () => {
    assert.deepEqual(coveredCounts(undefined), { branches: 0, statements: 0 })
    assert.deepEqual(
      coveredCounts({
        s: { '0': 2, '1': 0, '2': 1 },
        b: { '0': [1, 0, 3], '1': [0, 0] },
      }),
      { branches: 2, statements: 2 },
    )

    assert.deepEqual(coverageRates(undefined), {
      branches: 1,
      functions: 1,
      statements: 1,
    })
    assert.deepEqual(
      coverageRates({
        s: { '0': 1, '1': 0 },
        f: { '0': 1, '1': 0, '2': 0, '3': 0 },
        b: { '0': [1, 1, 0, 0] },
      }),
      {
        branches: 0.5,
        functions: 0.25,
        statements: 0.5,
      },
    )
  })

  it('folds children tier covering gap-fill, zero-hit, dominance, initializer, merge, and exact fallback', () => {
    const gapFile = '/virtual/gap.mts'
    const zeroChildFile = '/virtual/zero-child.mts'
    const zeroInProcessFile = '/virtual/zero-in-process.mts'
    const dominatesAlignedFile = '/virtual/dominates-aligned.mts'
    const notPreservedStmtFile = '/virtual/not-preserved-stmt.mts'
    const notPreservedFnFile = '/virtual/not-preserved-fn.mts'
    const notPreservedBranchFile = '/virtual/not-preserved-branch.mts'
    const initializerDominatesFile = '/virtual/init-dominates.mts'
    const mergedHigherFile = '/virtual/merged-higher.mts'
    const mergedSameFile = '/virtual/merged-same.mts'
    const exactFallbackFile = '/virtual/exact-fallback.mts'
    const hitViaFnOnlyFile = '/virtual/hit-via-fn.mts'
    const hitViaBranchOnlyFile = '/virtual/hit-via-branch.mts'

    const mainFinal: Record<string, CoverageFileFinal> = {
      [zeroChildFile]: makeSimpleEntry(),
      [zeroInProcessFile]: makeSimpleEntry({
        s: { '0': 0, '1': 0 },
        f: { '0': 0 },
        b: { '0': [0, 0] },
      }),
      [dominatesAlignedFile]: makeSimpleEntry({
        s: { '0': 1, '1': 0 },
        f: { '0': 1 },
        b: { '0': [1, 0] },
      }),
      [notPreservedStmtFile]: makeSimpleEntry({
        s: { '0': 1, '1': 0 },
        f: { '0': 0 },
        b: { '0': [0, 0] },
      }),
      [notPreservedFnFile]: makeSimpleEntry({
        s: { '0': 0, '1': 0 },
        f: { '0': 1 },
        b: { '0': [0, 0] },
      }),
      [notPreservedBranchFile]: makeSimpleEntry({
        s: { '0': 0, '1': 0 },
        f: { '0': 0 },
        b: { '0': [1, 0] },
      }),
      // Incompatible statementMap width so alignCoverage throws, falling back to preservesInitializerHits.
      [initializerDominatesFile]: {
        statementMap: { '0': loc(1, 0, 1, 10), '1': loc(2, 0, 2, 10) },
        fnMap: {
          '0': { name: 'fnA', decl: loc(1, 0, 1, 8), loc: loc(1, 9, 2, 1) },
        },
        branchMap: { '0': { type: 'if', loc: loc(2, 0, 2, 10) } },
        s: { '0': 1, '1': 0 },
        f: { '0': 0 },
        b: { '0': [0, 0] },
      },
      [mergedHigherFile]: makeSimpleEntry({
        s: { '0': 1, '1': 0 },
        f: { '0': 1 },
        b: { '0': [1, 0] },
      }),
      [mergedSameFile]: makeSimpleEntry({
        s: { '0': 1, '1': 0 },
        f: { '0': 1 },
        b: { '0': [1, 0] },
      }),
      // Incompatible map lengths so mergeFileFinal throws and mergeExactCoverageLocations is used.
      [exactFallbackFile]: {
        statementMap: { '0': loc(1, 0, 1, 10), '1': loc(2, 0, 2, 10) },
        fnMap: {},
        branchMap: {},
        s: { '0': 1, '1': 0 },
        f: {},
        b: {},
      },
      [hitViaFnOnlyFile]: makeSimpleEntry({
        s: { '0': 0, '1': 0 },
        f: { '0': 0 },
        b: { '0': [0, 0] },
      }),
      [hitViaBranchOnlyFile]: makeSimpleEntry({
        s: { '0': 0, '1': 0 },
        f: { '0': 0 },
        b: { '0': [0, 0] },
      }),
    }

    const isolatedFinal: Record<string, CoverageFileFinal> = {
      [zeroInProcessFile]: makeSimpleEntry({
        s: { '0': 0, '1': 0 },
        f: { '0': 0 },
        b: { '0': [0, 0] },
      }),
    }

    const childrenFinal: Record<string, CoverageFileFinal> = {
      [gapFile]: makeSimpleEntry(),
      [zeroChildFile]: {
        s: { '0': 0, '1': 0 },
        f: { '0': 0 },
        b: { '0': [0, 0] },
      },
      [zeroInProcessFile]: makeSimpleEntry({
        s: { '0': 2, '1': 2 },
        f: { '0': 1 },
        b: { '0': [1, 1] },
      }),
      [dominatesAlignedFile]: makeSimpleEntry({
        s: { '0': 2, '1': 2 },
        f: { '0': 2 },
        b: { '0': [2, 2] },
      }),
      [notPreservedStmtFile]: makeSimpleEntry({
        s: { '0': 0, '1': 1 },
        f: { '0': 1 },
        b: { '0': [1, 1] },
      }),
      [notPreservedFnFile]: makeSimpleEntry({
        s: { '0': 1, '1': 1 },
        f: { '0': 0 },
        b: { '0': [1, 1] },
      }),
      [notPreservedBranchFile]: makeSimpleEntry({
        s: { '0': 1, '1': 1 },
        f: { '0': 1 },
        b: { '0': [0, 1] },
      }),
      [initializerDominatesFile]: {
        statementMap: { '0': loc(1, 0, 1, 10), '1': loc(3, 0, 3, 10) },
        fnMap: {
          '0': { name: 'fnA', decl: loc(1, 0, 1, 8), loc: loc(1, 9, 3, 1) },
        },
        branchMap: { '0': { type: 'if', loc: loc(3, 0, 3, 10) } },
        s: { '0': 1, '1': 2 },
        f: { '0': 1 },
        b: { '0': [1, 1] },
      },
      [mergedHigherFile]: makeSimpleEntry({
        s: { '0': 0, '1': 2 },
        f: { '0': 1 },
        b: { '0': [0, 2] },
      }),
      [mergedSameFile]: makeSimpleEntry({
        s: { '0': 3, '1': 0 },
        f: { '0': 3 },
        b: { '0': [3, 0] },
      }),
      [exactFallbackFile]: {
        statementMap: { '0': loc(1, 0, 1, 10) },
        fnMap: {},
        branchMap: {},
        s: { '0': 5 },
        f: {},
        b: {},
      },
      [hitViaFnOnlyFile]: makeSimpleEntry({
        s: { '0': 0, '1': 0 },
        f: { '0': 1 },
        b: { '0': [0, 0] },
      }),
      [hitViaBranchOnlyFile]: makeSimpleEntry({
        s: { '0': 0, '1': 0 },
        f: { '0': 0 },
        b: { '0': [0, 1] },
      }),
    }

    foldChildrenTier(mainFinal, isolatedFinal, childrenFinal)

    assert.equal(isolatedFinal[gapFile], childrenFinal[gapFile])
    assert.deepEqual(mainFinal[zeroChildFile]?.s, { '0': 1, '1': 0 })
    assert.equal(mainFinal[zeroInProcessFile], childrenFinal[zeroInProcessFile])
    assert.equal(
      isolatedFinal[zeroInProcessFile],
      childrenFinal[zeroInProcessFile],
    )
    assert.equal(
      mainFinal[dominatesAlignedFile],
      childrenFinal[dominatesAlignedFile],
    )
    assert.deepEqual(mainFinal[notPreservedStmtFile]?.s, { '0': 1, '1': 1 })
    assert.deepEqual(mainFinal[notPreservedFnFile]?.f, { '0': 1 })
    assert.deepEqual(mainFinal[notPreservedBranchFile]?.b, { '0': [1, 1] })
    assert.equal(
      mainFinal[initializerDominatesFile],
      childrenFinal[initializerDominatesFile],
    )
    assert.deepEqual(mainFinal[mergedHigherFile]?.s, { '0': 1, '1': 2 })
    // When merged has identical coverage rates, previous entry reference is kept.
    assert.deepEqual(mainFinal[mergedSameFile]?.s, { '0': 1, '1': 0 })
    assert.deepEqual(mainFinal[exactFallbackFile]?.s, { '0': 5, '1': 0 })
    assert.equal(mainFinal[hitViaFnOnlyFile], childrenFinal[hitViaFnOnlyFile])
    assert.equal(
      mainFinal[hitViaBranchOnlyFile],
      childrenFinal[hitViaBranchOnlyFile],
    )
  })

  it('tallies merged file counters and deduplicates distinct lines', () => {
    const main: CoverageFileFinal = {
      statementMap: {
        '0': loc(1, 0, 1, 5),
        '1': loc(1, 6, 1, 10),
        '2': loc(2, 0, 2, 10),
      },
      fnMap: {
        '0': { name: 'f0', decl: loc(1, 0, 1, 5), loc: loc(1, 5, 1, 10) },
        '1': { name: 'f1', decl: loc(2, 0, 2, 5), loc: loc(2, 5, 2, 10) },
      },
      branchMap: {
        '0': {
          type: 'if',
          loc: loc(1, 0, 1, 10),
          locations: [loc(1, 0, 1, 5), loc(1, 6, 1, 10)],
        },
        '1': {
          type: 'if',
          loc: loc(2, 0, 2, 10),
          locations: [loc(2, 0, 2, 5), loc(2, 6, 2, 10)],
        },
      },
      s: { '0': 1, '1': 0, '2': 0 },
      f: { '0': 1, '1': 0 },
      b: { '0': [1, 0], '1': [0, 0] },
    }
    const iso: CoverageFileFinal = {
      statementMap: {
        '0': loc(1, 0, 1, 5),
        '1': loc(1, 6, 1, 10),
        '2': loc(2, 0, 2, 10),
      },
      fnMap: {
        '0': { name: 'f0', decl: loc(1, 0, 1, 5), loc: loc(1, 5, 1, 10) },
        '1': { name: 'f1', decl: loc(2, 0, 2, 5), loc: loc(2, 5, 2, 10) },
      },
      branchMap: {
        '0': {
          type: 'if',
          loc: loc(1, 0, 1, 10),
          locations: [loc(1, 0, 1, 5), loc(1, 6, 1, 10)],
        },
        '1': {
          type: 'if',
          loc: loc(2, 0, 2, 10),
          locations: [loc(2, 0, 2, 5), loc(2, 6, 2, 10)],
        },
      },
      s: { '0': 0, '1': 2, '2': 0 },
      f: { '0': 0, '1': 0 },
      b: { '0': [0, 3], '1': [0, 0] },
    }

    const tally = tallyMergedFile(main, iso)
    assert.equal(tally.totalStatements, 3)
    assert.equal(tally.coveredStatements, 2)
    assert.equal(tally.totalLines, 2)
    assert.equal(tally.coveredLines, 1)
    assert.equal(tally.totalFunctions, 2)
    assert.equal(tally.coveredFunctions, 1)
    assert.equal(tally.totalBranches, 4)
    assert.equal(tally.coveredBranches, 2)
    assert.deepEqual(tally.entry.s, { '0': 1, '1': 2, '2': 0 })

    const emptyTally = tallyMergedFile(undefined, undefined)
    assert.equal(emptyTally.totalStatements, 0)
    assert.equal(emptyTally.totalLines, 0)
  })

  it('mergeCoverageFinal handles missing, unreadable, strict-tier, default reportDir, and full merge', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'coverage-merge-run-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const warnings: string[] = []
    const logger = { warn: (msg: string) => warnings.push(msg) }

    // 1. Default reportDir derived from rootPath when both main & isolated are absent.
    const missingResult = await mergeCoverageFinal({ rootPath: dir, logger })
    assert.equal(missingResult, undefined)
    assert.deepEqual(warnings, [])

    // 2. Empty objects in both reports also return undefined without writing outputs.
    const emptyReportDir = path.join(dir, 'empty-reports')
    mkdirSync(emptyReportDir, { recursive: true })
    writeFileSync(
      path.join(emptyReportDir, path.basename(COVERAGE_FINAL_MAIN_PATH)),
      '{}',
    )
    writeFileSync(
      path.join(emptyReportDir, path.basename(COVERAGE_FINAL_ISOLATED_PATH)),
      '{}',
    )
    assert.equal(
      await mergeCoverageFinal({
        rootPath: dir,
        reportDir: emptyReportDir,
        logger,
        expectedTiers: ['shared', 'isolated'],
      }),
      undefined,
    )

    // 3. Corrupted JSON triggers logger.warn (non-ENOENT) and strict-tier throws MissingTierCoverageError.
    const badReportDir = path.join(dir, 'bad-reports')
    mkdirSync(badReportDir, { recursive: true })
    writeFileSync(
      path.join(badReportDir, path.basename(COVERAGE_FINAL_MAIN_PATH)),
      '{invalid json',
    )
    await assert.rejects(
      () =>
        mergeCoverageFinal({
          rootPath: dir,
          reportDir: badReportDir,
          logger,
          expectedTiers: ['shared', 'isolated'],
        }),
      err =>
        err instanceof MissingTierCoverageError &&
        err.missingTiers.length === 2 &&
        err.missingTiers[0] === 'shared' &&
        err.missingTiers[1] === 'isolated',
    )
    assert.equal(warnings.length, 1)
    assert.match(warnings[0]!, /Failed to read/)

    // 4. Full merge using default reportDir anchored on rootPath with main, isolated, children, and twins.
    const defaultReportDir = path.join(
      dir,
      path.relative(REPO_ROOT, path.dirname(COVERAGE_FINAL_PATH)),
    )
    mkdirSync(defaultReportDir, { recursive: true })

    const tplDir = path.join(dir, 'template', 'base', 'universal', 'src')
    const liveDir = path.join(dir, 'src')
    mkdirSync(tplDir, { recursive: true })
    mkdirSync(liveDir, { recursive: true })
    const twinTpl = path.join(tplDir, 'mod.mts')
    const twinLive = path.join(liveDir, 'mod.mts')
    writeFileSync(twinTpl, 'export function greet(): string { return "hi" }\n')
    writeFileSync(twinLive, 'export function greet(): string { return "hi" }\n')

    const zeroFile = path.join(liveDir, 'empty.mts')
    writeFileSync(zeroFile, 'export const x = 1\n')

    const mainJson = {
      [twinTpl]: {
        statementMap: { '0': loc(1, 0, 1, 47) },
        fnMap: {
          '0': {
            name: 'greet',
            decl: loc(1, 0, 1, 22),
            loc: loc(1, 32, 1, 47),
          },
        },
        branchMap: {},
        s: { '0': 1 },
        f: { '0': 0 },
        b: {},
      },
      [zeroFile]: {
        statementMap: {},
        fnMap: {},
        branchMap: {},
        s: {},
        f: {},
        b: {},
      },
    }
    const isolatedJson = {
      [twinLive]: {
        statementMap: { '0': loc(1, 0, 1, 47) },
        fnMap: {
          '0': {
            name: 'greet',
            decl: loc(1, 0, 1, 22),
            loc: loc(1, 32, 1, 47),
          },
        },
        branchMap: {},
        s: { '0': 0 },
        f: { '0': 0 },
        b: {},
      },
    }
    const childrenJson = {
      [twinLive]: {
        statementMap: { '0': loc(1, 0, 1, 47) },
        fnMap: {
          '0': {
            name: 'greet',
            decl: loc(1, 0, 1, 22),
            loc: loc(1, 32, 1, 47),
          },
        },
        branchMap: {},
        s: { '0': 2 },
        f: { '0': 2 },
        b: {},
      },
    }

    writeFileSync(
      path.join(defaultReportDir, path.basename(COVERAGE_FINAL_MAIN_PATH)),
      JSON.stringify(mainJson),
    )
    writeFileSync(
      path.join(defaultReportDir, path.basename(COVERAGE_FINAL_ISOLATED_PATH)),
      JSON.stringify(isolatedJson),
    )
    writeFileSync(
      path.join(defaultReportDir, path.basename(COVERAGE_FINAL_CHILDREN_PATH)),
      JSON.stringify(childrenJson),
    )

    const aggregate = await mergeCoverageFinal({
      rootPath: dir,
      logger,
      expectedTiers: ['shared', 'isolated'],
    })

    assert.ok(aggregate)
    assert.equal(aggregate.totalStatements, 1)
    assert.equal(aggregate.totalLines, 1)
    assert.equal(aggregate.coveredLines, 1)
    assert.equal(aggregate.statements, '100.00')
    assert.equal(aggregate.functions, '100.00')
    assert.equal(aggregate.lines, '100.00')
    assert.equal(aggregate.branches, '0.00')

    const finalOut = JSON.parse(
      readFileSync(
        path.join(defaultReportDir, path.basename(COVERAGE_FINAL_PATH)),
        'utf8',
      ),
    ) as Record<string, CoverageFileFinal>
    assert.equal(twinTpl in finalOut, false)
    assert.equal(finalOut[twinLive]?.s?.['0'], 2)

    const summaryOut = JSON.parse(
      readFileSync(
        path.join(defaultReportDir, path.basename(COVERAGE_SUMMARY_PATH)),
        'utf8',
      ),
    ) as {
      total: Record<
        'branches' | 'functions' | 'lines' | 'statements',
        { pct: number }
      >
    }
    assert.deepEqual(summaryOut, {
      total: {
        branches: { pct: 0 },
        functions: { pct: 100 },
        lines: { pct: 100 },
        statements: { pct: 100 },
      },
    })
  })
})
