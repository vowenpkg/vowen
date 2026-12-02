import assert from 'node:assert/strict'
import test from 'node:test'

import { readFullScanNdjson } from '../../../../../../.vowen/scripts/registry/npm/scan/ndjson.mts'

const FULL_SCAN_MAX_BYTES = 128 * 1024 * 1024
const FULL_SCAN_MAX_LINE_LENGTH = 4 * 1024 * 1024

async function* chunksOf(items: unknown[]): AsyncIterable<unknown> {
  for (const item of items) {
    yield item
  }
}

test('readFullScanNdjson collects artifacts across string, Uint8Array, CRLF, and blank lines', async () => {
  const encoder = new TextEncoder()
  const euroBytes = encoder.encode('{"name":"€-pkg","version":"1.0.0"}\r\n')
  const firstHalf = euroBytes.subarray(0, 10)
  const secondHalf = euroBytes.subarray(10)

  const result = await readFullScanNdjson(
    chunksOf([
      '\r\n',
      firstHalf,
      secondHalf,
      '\n',
      '{"name":"pkg-two","version":"2.0.0","alerts":[{"action":"warn","severity":"low","type":"t"}]}\n',
      '{"_type":"scores","value":{"supplyChain":1}}',
    ]),
    'scan-1',
  )

  assert.deepEqual(result, {
    artifacts: [
      { name: '€-pkg', version: '1.0.0' },
      {
        name: 'pkg-two',
        version: '2.0.0',
        alerts: [{ action: 'warn', severity: 'low', type: 't' }],
      },
    ],
  })
})

test('readFullScanNdjson returns empty artifacts for an empty stream', async () => {
  const result = await readFullScanNdjson(chunksOf([]), 'scan-empty')
  assert.deepEqual(result, { artifacts: [] })
})

test('readFullScanNdjson recognizes a matching processing envelope', async () => {
  const result = await readFullScanNdjson(
    chunksOf(['{"status":"processing","id":"scan-1"}\n\n']),
    'scan-1',
  )
  assert.deepEqual(result, { processing: true })
})

test('readFullScanNdjson treats non-matching envelopes as artifacts rather than processing', async () => {
  const result = await readFullScanNdjson(
    chunksOf([
      'null\n',
      '{"id":"other-scan","status":"processing"}\n',
      '{"id":"scan-1","status":"done"}\n',
      '{"id":"scan-1","status":"processing","extra":1}\n',
    ]),
    'scan-1',
  )

  assert.deepEqual(result, {
    artifacts: [
      null,
      { id: 'other-scan', status: 'processing' },
      { id: 'scan-1', status: 'done' },
      { id: 'scan-1', status: 'processing', extra: 1 },
    ],
  })
})

test('readFullScanNdjson rejects misplaced processing envelopes and mixed processing evidence', async () => {
  assert.deepEqual(
    await readFullScanNdjson(
      chunksOf([
        '{"id":"scan-1","status":"processing"}\n',
        '{"id":"scan-1","status":"processing"}\n',
      ]),
      'scan-1',
    ),
    { reason: 'full scan returned a misplaced processing envelope' },
  )

  assert.deepEqual(
    await readFullScanNdjson(
      chunksOf(['{"name":"pkg"}\n', '{"id":"scan-1","status":"processing"}\n']),
      'scan-1',
    ),
    { reason: 'full scan returned a misplaced processing envelope' },
  )

  assert.deepEqual(
    await readFullScanNdjson(
      chunksOf([
        '{"_type":"scores","value":{}}\n',
        '{"id":"scan-1","status":"processing"}\n',
      ]),
      'scan-1',
    ),
    { reason: 'full scan returned a misplaced processing envelope' },
  )

  assert.deepEqual(
    await readFullScanNdjson(
      chunksOf(['{"id":"scan-1","status":"processing"}\n{"name":"pkg"}\n']),
      'scan-1',
    ),
    { reason: 'full scan mixed processing and artifact evidence' },
  )
})

test('readFullScanNdjson rejects malformed NDJSON, malformed scores, and trailing evidence', async () => {
  assert.deepEqual(
    await readFullScanNdjson(chunksOf(['{not-json}\n']), 'scan-1'),
    { reason: 'full scan returned malformed NDJSON' },
  )

  assert.deepEqual(
    await readFullScanNdjson(chunksOf(['{"name":"pkg"}\n{bad']), 'scan-1'),
    { reason: 'full scan returned malformed NDJSON' },
  )

  for (const invalidScores of [
    '{"_type":"scores"}',
    '{"_type":"scores","value":null}',
    '{"_type":"scores","value":"bad"}',
    '{"_type":"scores","value":{},"extra":true}',
  ]) {
    assert.deepEqual(
      await readFullScanNdjson(chunksOf([`${invalidScores}\n`]), 'scan-1'),
      { reason: 'full scan returned a malformed scores record' },
    )
  }

  assert.deepEqual(
    await readFullScanNdjson(
      chunksOf([
        '{"_type":"scores","value":{}}\n',
        '{"_type":"scores","value":{}}\n',
      ]),
      'scan-1',
    ),
    { reason: 'full scan returned a malformed scores record' },
  )

  assert.deepEqual(
    await readFullScanNdjson(
      chunksOf(['{"_type":"scores","value":{}}\n', '{"name":"late-pkg"}\n']),
      'scan-1',
    ),
    { reason: 'full scan returned evidence after the final scores record' },
  )
})

test('readFullScanNdjson rejects unsupported stream chunks', async () => {
  assert.deepEqual(
    await readFullScanNdjson(chunksOf(['{"name":"pkg"}\n', 42]), 'scan-1'),
    { reason: 'full scan returned an unsupported stream chunk' },
  )
})

test('readFullScanNdjson rejects streams exceeding line size limits', async () => {
  assert.deepEqual(
    await readFullScanNdjson(
      chunksOf([`${'a'.repeat(FULL_SCAN_MAX_LINE_LENGTH + 1)}\n`]),
      'scan-1',
    ),
    { reason: 'full scan exceeded the NDJSON line size limit' },
  )

  assert.deepEqual(
    await readFullScanNdjson(
      chunksOf(['a'.repeat(FULL_SCAN_MAX_LINE_LENGTH + 1)]),
      'scan-1',
    ),
    { reason: 'full scan exceeded the NDJSON line size limit' },
  )

  const boundaryChunk = new Uint8Array(FULL_SCAN_MAX_LINE_LENGTH + 2)
  boundaryChunk.fill(0x61, 0, FULL_SCAN_MAX_LINE_LENGTH)
  boundaryChunk[FULL_SCAN_MAX_LINE_LENGTH] = 0xe2
  boundaryChunk[FULL_SCAN_MAX_LINE_LENGTH + 1] = 0x82
  assert.deepEqual(
    await readFullScanNdjson(chunksOf([boundaryChunk]), 'scan-1'),
    { reason: 'full scan exceeded the NDJSON line size limit' },
  )
})

test('readFullScanNdjson rejects streams exceeding the total response size limit', async () => {
  const chunkSize = 2 * 1024 * 1024
  const chunk = Buffer.alloc(chunkSize, 0x20)
  const prefix = Buffer.from('{"name":"x"}')
  prefix.copy(chunk, 0)
  chunk[chunkSize - 1] = 0x0a

  async function* oversizedStream(): AsyncIterable<Uint8Array> {
    let sent = 0
    while (sent <= FULL_SCAN_MAX_BYTES) {
      sent += chunk.byteLength
      yield chunk
    }
  }

  assert.deepEqual(await readFullScanNdjson(oversizedStream(), 'scan-1'), {
    reason: 'full scan exceeded the response size limit',
  })
})
