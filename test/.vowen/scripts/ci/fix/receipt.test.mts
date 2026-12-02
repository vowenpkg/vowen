import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  ciFixDeliveryReceiptPath,
  isCiFixBatchReceipt,
  readCiFixDeliveryReceipt,
  readCiFixGeneratedArtifacts,
  writeCiFixDeliveryReceipt,
} from '../../../../../.vowen/scripts/ci/fix/receipt.mts'
import type {
  CiFixBatchReceipt,
  CiFixDeliveryReceipt,
} from '../../../../../.vowen/scripts/ci/fix/receipt.mts'

const SHA_1 = 'a'.repeat(40)
const SHA_2 = 'b'.repeat(40)
const SHA_3 = 'c'.repeat(40)

function makeBatch(overrides: Record<string, unknown> = {}): CiFixBatchReceipt {
  return {
    batchId: 'batch-1',
    generation: 1,
    fencingToken: 2,
    baseSha: SHA_1,
    headSha: SHA_3,
    sourceShas: [SHA_2, SHA_3],
    examinedThroughSha: SHA_2,
    findings: [
      { id: 'f1', sourceSha: SHA_2, disposition: 'pending' },
      { id: 'f2', sourceSha: SHA_3, disposition: 'fixed' },
      { id: 'f3', sourceSha: SHA_3, disposition: 'already-resolved' },
      { id: 'f4', sourceSha: SHA_2, disposition: 'superseded' },
    ],
    ...overrides,
  } as CiFixBatchReceipt
}

function makeDeliveryReceipt(
  overrides: Record<string, unknown> = {},
): CiFixDeliveryReceipt {
  return {
    destination: 'ci-fix/main-123',
    pushedSha: SHA_3,
    repo: 'acme/vowen',
    sourceBranch: 'main',
    snapshot: 'snap-1',
    ...overrides,
  } as CiFixDeliveryReceipt
}

describe('ci/fix/receipt', () => {
  it('computes delivery receipt path', () => {
    assert.equal(
      ciFixDeliveryReceiptPath('/tmp/diag'),
      path.join('/tmp/diag', 'delivery.json'),
    )
  })

  it('reads generatedArtifacts only when it is a string array', () => {
    assert.deepEqual(
      readCiFixGeneratedArtifacts({ generatedArtifacts: ['dist/a.js', 'b'] }),
      ['dist/a.js', 'b'],
    )
    assert.equal(readCiFixGeneratedArtifacts({}), undefined)
    assert.equal(
      readCiFixGeneratedArtifacts({ generatedArtifacts: 'dist/a.js' }),
      undefined,
    )
    assert.equal(
      readCiFixGeneratedArtifacts({ generatedArtifacts: ['dist/a.js', 42] }),
      undefined,
    )
  })

  it('writes and reads back a valid delivery receipt atomically', t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-receipt-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))

    const nestedDir = path.join(root, 'nested', 'diagnostics')
    const receipt = makeDeliveryReceipt({
      runId: 99,
      batch: makeBatch(),
    })

    writeCiFixDeliveryReceipt(nestedDir, receipt)

    const receiptFile = ciFixDeliveryReceiptPath(nestedDir)
    assert.equal(statSync(receiptFile).mode & 0o777, 0o600)
    assert.deepEqual(readCiFixDeliveryReceipt(nestedDir), receipt)
  })

  it('returns undefined for missing, malformed, or invalid delivery receipts', t => {
    const root = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-ci-receipt-invalid-'),
    )
    t.after(() => rmSync(root, { recursive: true, force: true }))

    assert.equal(
      readCiFixDeliveryReceipt(path.join(root, 'missing')),
      undefined,
    )

    const writeRaw = (subdir: string, content: string) => {
      const dir = path.join(root, subdir)
      mkdirSync(dir, { recursive: true })
      writeFileSync(ciFixDeliveryReceiptPath(dir), content, 'utf8')
      return dir
    }

    assert.equal(
      readCiFixDeliveryReceipt(writeRaw('bad-json', '{not-json')),
      undefined,
    )
    assert.equal(
      readCiFixDeliveryReceipt(writeRaw('null-json', 'null')),
      undefined,
    )
    assert.equal(
      readCiFixDeliveryReceipt(writeRaw('primitive-json', '"hello"')),
      undefined,
    )

    const requiredFields = [
      'destination',
      'pushedSha',
      'repo',
      'snapshot',
      'sourceBranch',
    ] as const
    for (const field of requiredFields) {
      const invalid = { ...makeDeliveryReceipt() } as Record<string, unknown>
      invalid[field] = 123
      assert.equal(
        readCiFixDeliveryReceipt(
          writeRaw(`bad-${field}`, JSON.stringify(invalid)),
        ),
        undefined,
      )
    }

    for (const badRunId of [0, -5, 1.5, '99', null]) {
      assert.equal(
        readCiFixDeliveryReceipt(
          writeRaw(
            `bad-run-${String(badRunId)}`,
            JSON.stringify(makeDeliveryReceipt({ runId: badRunId })),
          ),
        ),
        undefined,
      )
    }

    assert.equal(
      readCiFixDeliveryReceipt(
        writeRaw(
          'bad-batch',
          JSON.stringify(makeDeliveryReceipt({ batch: { batchId: '' } })),
        ),
      ),
      undefined,
    )

    const minimal = makeDeliveryReceipt()
    assert.deepEqual(
      readCiFixDeliveryReceipt(writeRaw('minimal', JSON.stringify(minimal))),
      minimal,
    )
  })

  it('validates batch receipts thoroughly', () => {
    assert.equal(isCiFixBatchReceipt(makeBatch()), true)
    assert.equal(isCiFixBatchReceipt(null), false)
    assert.equal(isCiFixBatchReceipt('not-an-object'), false)

    const invalidCases: Array<Record<string, unknown>> = [
      { batchId: '   ' },
      { batchId: 42 },
      { generation: 0 },
      { generation: 1.2 },
      { fencingToken: -1 },
      { fencingToken: '2' },
      { baseSha: 'A'.repeat(40) },
      { baseSha: 'short' },
      { sourceShas: 'not-array' },
      { sourceShas: [] },
      { sourceShas: ['not-a-sha'] },
      { sourceShas: [SHA_2, SHA_2] },
      { headSha: 'bad' },
      { headSha: SHA_2 },
      { examinedThroughSha: 'bad' },
      { examinedThroughSha: SHA_1 },
      { findings: 'not-array' },
      { findings: [null] },
      { findings: [{ id: '  ', sourceSha: SHA_2, disposition: 'pending' }] },
      { findings: [{ id: 1, sourceSha: SHA_2, disposition: 'pending' }] },
      { findings: [{ id: 'f1', sourceSha: 'bad', disposition: 'pending' }] },
      { findings: [{ id: 'f1', sourceSha: SHA_1, disposition: 'pending' }] },
      { findings: [{ id: 'f1', sourceSha: SHA_2, disposition: 'unknown' }] },
      {
        findings: [
          { id: 'f1', sourceSha: SHA_2, disposition: 'pending' },
          { id: 'f1', sourceSha: SHA_2, disposition: 'fixed' },
        ],
      },
    ]

    for (const overrides of invalidCases) {
      assert.equal(
        isCiFixBatchReceipt(makeBatch(overrides)),
        false,
        `expected invalid batch for ${JSON.stringify(overrides)}`,
      )
    }
  })
})
