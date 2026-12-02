import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  countBySeverity,
  dedupeFindings,
  dropRefuted,
  findingKey,
  gradeOf,
  mergeVariants,
} from '../../../../.vowen/scripts/scanning-quality/findings.mts'
import type {
  QualityFinding,
  RefuteVote,
} from '../../../../.vowen/scripts/scanning-quality/findings.mts'

function makeFinding(overrides: Partial<QualityFinding> = {}): QualityFinding {
  return {
    file: 'src/app.ts',
    issue: 'Null dereference on user',
    line: 42,
    severity: 'high',
    ...overrides,
  }
}

describe('findingKey', () => {
  it('builds a normalized key from file, line, and alphanumeric issue text', () => {
    assert.equal(
      findingKey(
        makeFinding({
          file: 'src/a.ts',
          issue: 'Null-dereference: User!',
          line: 12,
        }),
      ),
      'src/a.ts:12:nulldereferenceuser',
    )
  })

  it('uses an empty segment when line is undefined', () => {
    assert.equal(
      findingKey(
        makeFinding({
          file: 'src/a.ts',
          issue: 'Missing check',
          line: undefined,
        }),
      ),
      'src/a.ts::missingcheck',
    )
  })
})

describe('dedupeFindings', () => {
  it('keeps the first occurrence when normalized keys match', () => {
    const first = makeFinding({
      extra: 'kept',
      issue: 'Race condition in cache!',
      severity: 'high',
    })
    const duplicate = makeFinding({
      extra: 'dropped',
      issue: 'race  condition in cache.',
      severity: 'medium',
    })
    const differentLine = makeFinding({
      issue: 'Race condition in cache',
      line: 99,
    })
    const differentFile = makeFinding({
      file: 'src/other.ts',
      issue: 'Race condition in cache',
    })

    assert.deepEqual(
      dedupeFindings([first, duplicate, differentLine, differentFile]),
      [first, differentLine, differentFile],
    )
  })

  it('returns an empty array for empty input', () => {
    assert.deepEqual(dedupeFindings([]), [])
  })
})

describe('mergeVariants', () => {
  it('merges base and variant findings while collapsing duplicates into base', () => {
    const base = [
      makeFinding({ file: 'src/a.ts', issue: 'Unchecked error', line: 10 }),
    ]
    const variantDuplicate = makeFinding({
      file: 'src/a.ts',
      issue: 'unchecked-error!',
      line: 10,
      severity: 'low',
    })
    const variantNew = makeFinding({
      file: 'src/b.ts',
      issue: 'Unchecked error',
      line: 20,
    })

    assert.deepEqual(mergeVariants(base, [variantDuplicate, variantNew]), [
      base[0],
      variantNew,
    ])
  })
})

describe('dropRefuted', () => {
  it('keeps findings with no votes, empty votes, minority refutes, or ties, and drops majority refutes', () => {
    const f0 = makeFinding({ line: 1 }) // no entry in map -> kept
    const f1 = makeFinding({ line: 2 }) // empty array -> kept
    const f2 = makeFinding({ line: 3 }) // 1 refute, 1 real (tie) -> kept
    const f3 = makeFinding({ line: 4 }) // 1 refute, 2 real (minority) -> kept
    const f4 = makeFinding({ line: 5 }) // 2 refute, 1 real (majority) -> dropped
    const f5 = makeFinding({ line: 6 }) // 1 refute, 0 real (majority) -> dropped

    const votes = new Map<number, readonly RefuteVote[]>([
      [1, []],
      [2, [{ isReal: false }, { isReal: true }]],
      [3, [{ isReal: true }, { isReal: false }, { isReal: true }]],
      [4, [{ isReal: false }, { isReal: true }, { isReal: false }]],
      [5, [{ isReal: false }]],
    ])

    assert.deepEqual(dropRefuted([f0, f1, f2, f3, f4, f5], votes), [
      f0,
      f1,
      f2,
      f3,
    ])
  })
})

describe('countBySeverity and gradeOf', () => {
  it('counts zero for all severities and grades A on empty findings', () => {
    assert.deepEqual(countBySeverity([]), {
      critical: 0,
      high: 0,
      low: 0,
      medium: 0,
    })
    assert.equal(gradeOf([]), 'A')
  })

  it('counts each severity and delegates grading to computeGrade', () => {
    const findings: QualityFinding[] = [
      makeFinding({ line: 1, severity: 'critical' }),
      makeFinding({ line: 2, severity: 'high' }),
      makeFinding({ line: 3, severity: 'high' }),
      makeFinding({ line: 4, severity: 'medium' }),
      makeFinding({ line: 5, severity: 'low' }),
      makeFinding({ line: 6, severity: 'low' }),
    ]

    assert.deepEqual(countBySeverity(findings), {
      critical: 1,
      high: 2,
      low: 2,
      medium: 1,
    })
    assert.equal(gradeOf(findings), 'C')
    assert.equal(gradeOf([makeFinding({ severity: 'high' })]), 'B')
    assert.equal(
      gradeOf([
        makeFinding({ line: 1, severity: 'critical' }),
        makeFinding({ line: 2, severity: 'critical' }),
      ]),
      'D',
    )
    assert.equal(
      gradeOf([
        makeFinding({ line: 1, severity: 'critical' }),
        makeFinding({ line: 2, severity: 'critical' }),
        makeFinding({ line: 3, severity: 'critical' }),
        makeFinding({ line: 4, severity: 'critical' }),
      ]),
      'F',
    )
  })
})
