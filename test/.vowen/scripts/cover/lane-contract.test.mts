import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  describeLaneMeasuredNothing,
  describeLaneToolAbsent,
  LANE_CAPABILITIES,
  lineCoverageForRoot,
  lineCoverageFromLcov,
  lineCoverageFromLcovText,
  readRepoCapabilities,
} from '../../../../.vowen/scripts/cover/lane-contract.mts'

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lane-contract-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('LANE_CAPABILITIES preserves native lane execution order', () => {
  assert.deepEqual(LANE_CAPABILITIES, ['cargo', 'go', 'cpp'])
})

test('readRepoCapabilities handles invalid shapes, filters non-strings, and preserves key order', () => {
  assert.deepEqual(readRepoCapabilities(undefined), {})
  assert.deepEqual(readRepoCapabilities(null), {})
  assert.deepEqual(readRepoCapabilities('invalid'), {})
  assert.deepEqual(readRepoCapabilities([]), {})
  assert.deepEqual(readRepoCapabilities({ capabilities: null }), {})
  assert.deepEqual(readRepoCapabilities({ capabilities: [] }), {})
  assert.deepEqual(readRepoCapabilities({ capabilities: 'bad' }), {})

  const parsed = readRepoCapabilities({
    capabilities: {
      unknown: ['ignored'],
      cpp: ['native/cpp', 123, null, 'native/include/*'],
      go: [],
      cargo: 'not-an-array',
    },
  })
  assert.deepEqual(parsed, {
    go: [],
    cpp: ['native/cpp', 'native/include/*'],
  })

  const ordered = readRepoCapabilities({
    capabilities: {
      cpp: ['c'],
      go: ['g'],
      cargo: ['r'],
    },
  })
  assert.deepEqual(Object.keys(ordered), ['cargo', 'go', 'cpp'])
})

test('lineCoverageFromLcov and lineCoverageFromLcovText fold line counts', () => {
  assert.deepEqual(lineCoverageFromLcov([]), {
    covered: 0,
    total: 0,
    pct: '0.00',
  })

  assert.deepEqual(
    lineCoverageFromLcov([
      {
        file: 'a.rs',
        functionsHit: 1,
        functionsTotal: 2,
        linesHit: 3,
        linesTotal: 4,
      },
      {
        file: 'b.rs',
        functionsHit: 1,
        functionsTotal: 1,
        linesHit: 4,
        linesTotal: 4,
      },
    ]),
    {
      covered: 7,
      total: 8,
      pct: '87.50',
    },
  )

  const lcov = [
    'TN:',
    'SF:crates/core/src/lib.rs',
    'DA:1,1',
    'DA:2,0',
    'LF:2',
    'LH:1',
    'end_of_record',
    'SF:crates/core/src/main.rs',
    'DA:1,2',
    'LF:1',
    'LH:1',
    'end_of_record',
  ].join('\n')

  assert.deepEqual(lineCoverageFromLcovText(lcov, '/repo'), {
    covered: 2,
    total: 3,
    pct: '66.67',
  })
})

test('lineCoverageForRoot filters records to the declared root including non-existent fallback paths', t => {
  const repoRoot = makeTempRepo(t)
  const crateRoot = path.join(repoRoot, 'crates', 'core')
  const crateFile = path.join(crateRoot, 'src', 'lib.rs')
  mkdirSync(path.dirname(crateFile), { recursive: true })
  writeFileSync(crateFile, 'fn main() {}\n')

  const otherRoot = path.join(repoRoot, 'crates', 'other')
  const otherFile = path.join(otherRoot, 'src', 'lib.rs')
  mkdirSync(path.dirname(otherFile), { recursive: true })
  writeFileSync(otherFile, 'fn other() {}\n')

  const lcov = [
    `SF:${crateFile}`,
    'LF:4',
    'LH:3',
    'end_of_record',
    'SF:crates/core/src/missing.rs',
    'LF:2',
    'LH:1',
    'end_of_record',
    `SF:${otherFile}`,
    'LF:10',
    'LH:10',
    'end_of_record',
    `SF:${path.join(repoRoot, 'crates', 'root.rs')}`,
    'LF:5',
    'LH:5',
    'end_of_record',
  ].join('\n')

  assert.deepEqual(lineCoverageForRoot(lcov, repoRoot, 'crates/core'), {
    covered: 4,
    total: 6,
    pct: '66.67',
  })

  // Covers direct parent (`relative === '..'`) when root is nested inside file's directory
  const parentLcov = ['SF:crates/core', 'LF:2', 'LH:2', 'end_of_record'].join(
    '\n',
  )
  assert.deepEqual(
    lineCoverageForRoot(parentLcov, repoRoot, 'crates/core/src'),
    {
      covered: 0,
      total: 0,
      pct: '0.00',
    },
  )

  // Covers non-existent repoRoot fallback in canonicalPath
  assert.deepEqual(
    lineCoverageForRoot(
      'SF:crates/missing/lib.rs\nLF:2\nLH:2\nend_of_record\n',
      path.join(repoRoot, 'does-not-exist'),
      'crates/missing',
    ),
    {
      covered: 2,
      total: 2,
      pct: '100.00',
    },
  )
})

test('describeLaneMeasuredNothing and describeLaneToolAbsent format diagnostics', () => {
  const missing = describeLaneMeasuredNothing('rust', 'crates/core', 'missing')
  assert.match(missing, /The rust coverage lane collected nothing\./)
  assert.match(missing, /Where: crates\/core/)
  assert.match(missing, /no coverage report was written/)

  const empty = describeLaneMeasuredNothing('go', 'services/api', 'empty')
  assert.match(empty, /holds no file records/)

  const noLines = describeLaneMeasuredNothing('cpp', 'native/lib', 'no-lines')
  assert.match(noLines, /zero measurable lines/)

  assert.equal(
    describeLaneToolAbsent(
      'rust',
      'cargo-llvm-cov',
      'cargo install cargo-llvm-cov',
    ),
    'rust lane skipped: cargo-llvm-cov not found — install via cargo install cargo-llvm-cov',
  )
})
