import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as BlobReaderModule from '../../../../../../template/base/universal/.git-hooks/_shared/push/blob-reader.mts'

interface GitSyncCall {
  args: string[]
  options: Record<string, unknown>
}

interface MockGitSyncResult {
  status: number | null
  stderr?: string | Buffer
  stdout: string | Buffer | null
}

interface MockState {
  calls: GitSyncCall[]
  impl?:
    | ((
        args: readonly string[],
        options: Record<string, unknown>,
      ) => MockGitSyncResult)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.blob-reader.test.mocks')
const mockState: MockState = { calls: [] }
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const BLOB_READER_PATH = path.resolve(
  process.cwd(),
  'template/base/universal/.git-hooks/_shared/push/blob-reader.mts',
)
const BLOB_READER_URL = pathToFileURL(BLOB_READER_PATH).href
const MOCK_GIT_EXEC_URL = 'mock:blob-reader-git-exec?v=1'

registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_GIT_EXEC_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.blob-reader.test.mocks')]
export function gitSync(args, options = {}) {
  state.calls.push({ args: [...args], options })
  if (state.impl) {
    return state.impl(args, options)
  }
  return { status: 0, stdout: Buffer.alloc(0), stderr: '' }
}
`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === BLOB_READER_URL &&
      specifier === '../../../../../../.vowen/scripts/git/exec.mts'
    ) {
      return { shortCircuit: true, url: MOCK_GIT_EXEC_URL }
    }
    return nextResolve(specifier, context)
  },
})

const blobReader = (await import(BLOB_READER_URL)) as typeof BlobReaderModule

function resetMocks(t: test.TestContext): void {
  mockState.calls = []
  mockState.impl = undefined
  t.after(() => {
    mockState.calls = []
    mockState.impl = undefined
  })
}

function makeOid(index: number, length = 40): string {
  return index.toString(16).padStart(length, '0')
}

test('readBlobMetadata handles empty input, deduplication, sha1/sha256, and >256 batching', t => {
  resetMocks(t)

  assert.deepEqual(blobReader.readBlobMetadata([], '/repo'), [])
  assert.equal(mockState.calls.length, 0)

  const oid1 = makeOid(1, 40)
  const oid2 = makeOid(2, 64)
  mockState.impl = (_args, options) => {
    const input = (options['input'] as Buffer).toString('utf8')
    const oids = input.trim().split('\n')
    const lines = oids.map((oid, idx) => `${oid} blob ${idx * 10}\n`).join('')
    return { status: 0, stdout: Buffer.from(lines, 'utf8') }
  }

  assert.deepEqual(blobReader.readBlobMetadata([oid1, oid1, oid2], '/repo'), [
    { oid: oid1, size: 0 },
    { oid: oid2, size: 10 },
  ])
  assert.equal(mockState.calls.length, 1)
  assert.deepEqual(mockState.calls[0]?.args, ['cat-file', '--batch-check'])

  // Exceed BLOB_BATCH_MAX_OBJECTS (256) to verify multi-batch slicing.
  mockState.calls = []
  const manyOids = Array.from(
    { length: blobReader.BLOB_BATCH_MAX_OBJECTS + 1 },
    (_, i) => makeOid(i + 1),
  )
  const manyMeta = blobReader.readBlobMetadata(manyOids, '/repo')
  assert.equal(manyMeta.length, blobReader.BLOB_BATCH_MAX_OBJECTS + 1)
  assert.equal(mockState.calls.length, 2)
})

test('readBlobMetadata rejects invalid OIDs, git failures, and malformed metadata', t => {
  resetMocks(t)
  const oid1 = makeOid(1)

  assert.throws(
    () => blobReader.readBlobMetadata(['not-valid-oid'], '/repo'),
    /Invalid committed Git blob ID/,
  )

  mockState.impl = () => ({ status: 128, stdout: Buffer.alloc(0) })
  assert.throws(
    () => blobReader.readBlobMetadata([oid1], '/repo'),
    /Could not inspect committed Git blobs.*git exit 128/,
  )

  mockState.impl = () => ({ status: null, stdout: Buffer.alloc(0) })
  assert.throws(
    () => blobReader.readBlobMetadata([oid1], '/repo'),
    /Could not inspect committed Git blobs.*git exit 1/,
  )

  mockState.impl = () => ({ status: 0, stdout: 'not-a-buffer' })
  assert.throws(
    () => blobReader.readBlobMetadata([oid1], '/repo'),
    /Could not inspect committed Git blobs/,
  )

  // Non-ASCII byte > 0x7f.
  mockState.impl = () => ({ status: 0, stdout: Buffer.from([0x80, 0x0a]) })
  assert.throws(
    () => blobReader.readBlobMetadata([oid1], '/repo'),
    /Malformed committed Git blob metadata/,
  )

  // Missing trailing newline / wrong line count.
  mockState.impl = () => ({
    status: 0,
    stdout: Buffer.from(`${oid1} blob 5`, 'utf8'),
  })
  assert.throws(
    () => blobReader.readBlobMetadata([oid1], '/repo'),
    /Malformed committed Git blob metadata/,
  )

  // Invalid fields (wrong type, leading zero in size, unsafe integer, wrong oid).
  for (const badLine of [
    `${oid1} blob\n`,
    `${makeOid(2)} blob 5\n`,
    `${oid1} tree 5\n`,
    `${oid1} blob 05\n`,
    `${oid1} blob 9007199254740992\n`,
  ]) {
    mockState.impl = () => ({ status: 0, stdout: Buffer.from(badLine, 'utf8') })
    assert.throws(
      () => blobReader.readBlobMetadata([oid1], '/repo'),
      /Invalid committed Git blob metadata/,
    )
  }
})

test('readBlobBodies streams batches, splits by object/byte limits, and falls back for oversized blobs', t => {
  resetMocks(t)

  const seen: Array<{ oid: string; body: Buffer }> = []
  blobReader.readBlobBodies([], '/repo', (oid, body) =>
    seen.push({ oid, body }),
  )
  assert.equal(seen.length, 0)
  assert.equal(mockState.calls.length, 0)

  // Batch with 0-byte and small blobs, followed by a large blob (>8 MiB) and
  // >256 small blobs to cover all flushing and fallback paths.
  const small1 = { oid: makeOid(1), size: 0 }
  const small2 = { oid: makeOid(2), size: 5 }
  const halfBatch1 = { oid: makeOid(3), size: 5_000_000 }
  const halfBatch2 = { oid: makeOid(4), size: 5_000_000 }
  const huge = {
    oid: makeOid(5),
    size: blobReader.BLOB_BATCH_MAX_BYTES,
  }
  const smallMany = Array.from(
    { length: blobReader.BLOB_BATCH_MAX_OBJECTS + 1 },
    (_, i) => ({ oid: makeOid(100 + i), size: 1 }),
  )

  const contents = new Map<string, Buffer>([
    [small1.oid, Buffer.alloc(0)],
    [small2.oid, Buffer.from('hello', 'utf8')],
    [halfBatch1.oid, Buffer.alloc(halfBatch1.size, 65)],
    [halfBatch2.oid, Buffer.alloc(halfBatch2.size, 66)],
    [huge.oid, Buffer.alloc(huge.size, 67)],
    ...smallMany.map(m => [m.oid, Buffer.from('x', 'utf8')] as const),
  ])

  mockState.impl = (args, options) => {
    if (args[0] === 'cat-file' && args[1] === '--batch') {
      const inputOids = (options['input'] as Buffer)
        .toString('utf8')
        .trim()
        .split('\n')
      const chunks: Buffer[] = []
      for (const oid of inputOids) {
        const body = contents.get(oid)!
        chunks.push(Buffer.from(`${oid} blob ${body.length}\n`, 'ascii'))
        chunks.push(body)
        chunks.push(Buffer.from('\n', 'ascii'))
      }
      return { status: 0, stdout: Buffer.concat(chunks) }
    }
    if (args[0] === 'cat-file' && args[1] === 'blob') {
      const oid = args[2]!
      return { status: 0, stdout: contents.get(oid)! }
    }
    throw new Error(`Unexpected git args: ${args.join(' ')}`)
  }

  blobReader.readBlobBodies(
    [small1, small2, halfBatch1, halfBatch2, huge, ...smallMany],
    '/repo',
    (oid, body) => {
      seen.push({ oid, body })
    },
  )

  assert.equal(seen.length, 5 + smallMany.length)
  assert.equal(seen[0]?.body.length, 0)
  assert.equal(seen[1]?.body.toString('utf8'), 'hello')
  assert.equal(seen[4]?.oid, huge.oid)
  assert.equal(seen[4]?.body.length, huge.size)
})

test('readBlobBodies detects truncated headers, bad headers, truncated bodies, extra bytes, and size mismatches', t => {
  resetMocks(t)
  const blob = { oid: makeOid(1), size: 4 }

  // Truncated header (no newline).
  mockState.impl = () => ({ status: 0, stdout: Buffer.from('abc', 'utf8') })
  assert.throws(
    () => blobReader.readBlobBodies([blob], '/repo', () => {}),
    /Truncated committed Git blob header/,
  )

  // Unexpected header.
  mockState.impl = () => ({
    status: 0,
    stdout: Buffer.from(`${blob.oid} blob 99\n1234\n`, 'utf8'),
  })
  assert.throws(
    () => blobReader.readBlobBodies([blob], '/repo', () => {}),
    /Unexpected committed Git blob header/,
  )

  // Truncated body (missing body bytes / end >= output.length).
  mockState.impl = () => ({
    status: 0,
    stdout: Buffer.from(`${blob.oid} blob 4\n12`, 'utf8'),
  })
  assert.throws(
    () => blobReader.readBlobBodies([blob], '/repo', () => {}),
    /Truncated committed Git blob body/,
  )

  // Missing trailing LF after body (output[end] !== 10).
  mockState.impl = () => ({
    status: 0,
    stdout: Buffer.from(`${blob.oid} blob 4\n1234X`, 'utf8'),
  })
  assert.throws(
    () => blobReader.readBlobBodies([blob], '/repo', () => {}),
    /Truncated committed Git blob body/,
  )

  // Extra trailing output after last blob.
  mockState.impl = () => ({
    status: 0,
    stdout: Buffer.from(`${blob.oid} blob 4\n1234\nextra`, 'utf8'),
  })
  assert.throws(
    () => blobReader.readBlobBodies([blob], '/repo', () => {}),
    /Extra committed Git blob output/,
  )

  // Single-blob fallback size mismatch.
  const huge = { oid: makeOid(9), size: blobReader.BLOB_BATCH_MAX_BYTES }
  mockState.impl = () => ({ status: 0, stdout: Buffer.from('short', 'utf8') })
  assert.throws(
    () => blobReader.readBlobBodies([huge], '/repo', () => {}),
    /Unexpected committed Git blob size/,
  )
})
