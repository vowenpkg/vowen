import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  reusableCoverageShard,
  validateShardReceipts,
  writeShardReceipt,
} from '../../../../.vowen/scripts/cover/shards.mts'
import {
  captureShardInventory,
  shardBytesHash,
} from '../../../../.vowen/scripts/cover/shard/inventory.mts'
import type { ShardInventory } from '../../../../.vowen/scripts/cover/shard/inventory.mts'
import type { ShardTestIdentity } from '../../../../.vowen/scripts/cover/shard/paths.mts'

const HEAD_SHA = 'b'.repeat(40)
const OTHER_SHA = 'c'.repeat(40)

function makeIdentity(
  file: string,
  suite: 'main' | 'isolated' = 'main',
  lane: 'fast' | 'mid' | 'slow' = 'fast',
): ShardTestIdentity {
  return {
    lane,
    suite,
    project: 'unit',
    pool: 'threads',
    file,
  }
}

function makeCoverageEntry(filePath: string, statementHits: number) {
  return {
    path: filePath,
    statementMap: {
      '0': { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } },
    },
    fnMap: {
      '0': {
        name: 'fn',
        decl: { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } },
        loc: { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } },
        line: 1,
      },
    },
    branchMap: {
      '0': {
        loc: { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } },
        type: 'if',
        locations: [
          { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } },
          { start: { line: 1, column: 5 }, end: { line: 1, column: 10 } },
        ],
        line: 1,
      },
    },
    s: { '0': statementHits },
    f: { '0': statementHits },
    b: { '0': [statementHits, 0] },
  }
}

interface Fixture {
  root: string
  inventory: ShardInventory
  testA: ShardTestIdentity
  testB: ShardTestIdentity
}

function createFixture(t: test.TestContext): Fixture {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-cover-shards-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(path.join(root, '.config/repo'), { recursive: true })
  mkdirSync(path.join(root, 'src'), { recursive: true })
  mkdirSync(path.join(root, 'test'), { recursive: true })
  writeFileSync(path.join(root, '.config/repo/vowen.json'), '{}')
  writeFileSync(path.join(root, 'src/a.mts'), 'export const a = 1\n')
  writeFileSync(path.join(root, 'src/b.mts'), 'export const b = 2\n')
  writeFileSync(path.join(root, 'test/a.test.mts'), 'export {}\n')
  writeFileSync(path.join(root, 'test/b.test.mts'), 'export {}\n')
  const testA = makeIdentity('test/a.test.mts', 'main', 'fast')
  const testB = makeIdentity('test/b.test.mts', 'isolated', 'mid')
  const inventory = captureShardInventory({
    root,
    head: HEAD_SHA,
    configFiles: ['.config/repo/vowen.json'],
    sourceFiles: ['src/a.mts', 'src/b.mts'],
    expected: [testA, testB],
  })
  return { root, inventory, testA, testB }
}

function writeReport(
  artifactDir: string,
  filename: string,
  payload: unknown,
): string {
  mkdirSync(artifactDir, { recursive: true })
  const reportPath = path.join(artifactDir, filename)
  writeFileSync(reportPath, `${JSON.stringify(payload)}\n`)
  return reportPath
}

test('writeShardReceipt validates arguments, identities, reports, and writes valid receipts', t => {
  const { root, inventory, testA, testB } = createFixture(t)
  const artifactDir = path.join(root, '.cache/vowen/coverage-shards/1')
  const reportPath = writeReport(artifactDir, 'coverage-final.main.json', {
    [path.join(root, 'src/a.mts')]: makeCoverageEntry(
      path.join(root, 'src/a.mts'),
      1,
    ),
  })

  for (const badShard of [
    { index: 0, count: 2 },
    { index: 3, count: 2 },
    { index: 1.5, count: 2 },
    { index: 1, count: Number.NaN },
  ]) {
    assert.throws(
      () =>
        writeShardReceipt({
          root,
          artifactDir,
          inventory,
          shard: badShard,
          planned: [testA],
          executed: [testA],
          reports: [{ path: reportPath, tier: 'main' }],
          status: 'passed',
          budgetPassed: true,
          childrenComplete: true,
        }),
      /Invalid coverage shard index\/count/u,
    )
  }

  for (const badStatus of [
    { status: 'failed', budgetPassed: true, childrenComplete: true },
    { status: 'passed', budgetPassed: false, childrenComplete: true },
    { status: 'passed', budgetPassed: true, childrenComplete: false },
  ]) {
    assert.throws(
      () =>
        writeShardReceipt({
          root,
          artifactDir,
          inventory,
          shard: { index: 1, count: 2 },
          planned: [testA],
          executed: [testA],
          reports: [{ path: reportPath, tier: 'main' }],
          ...badStatus,
        }),
      /Incomplete coverage shard/u,
    )
  }

  assert.throws(
    () =>
      writeShardReceipt({
        root,
        artifactDir,
        inventory,
        shard: { index: 1, count: 2 },
        planned: [null as unknown as ShardTestIdentity],
        executed: [testA],
        reports: [{ path: reportPath, tier: 'main' }],
        status: 'passed',
        budgetPassed: true,
        childrenComplete: true,
      }),
    /Invalid coverage test identity/u,
  )

  assert.throws(
    () =>
      writeShardReceipt({
        root,
        artifactDir,
        inventory,
        shard: { index: 1, count: 2 },
        planned: [testA, testA],
        executed: [testA],
        reports: [{ path: reportPath, tier: 'main' }],
        status: 'passed',
        budgetPassed: true,
        childrenComplete: true,
      }),
    /Duplicate coverage test identity/u,
  )

  assert.throws(
    () =>
      writeShardReceipt({
        root,
        artifactDir,
        inventory,
        shard: { index: 1, count: 2 },
        planned: [testA],
        executed: [testB],
        reports: [{ path: reportPath, tier: 'main' }],
        status: 'passed',
        budgetPassed: true,
        childrenComplete: true,
      }),
    /Coverage shard test corpus mismatch/u,
  )

  assert.throws(
    () =>
      writeShardReceipt({
        root,
        artifactDir,
        inventory,
        shard: { index: 1, count: 2 },
        planned: [makeIdentity('test/unknown.test.mts')],
        executed: [makeIdentity('test/unknown.test.mts')],
        reports: [{ path: reportPath, tier: 'main' }],
        status: 'passed',
        budgetPassed: true,
        childrenComplete: true,
      }),
    /Coverage shard test corpus mismatch/u,
  )

  assert.throws(
    () =>
      writeShardReceipt({
        root,
        artifactDir,
        inventory,
        shard: { index: 1, count: 2 },
        planned: [testA],
        executed: [testA],
        reports: [],
        status: 'passed',
        budgetPassed: true,
        childrenComplete: true,
      }),
    /Coverage shard reports missing/u,
  )

  const receiptPath = writeShardReceipt({
    root,
    artifactDir,
    inventory,
    shard: { index: 1, count: 2 },
    planned: [testA],
    executed: [testA],
    reports: [{ path: reportPath, tier: 'main' }],
    status: 'passed',
    budgetPassed: true,
    childrenComplete: true,
  })
  assert.equal(receiptPath, path.join(artifactDir, 'receipt.json'))
  const written = JSON.parse(readFileSync(receiptPath, 'utf8'))
  assert.equal(written.version, 2)
  assert.equal(written.reports.length, 1)

  const emptyDir = path.join(root, '.cache/vowen/coverage-shards/empty')
  const emptyReceiptPath = writeShardReceipt({
    root,
    artifactDir: emptyDir,
    inventory,
    shard: { index: 2, count: 2 },
    planned: [],
    executed: [],
    reports: [],
    status: 'passed',
    budgetPassed: true,
    childrenComplete: true,
  })
  assert.equal(emptyReceiptPath, path.join(emptyDir, 'receipt.json'))
})

test('writeShardReceipt rejects symlinked report escaping artifactDir', t => {
  const { root, inventory, testA } = createFixture(t)
  const artifactDir = path.join(root, '.cache/vowen/coverage-shards/sym')
  mkdirSync(artifactDir, { recursive: true })
  const outsideFile = path.join(root, 'outside.json')
  writeFileSync(outsideFile, '{}')
  const escapedLink = path.join(artifactDir, 'escaped.json')
  symlinkSync(outsideFile, escapedLink)

  assert.throws(
    () =>
      writeShardReceipt({
        root,
        artifactDir,
        inventory,
        shard: { index: 1, count: 1 },
        planned: [testA],
        executed: [testA],
        reports: [{ path: escapedLink, tier: 'main' }],
        status: 'passed',
        budgetPassed: true,
        childrenComplete: true,
      }),
    /Invalid coverage shard path/u,
  )
})

test('reusableCoverageShard returns true only when receipt and reports match exactly', t => {
  const { root, inventory, testA, testB } = createFixture(t)
  const artifactDir = path.join(root, '.cache/vowen/coverage-shards/1')
  const mainReport = writeReport(artifactDir, 'coverage-final.main.json', {
    [path.join(root, 'src/a.mts')]: makeCoverageEntry(
      path.join(root, 'src/a.mts'),
      2,
    ),
  })
  const receiptPath = writeShardReceipt({
    root,
    artifactDir,
    inventory,
    shard: { index: 1, count: 2 },
    planned: [testA],
    executed: [testA],
    reports: [{ path: mainReport, tier: 'main' }],
    status: 'passed',
    budgetPassed: true,
    childrenComplete: true,
  })

  assert.equal(
    reusableCoverageShard({
      root,
      inventory,
      shard: { index: 1, count: 2 },
      planned: [testA],
      receiptPath,
    }),
    true,
  )

  assert.equal(
    reusableCoverageShard({
      root,
      inventory,
      shard: { index: 1, count: 2 },
      planned: [testA],
      receiptPath: path.join(artifactDir, 'missing.json'),
    }),
    false,
  )

  assert.equal(
    reusableCoverageShard({
      root,
      inventory,
      shard: { index: 2, count: 2 },
      planned: [testA],
      receiptPath,
    }),
    false,
  )

  assert.equal(
    reusableCoverageShard({
      root,
      inventory,
      shard: { index: 1, count: 3 },
      planned: [testA],
      receiptPath,
    }),
    false,
  )

  assert.equal(
    reusableCoverageShard({
      root,
      inventory,
      shard: { index: 1, count: 2 },
      planned: [testB],
      receiptPath,
    }),
    false,
  )

  const originalReceipt = JSON.parse(readFileSync(receiptPath, 'utf8'))
  const mutatedReceiptPath = path.join(artifactDir, 'mutated.json')

  writeFileSync(
    mutatedReceiptPath,
    JSON.stringify({
      ...originalReceipt,
      sourceRoot: path.join(root, 'other'),
    }),
  )
  assert.equal(
    reusableCoverageShard({
      root,
      inventory,
      shard: { index: 1, count: 2 },
      planned: [testA],
      receiptPath: mutatedReceiptPath,
    }),
    false,
  )

  writeFileSync(
    mutatedReceiptPath,
    JSON.stringify({
      ...originalReceipt,
      inventory: { ...originalReceipt.inventory, head: OTHER_SHA },
    }),
  )
  assert.equal(
    reusableCoverageShard({
      root,
      inventory,
      shard: { index: 1, count: 2 },
      planned: [testA],
      receiptPath: mutatedReceiptPath,
    }),
    false,
  )

  writeFileSync(
    mutatedReceiptPath,
    JSON.stringify({
      ...originalReceipt,
      executed: [],
    }),
  )
  assert.equal(
    reusableCoverageShard({
      root,
      inventory,
      shard: { index: 1, count: 2 },
      planned: [testA],
      receiptPath: mutatedReceiptPath,
    }),
    false,
  )

  writeFileSync(mutatedReceiptPath, 'null')
  assert.equal(
    reusableCoverageShard({
      root,
      inventory,
      shard: { index: 1, count: 2 },
      planned: [testA],
      receiptPath: mutatedReceiptPath,
    }),
    false,
  )
})

test('validateShardReceipts merges multi-shard tier reports and enforces all invariants', t => {
  const { root, inventory, testA, testB } = createFixture(t)
  const dir1 = path.join(root, '.cache/vowen/coverage-shards/1')
  const dir2 = path.join(root, '.cache/vowen/coverage-shards/2')
  const mainReport1 = writeReport(dir1, 'coverage-final.main.json', {
    [path.join(root, 'src/a.mts')]: makeCoverageEntry(
      path.join(root, 'src/a.mts'),
      1,
    ),
  })
  const childrenReport1 = writeReport(dir1, 'coverage-final.children.json', {
    [path.join(root, 'src/a.mts')]: makeCoverageEntry(
      path.join(root, 'src/a.mts'),
      5,
    ),
  })
  const isolatedReport2 = writeReport(dir2, 'coverage-final.isolated.json', {
    [path.join(root, 'src/a.mts')]: makeCoverageEntry(
      path.join(root, 'src/a.mts'),
      3,
    ),
    [path.join(root, 'src/b.mts')]: makeCoverageEntry(
      path.join(root, 'src/b.mts'),
      4,
    ),
  })

  const receipt1 = writeShardReceipt({
    root,
    artifactDir: dir1,
    inventory,
    shard: { index: 1, count: 2 },
    planned: [testA],
    executed: [testA],
    reports: [
      { path: mainReport1, tier: 'main' },
      { path: childrenReport1, tier: 'children' },
    ],
    status: 'passed',
    budgetPassed: true,
    childrenComplete: true,
  })
  const receipt2 = writeShardReceipt({
    root,
    artifactDir: dir2,
    inventory,
    shard: { index: 2, count: 2 },
    planned: [testB],
    executed: [testB],
    reports: [{ path: isolatedReport2, tier: 'isolated' }],
    status: 'passed',
    budgetPassed: true,
    childrenComplete: true,
  })

  const merged = validateShardReceipts({
    root,
    inventory,
    shardCount: 2,
    receiptPaths: [receipt1, receipt2],
  })
  assert.equal(merged.executed.length, 2)
  assert.equal(merged.coverage[path.resolve(root, 'src/a.mts')]?.s?.['0'], 3)
  assert.equal(merged.coverage[path.resolve(root, 'src/b.mts')]?.s?.['0'], 4)
  assert.equal(
    merged.coverageByTier.children[path.resolve(root, 'src/a.mts')]?.s?.['0'],
    5,
  )

  assert.throws(
    () =>
      validateShardReceipts({
        root,
        inventory,
        shardCount: 2,
        receiptPaths: [receipt1],
      }),
    /Missing coverage shards/u,
  )

  assert.throws(
    () =>
      validateShardReceipts({
        root,
        inventory,
        shardCount: 2,
        receiptPaths: [receipt1, receipt1],
      }),
    /Coverage shards disagree on commit, inputs or membership/u,
  )

  const parsed1 = JSON.parse(readFileSync(receipt1, 'utf8'))
  const badReceiptPath = path.join(dir1, 'bad-receipt.json')

  writeFileSync(badReceiptPath, JSON.stringify({ ...parsed1, version: 1 }))
  assert.throws(
    () =>
      validateShardReceipts({
        root,
        inventory,
        shardCount: 2,
        receiptPaths: [badReceiptPath, receipt2],
      }),
    /Invalid or unsuccessful coverage shard receipt/u,
  )

  writeFileSync(
    badReceiptPath,
    JSON.stringify({ ...parsed1, shard: { index: 1, count: 3 } }),
  )
  assert.throws(
    () =>
      validateShardReceipts({
        root,
        inventory,
        shardCount: 2,
        receiptPaths: [badReceiptPath, receipt2],
      }),
    /Coverage shards disagree on commit, inputs or membership/u,
  )

  writeFileSync(
    badReceiptPath,
    JSON.stringify({
      ...parsed1,
      inventory: { ...parsed1.inventory, head: OTHER_SHA },
    }),
  )
  assert.throws(
    () =>
      validateShardReceipts({
        root,
        inventory,
        shardCount: 2,
        receiptPaths: [badReceiptPath, receipt2],
      }),
    /Coverage shards disagree on commit, inputs or membership/u,
  )

  writeFileSync(badReceiptPath, JSON.stringify({ ...parsed1, executed: [] }))
  assert.throws(
    () =>
      validateShardReceipts({
        root,
        inventory,
        shardCount: 2,
        receiptPaths: [badReceiptPath, receipt2],
      }),
    /Coverage shard execution is incomplete/u,
  )

  writeFileSync(badReceiptPath, JSON.stringify({ ...parsed1, reports: [] }))
  assert.throws(
    () =>
      validateShardReceipts({
        root,
        inventory,
        shardCount: 2,
        receiptPaths: [badReceiptPath, receipt2],
      }),
    /Coverage shard execution is incomplete/u,
  )

  const parsed2 = JSON.parse(readFileSync(receipt2, 'utf8'))
  const emptyShard2 = path.join(dir2, 'empty-shard2.json')
  writeFileSync(
    emptyShard2,
    JSON.stringify({ ...parsed2, planned: [], executed: [], reports: [] }),
  )
  assert.throws(
    () =>
      validateShardReceipts({
        root,
        inventory,
        shardCount: 2,
        receiptPaths: [receipt1, emptyShard2],
      }),
    /Coverage shard union does not equal the full test corpus/u,
  )
})

test('validateShardReceipts rejects corrupt or mismatched shard reports', t => {
  const { root, inventory, testA, testB } = createFixture(t)
  const dir1 = path.join(root, '.cache/vowen/coverage-shards/1')
  const dir2 = path.join(root, '.cache/vowen/coverage-shards/2')
  const mainReport1 = writeReport(dir1, 'coverage-final.main.json', {
    [path.join(root, 'src/a.mts')]: makeCoverageEntry(
      path.join(root, 'src/a.mts'),
      1,
    ),
  })
  const isolatedReport2 = writeReport(dir2, 'coverage-final.isolated.json', {
    [path.join(root, 'src/b.mts')]: makeCoverageEntry(
      path.join(root, 'src/b.mts'),
      2,
    ),
  })
  const receipt1 = writeShardReceipt({
    root,
    artifactDir: dir1,
    inventory,
    shard: { index: 1, count: 2 },
    planned: [testA],
    executed: [testA],
    reports: [{ path: mainReport1, tier: 'main' }],
    status: 'passed',
    budgetPassed: true,
    childrenComplete: true,
  })
  const receipt2 = writeShardReceipt({
    root,
    artifactDir: dir2,
    inventory,
    shard: { index: 2, count: 2 },
    planned: [testB],
    executed: [testB],
    reports: [{ path: isolatedReport2, tier: 'isolated' }],
    status: 'passed',
    budgetPassed: true,
    childrenComplete: true,
  })

  const parsed1 = JSON.parse(readFileSync(receipt1, 'utf8'))
  const badReceiptPath = path.join(dir1, 'corrupt-receipt.json')

  writeFileSync(
    badReceiptPath,
    JSON.stringify({
      ...parsed1,
      reports: [
        { path: 'coverage-final.children.json', tier: 'children', hash: '00' },
      ],
    }),
  )
  assert.throws(
    () =>
      validateShardReceipts({
        root,
        inventory,
        shardCount: 2,
        receiptPaths: [badReceiptPath, receipt2],
      }),
    /Coverage shard tier report missing/u,
  )

  writeFileSync(
    badReceiptPath,
    JSON.stringify({
      ...parsed1,
      reports: [parsed1.reports[0], null],
    }),
  )
  assert.throws(
    () =>
      validateShardReceipts({
        root,
        inventory,
        shardCount: 2,
        receiptPaths: [badReceiptPath, receipt2],
      }),
    /Invalid or duplicate coverage report descriptor/u,
  )

  writeFileSync(
    badReceiptPath,
    JSON.stringify({
      ...parsed1,
      reports: [parsed1.reports[0], parsed1.reports[0]],
    }),
  )
  assert.throws(
    () =>
      validateShardReceipts({
        root,
        inventory,
        shardCount: 2,
        receiptPaths: [badReceiptPath, receipt2],
      }),
    /Invalid or duplicate coverage report descriptor/u,
  )

  writeFileSync(
    badReceiptPath,
    JSON.stringify({
      ...parsed1,
      reports: [{ ...parsed1.reports[0], hash: 'deadbeef' }],
    }),
  )
  assert.throws(
    () =>
      validateShardReceipts({
        root,
        inventory,
        shardCount: 2,
        receiptPaths: [badReceiptPath, receipt2],
      }),
    /Coverage report hash mismatch/u,
  )

  const arrayReport = writeReport(dir1, 'array-report.json', [])
  writeFileSync(
    badReceiptPath,
    JSON.stringify({
      ...parsed1,
      reports: [
        parsed1.reports[0],
        {
          path: 'array-report.json',
          tier: 'children',
          hash: shardBytesHash(readFileSync(arrayReport)),
        },
      ],
    }),
  )
  assert.throws(
    () =>
      validateShardReceipts({
        root,
        inventory,
        shardCount: 2,
        receiptPaths: [badReceiptPath, receipt2],
      }),
    /Invalid coverage report object/u,
  )

  const mismatchedPathReport = writeReport(dir1, 'mismatch-path.json', {
    [path.join(root, 'src/a.mts')]: makeCoverageEntry(
      path.join(root, 'src/b.mts'),
      1,
    ),
  })
  writeFileSync(
    badReceiptPath,
    JSON.stringify({
      ...parsed1,
      reports: [
        {
          path: 'mismatch-path.json',
          tier: 'main',
          hash: shardBytesHash(readFileSync(mismatchedPathReport)),
        },
      ],
    }),
  )
  assert.throws(
    () =>
      validateShardReceipts({
        root,
        inventory,
        shardCount: 2,
        receiptPaths: [badReceiptPath, receipt2],
      }),
    /Coverage report source does not match its selected inventory/u,
  )

  const outsideSourceReport = writeReport(dir1, 'outside-source.json', {
    [path.join(root, 'src/untracked.mts')]: makeCoverageEntry(
      path.join(root, 'src/untracked.mts'),
      1,
    ),
  })
  writeFileSync(
    badReceiptPath,
    JSON.stringify({
      ...parsed1,
      reports: [
        {
          path: 'outside-source.json',
          tier: 'main',
          hash: shardBytesHash(readFileSync(outsideSourceReport)),
        },
      ],
    }),
  )
  assert.throws(
    () =>
      validateShardReceipts({
        root,
        inventory,
        shardCount: 2,
        receiptPaths: [badReceiptPath, receipt2],
      }),
    /Coverage report source does not match its selected inventory/u,
  )
})
