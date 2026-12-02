import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  foldSourceFunctionHits,
  mergeSourceFunctionHits,
} from '../../../../.vowen/scripts/util/coverage-functions.mts'
import type { CoverageFileFinal } from '../../../../.vowen/scripts/util/coverage-merge.mts'

function locOf(
  source: string,
  needle: string,
): {
  start: { line: number; column: number }
  end: { line: number; column: number }
} {
  const startOffset = source.indexOf(needle)
  assert.notEqual(startOffset, -1, `Missing needle: ${needle}`)
  const endOffset = startOffset + needle.length
  const point = (offset: number) => {
    const prefix = source.slice(0, offset)
    const lines = prefix.split('\n')
    return {
      line: lines.length,
      column: lines.at(-1)!.length,
    }
  }
  return { start: point(startOffset), end: point(endOffset) }
}

describe('mergeSourceFunctionHits', () => {
  it('folds positive finite incoming hits onto zero-hit matching function bodies', async () => {
    const source = [
      'export const sparse = [1, , 3]',
      'export function declFn(x: number): number {',
      '  return x + 1',
      '}',
      'export const exprFn = function (y: number): number {',
      '  return y * 2',
      '}',
      'export const arrowBlock = (z: number): number => {',
      '  return z - 1',
      '}',
      'export const arrowExpr = (n: number): number => n * 3',
      '',
    ].join('\n')

    const declBody = locOf(source, '{\n  return x + 1\n}')
    const exprBody = locOf(source, '{\n  return y * 2\n}')
    const arrowBlockBody = locOf(source, '{\n  return z - 1\n}')
    const arrowExprBody = locOf(source, 'n * 3')

    const reference: CoverageFileFinal = {
      f: {
        '0': 0,
        '1': 2,
        '2': 0,
        '3': 0,
        '4': 0,
        '5': 0,
        '6': 0,
        '7': 0,
      },
      fnMap: {
        '0': { name: 'declFn', loc: declBody },
        '1': { name: 'exprFn', loc: exprBody },
        '2': {
          name: 'arrowBlock',
          loc: {
            start: arrowBlockBody.start,
            end: { line: arrowBlockBody.end.line, column: null },
          },
        },
        '3': {
          name: 'arrowExpr',
          loc: {
            start: arrowExprBody.start,
            end: { line: arrowExprBody.end.line, column: Infinity },
          },
        },
        // Duplicate body for declBody makes it ambiguous -> skipped.
        '4': { name: 'declFnDup', loc: declBody },
        // Missing loc -> skipped.
        '5': { name: 'missingLoc' },
        // Unmatched location -> skipped.
        '6': {
          name: 'ghost',
          loc: { start: { line: 99, column: 0 }, end: { line: 99, column: 5 } },
        },
        // Zero / non-finite incoming hits -> stays 0.
        '7': { name: 'arrowExpr2', loc: arrowExprBody },
      },
    }

    const incoming: CoverageFileFinal = {
      f: {
        a: 5,
        b: 9,
        c: 3,
        d: Number.POSITIVE_INFINITY,
        e: 0,
      },
      fnMap: {
        a: { name: 'declFn', loc: declBody },
        b: { name: 'exprFn', loc: exprBody },
        c: { name: 'arrowBlock', loc: arrowBlockBody },
        d: { name: 'arrowExpr', loc: arrowExprBody },
      },
    }

    const merged = await mergeSourceFunctionHits(reference, incoming, source)
    assert.deepEqual(merged.f, {
      '0': 0, // ambiguous because '0' and '4' share declBody
      '1': 2, // already non-zero in reference
      '2': 3, // folded from incoming 'c'
      '3': 0, // ambiguous because '3' and '7' share arrowExprBody
      '4': 0,
      '5': 0,
      '6': 0,
      '7': 0,
    })

    // Non-ambiguous arrowExpr with finite positive incoming hit folds cleanly.
    const refClean: CoverageFileFinal = {
      f: { '0': 0, '1': 0 },
      fnMap: {
        '0': { name: 'declFn', loc: declBody },
        '1': {
          name: 'arrowExpr',
          loc: {
            start: arrowExprBody.start,
            end: { line: arrowExprBody.end.line, column: null },
          },
        },
      },
    }
    const incClean: CoverageFileFinal = {
      f: { x: 4, y: 0 },
      fnMap: {
        x: { name: 'declFn', loc: declBody },
        y: { name: 'arrowExpr', loc: arrowExprBody },
      },
    }
    const cleanMerged = await mergeSourceFunctionHits(
      refClean,
      incClean,
      source,
    )
    assert.deepEqual(cleanMerged.f, { '0': 4, '1': 0 })
  })

  it('handles missing fnMap and non-finite incoming hits safely', async () => {
    const source = 'export function f() {\n  return 1\n}\n'
    const body = locOf(source, '{\n  return 1\n}')
    const ref: CoverageFileFinal = {
      f: { '0': 0 },
      fnMap: { '0': { name: 'f', loc: body } },
    }
    const incEmpty: CoverageFileFinal = {}
    assert.deepEqual((await mergeSourceFunctionHits(ref, incEmpty, source)).f, {
      '0': 0,
    })

    const incNan: CoverageFileFinal = {
      f: { x: Number.NaN },
      fnMap: { x: { name: 'f', loc: body } },
    }
    assert.deepEqual((await mergeSourceFunctionHits(ref, incNan, source)).f, {
      '0': 0,
    })

    const refEmpty: CoverageFileFinal = {}
    assert.deepEqual(
      (await mergeSourceFunctionHits(refEmpty, incNan, source)).f,
      {},
    )
  })
})

describe('foldSourceFunctionHits', () => {
  it('folds child function hits into main and isolated tiers and skips missing/covered entries', async t => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cov-fns-'))
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

    const source = 'export function work(): number {\n  return 7\n}\n'
    const filePath = path.join(tmpDir, 'work.mts')
    writeFileSync(filePath, source, 'utf8')
    const body = locOf(source, '{\n  return 7\n}')

    const zeroChildPath = path.join(tmpDir, 'zero.mts')
    const missingFilePath = path.join(tmpDir, 'does-not-exist.mts')
    const coveredOnlyPath = path.join(tmpDir, 'covered.mts')

    const main: Record<string, CoverageFileFinal> = {
      [filePath]: {
        f: { m0: 0 },
        fnMap: { m0: { name: 'work', loc: body } },
      },
      [coveredOnlyPath]: {
        f: { c0: 1 },
        fnMap: { c0: { name: 'work', loc: body } },
      },
      [missingFilePath]: {
        f: { x0: 0 },
        fnMap: { x0: { name: 'work', loc: body } },
      },
    }
    const isolated: Record<string, CoverageFileFinal> = {
      [filePath]: {
        f: { i0: 0 },
        fnMap: { i0: { name: 'work', loc: body } },
      },
    }
    const children: Record<string, CoverageFileFinal> = {
      [zeroChildPath]: {
        f: { z0: 0 },
      },
      [coveredOnlyPath]: {
        f: { c0: 2 },
        fnMap: { c0: { name: 'work', loc: body } },
      },
      [missingFilePath]: {
        f: { x0: 3 },
        fnMap: { x0: { name: 'work', loc: body } },
      },
      [filePath]: {
        f: { k0: 5 },
        fnMap: { k0: { name: 'work', loc: body } },
      },
    }

    await foldSourceFunctionHits(main, isolated, children)

    assert.equal(main[filePath]?.f?.['m0'], 5)
    assert.equal(isolated[filePath]?.f?.['i0'], 5)
    assert.equal(main[coveredOnlyPath]?.f?.['c0'], 1)
    assert.equal(main[missingFilePath]?.f?.['x0'], 0)
  })
})
