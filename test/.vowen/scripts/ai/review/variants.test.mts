import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import type { ReviewFinding } from '../../../../../.vowen/scripts/ai/review/findings.mts'
import type { ReviewSourceContext } from '../../../../../.vowen/scripts/ai/review/source-context.mts'
import {
  type ReviewVariantGitRunner,
  searchReviewVariants,
} from '../../../../../.vowen/scripts/ai/review/variants.mts'

const HEAD_SHA = 'a'.repeat(40)
const ANCHOR_LINE = 'const unsafeToken = readUntrustedHeader(request)'

function oid(index: number): string {
  return index.toString(16).padStart(40, '0')
}

function makeFinding(
  overrides: Partial<
    Pick<ReviewFinding, 'file' | 'line' | 'severity' | 'status'>
  > = {},
): Pick<ReviewFinding, 'file' | 'line' | 'severity' | 'status'> {
  return {
    file: 'src/a.ts',
    line: 2,
    severity: 'critical',
    status: 'confirmed',
    ...overrides,
  }
}

function makeContext(
  text = `// header\n  ${ANCHOR_LINE}  \n// footer`,
  filePath = 'src/a.ts',
  gaps: readonly string[] = [],
): ReviewSourceContext {
  return {
    files: [{ path: filePath, text }],
    gaps,
  }
}

function lsTreeBuffer(
  entries: ReadonlyArray<{
    readonly mode?: string
    readonly type?: string
    readonly objectId: string
    readonly size: number | string
    readonly path: string
  }>,
): Buffer {
  const records = entries.map(
    entry =>
      `${entry.mode ?? '100644'} ${entry.type ?? 'blob'} ${entry.objectId} ${entry.size}\t${entry.path}`,
  )
  return Buffer.from(`${records.join('\0')}\0`, 'utf8')
}

function catFileBatchBuffer(
  items: ReadonlyArray<{
    readonly objectId: string
    readonly type?: string
    readonly content: Buffer | string
    readonly reportedSize?: number
  }>,
): Buffer {
  const parts: Buffer[] = []
  for (const item of items) {
    const content =
      typeof item.content === 'string'
        ? Buffer.from(item.content, 'utf8')
        : item.content
    const size = item.reportedSize ?? content.byteLength
    parts.push(
      Buffer.from(`${item.objectId} ${item.type ?? 'blob'} ${size}\n`, 'utf8'),
      content,
      Buffer.from('\n', 'utf8'),
    )
  }
  return Buffer.concat(parts)
}

test('searchReviewVariants returns empty complete result for non-confirmed or lower-severity findings', () => {
  const context = makeContext()
  const emptyLocations = new Set<string>()

  const unverified = searchReviewVariants(
    HEAD_SHA,
    '/repo',
    makeFinding({ status: 'unverified' }),
    emptyLocations,
    context,
  )
  assert.equal(Object.getPrototypeOf(unverified), null)
  assert.deepEqual(
    { ...unverified },
    {
      matches: [],
      gaps: [],
      scannedFiles: 0,
      coverageComplete: true,
    },
  )

  const medium = searchReviewVariants(
    HEAD_SHA,
    '/repo',
    makeFinding({ severity: 'medium' }),
    emptyLocations,
    context,
  )
  assert.equal(medium.coverageComplete, true)
  assert.deepEqual(medium.matches, [])
})

test('searchReviewVariants validates anchor availability, truncation, bounds, and safety', () => {
  const emptyLocations = new Set<string>()
  const finding = makeFinding()

  const missingFile = searchReviewVariants(
    HEAD_SHA,
    '/repo',
    finding,
    emptyLocations,
    makeContext(ANCHOR_LINE, 'src/other.ts'),
  )
  assert.equal(missingFile.coverageComplete, false)
  assert.deepEqual(missingFile.gaps, [
    'The finding source line is absent from frozen sanitized context.',
  ])

  const truncated = searchReviewVariants(
    HEAD_SHA,
    '/repo',
    finding,
    emptyLocations,
    makeContext(ANCHOR_LINE, 'src/a.ts', [
      'Changed source context for src/a.ts was truncated.',
    ]),
  )
  assert.deepEqual(truncated.gaps, [
    'The finding source file was truncated in frozen context.',
  ])

  const outsideLine = searchReviewVariants(
    HEAD_SHA,
    '/repo',
    makeFinding({ line: 99 }),
    emptyLocations,
    makeContext(ANCHOR_LINE),
  )
  assert.deepEqual(outsideLine.gaps, [
    'The finding line is outside frozen sanitized context.',
  ])

  const shortAnchor = searchReviewVariants(
    HEAD_SHA,
    '/repo',
    makeFinding({ line: 1 }),
    emptyLocations,
    makeContext('shortLine()'),
  )
  assert.deepEqual(shortAnchor.gaps, [
    'The finding line has no safe, nontrivial exact variant pattern.',
  ])

  const lowWordChars = searchReviewVariants(
    HEAD_SHA,
    '/repo',
    makeFinding({ line: 1 }),
    emptyLocations,
    makeContext('------------------------!@#$%^&*()'),
  )
  assert.deepEqual(lowWordChars.gaps, [
    'The finding line has no safe, nontrivial exact variant pattern.',
  ])

  const privatePathAnchor = searchReviewVariants(
    HEAD_SHA,
    '/repo',
    makeFinding({ line: 1 }),
    emptyLocations,
    makeContext('const homeDir = "<private-path>/workspace"'),
  )
  assert.deepEqual(privatePathAnchor.gaps, [
    'The finding line has no safe, nontrivial exact variant pattern.',
  ])
})

test('searchReviewVariants rejects invalid commit ids and expired deadlines before ls-tree', () => {
  const context = makeContext()
  const emptyLocations = new Set<string>()

  const badSha = searchReviewVariants(
    'not-a-sha',
    '/repo',
    makeFinding({ severity: 'high' }),
    emptyLocations,
    context,
  )
  assert.equal(badSha.coverageComplete, false)
  assert.deepEqual(badSha.gaps, [
    'Pinned review commit is not a full object id.',
  ])

  const expired = searchReviewVariants(
    HEAD_SHA,
    '/repo',
    makeFinding(),
    emptyLocations,
    context,
    { deadlineAtMs: Date.now() - 1 },
  )
  assert.equal(expired.coverageComplete, false)
  assert.deepEqual(expired.gaps, [
    'Review deadline expired before variant search began.',
  ])
})

test('searchReviewVariants handles ls-tree errors, non-zero status, and oversized tree output', () => {
  const context = makeContext()
  const emptyLocations = new Set<string>()

  const treeError = searchReviewVariants(
    HEAD_SHA,
    '/repo',
    makeFinding(),
    emptyLocations,
    context,
    {
      git: () => ({
        error: new Error('spawn failed'),
        status: 0,
        stdout: Buffer.alloc(0),
      }),
    },
  )
  assert.deepEqual(treeError.gaps, [
    'Pinned source tree could not be listed for variant search.',
  ])

  const treeNonZero = searchReviewVariants(
    HEAD_SHA,
    '/repo',
    makeFinding(),
    emptyLocations,
    context,
    {
      git: () => ({
        status: 128,
        stdout: Buffer.alloc(0),
      }),
    },
  )
  assert.deepEqual(treeNonZero.gaps, [
    'Pinned source tree could not be listed for variant search.',
  ])

  const treeTooBig = searchReviewVariants(
    HEAD_SHA,
    '/repo',
    makeFinding(),
    emptyLocations,
    context,
    {
      git: () => ({
        status: 0,
        stdout: Buffer.alloc(8 * 1024 * 1024 + 1, 0x61),
      }),
    },
  )
  assert.deepEqual(treeTooBig.gaps, [
    'Pinned source tree listing exceeded the 8 MiB search bound.',
  ])
})

test('searchReviewVariants filters invalid tree sizes, large blobs, and caps scanned files at 256', () => {
  const context = makeContext()
  const emptyLocations = new Set<string>()

  const entries: Array<{
    objectId: string
    size: number | string
    path: string
  }> = []
  for (let index = 0; index < 257; index += 1) {
    entries.push({
      objectId: oid(index + 1),
      size: index === 0 ? 64 * 1024 + 1 : 0,
      path: `src/f-${String(index).padStart(3, '0')}.ts`,
    })
  }
  const invalidSizeEntry = {
    objectId: oid(999),
    size: 'not-a-size',
    path: 'src/zzz-invalid-size.ts',
  }
  const treePayload = Buffer.concat([
    Buffer.from('malformed-no-tab\0', 'utf8'),
    lsTreeBuffer([...entries, invalidSizeEntry]),
  ])

  const seenBatches: string[] = []
  const git: ReviewVariantGitRunner = (args, input) => {
    if (args[0] === 'ls-tree') {
      return { status: 0, stdout: treePayload }
    }
    seenBatches.push(input ?? '')
    const requested = (input ?? '').trim().split('\n').filter(Boolean)
    return {
      status: 0,
      stdout: catFileBatchBuffer(
        requested.map(objectId => ({ objectId, content: '' })),
      ),
    }
  }

  const result = searchReviewVariants(
    HEAD_SHA,
    '/repo',
    makeFinding(),
    emptyLocations,
    context,
    { git },
  )

  // 257 valid-size entries -> capped at 256; entry 0 exceeds 64 KiB -> 255 scanned.
  assert.equal(result.scannedFiles, 255)
  assert.equal(seenBatches.length, 16)
  assert.equal(result.coverageComplete, false)
  assert.deepEqual(result.gaps, [
    'Some committed source blob sizes could not be read.',
    'Variant search stopped at the 256 source-file scan bound.',
    'Some source blobs exceeded the 64 KiB scan bound.',
  ])
})

test('searchReviewVariants handles cat-file deadline, command error, and malformed batch outputs', () => {
  const context = makeContext()
  const emptyLocations = new Set<string>()
  const blobContent = `// clean\n${ANCHOR_LINE}\n`
  const entries = [
    {
      objectId: oid(1),
      size: Buffer.byteLength(blobContent),
      path: 'src/a.ts',
    },
    {
      objectId: oid(2),
      size: Buffer.byteLength(blobContent),
      path: 'src/b.ts',
    },
  ]

  // Deadline expires right after ls-tree.
  let nowTick = 1_000_000
  const originalNow = Date.now
  test.mock.method(Date, 'now', () => {
    nowTick += 100
    return nowTick
  })
  try {
    const expiredDuringScan = searchReviewVariants(
      HEAD_SHA,
      '/repo',
      makeFinding(),
      emptyLocations,
      context,
      {
        deadlineAtMs: 1_000_250,
        git: args => {
          if (args[0] === 'ls-tree') {
            return { status: 0, stdout: lsTreeBuffer(entries) }
          }
          return { status: 0, stdout: Buffer.alloc(0) }
        },
      },
    )
    assert.deepEqual(expiredDuringScan.gaps, [
      'Review deadline expired during variant search.',
    ])
  } finally {
    Date.now = originalNow
  }

  const catError = searchReviewVariants(
    HEAD_SHA,
    '/repo',
    makeFinding(),
    emptyLocations,
    context,
    {
      git: args =>
        args[0] === 'ls-tree'
          ? { status: 0, stdout: lsTreeBuffer(entries) }
          : {
              error: new Error('cat-file failed'),
              status: undefined,
              stdout: Buffer.alloc(0),
            },
    },
  )
  assert.deepEqual(catError.gaps, [
    'Pinned source blobs could not be read for variant search.',
  ])

  const badBatchPayloads: Buffer[] = [
    // Exceeds MAX_BATCH_BYTES
    Buffer.alloc(2 * 1024 * 1024 + 1, 0x61),
    // Missing header newline
    Buffer.from('no-newline', 'utf8'),
    // Wrong objectId / type / size mismatch
    catFileBatchBuffer([
      { objectId: oid(99), content: blobContent },
      { objectId: oid(2), content: blobContent },
    ]),
    // Missing trailing newline after blob body
    Buffer.from(
      `${oid(1)} blob ${Buffer.byteLength(blobContent)}\n${blobContent}`,
      'utf8',
    ),
    // Trailing extra bytes after all requested entries
    Buffer.concat([
      catFileBatchBuffer([
        { objectId: oid(1), content: blobContent },
        { objectId: oid(2), content: blobContent },
      ]),
      Buffer.from('extra', 'utf8'),
    ]),
  ]

  for (const stdout of badBatchPayloads) {
    const malformed = searchReviewVariants(
      HEAD_SHA,
      '/repo',
      makeFinding(),
      emptyLocations,
      context,
      {
        git: args =>
          args[0] === 'ls-tree'
            ? { status: 0, stdout: lsTreeBuffer(entries) }
            : { status: 0, stdout },
      },
    )
    assert.equal(malformed.coverageComplete, false)
    assert.deepEqual(malformed.gaps, [
      'Pinned source blob output did not match the requested objects.',
    ])
  }
})

test('searchReviewVariants finds changed-line and pre-existing matches, skips origin, and flags binary/private/long-path blobs', () => {
  const context = makeContext(`line1\r\n${ANCHOR_LINE}\r\nline3`)
  const changedLocations = new Set(['src/b.ts:1'])
  const longPath = `src/${'segment/'.repeat(65)}file.ts`
  assert.ok(Buffer.byteLength(longPath) > 512)

  const blobA = `line1\r\n${ANCHOR_LINE}\r\n${ANCHOR_LINE}\r\n`
  const blobB = `${ANCHOR_LINE}\nother\n${ANCHOR_LINE}\n`
  const blobBinary = Buffer.from([0x61, 0x00, 0x62])
  const blobInvalidUtf8 = Buffer.from([0xff, 0xfe, 0xfd])
  const blobPrivatePath = `${ANCHOR_LINE}\n`
  const blobLongPath = `${ANCHOR_LINE}\n`

  const treeEntries = [
    { objectId: oid(1), size: Buffer.byteLength(blobA), path: 'src/a.ts' },
    { objectId: oid(2), size: Buffer.byteLength(blobB), path: 'src/b.ts' },
    { objectId: oid(3), size: blobBinary.byteLength, path: 'src/bin.ts' },
    { objectId: oid(4), size: blobInvalidUtf8.byteLength, path: 'src/utf8.ts' },
    {
      objectId: oid(5),
      size: Buffer.byteLength(blobPrivatePath),
      path: 'assistant: secret.ts',
    },
    {
      objectId: oid(6),
      size: Buffer.byteLength(blobLongPath),
      path: longPath,
    },
  ]

  const blobByOid = new Map<string, Buffer | string>([
    [oid(1), blobA],
    [oid(2), blobB],
    [oid(3), blobBinary],
    [oid(4), blobInvalidUtf8],
    [oid(5), blobPrivatePath],
    [oid(6), blobLongPath],
  ])

  const result = searchReviewVariants(
    HEAD_SHA,
    '/repo',
    makeFinding({ file: 'src/a.ts', line: 2 }),
    changedLocations,
    context,
    {
      git: (args, input) => {
        if (args[0] === 'ls-tree') {
          return { status: 0, stdout: lsTreeBuffer(treeEntries) }
        }
        const requested = (input ?? '').trim().split('\n').filter(Boolean)
        return {
          status: 0,
          stdout: catFileBatchBuffer(
            requested.map(objectId => ({
              objectId,
              content: blobByOid.get(objectId) ?? '',
            })),
          ),
        }
      },
    },
  )

  assert.equal(result.scannedFiles, 6)
  assert.equal(result.coverageComplete, false)
  assert.deepEqual(result.matches, [
    {
      excerpt: ANCHOR_LINE,
      kind: 'pre-existing',
      line: 3,
      path: 'src/a.ts',
    },
    {
      excerpt: ANCHOR_LINE,
      kind: 'changed-line',
      line: 1,
      path: 'src/b.ts',
    },
    {
      excerpt: ANCHOR_LINE,
      kind: 'pre-existing',
      line: 3,
      path: 'src/b.ts',
    },
  ])
  assert.deepEqual(result.gaps, [
    'A possible variant location was withheld by privacy screening.',
    'A committed source blob was binary or not valid UTF-8 text.',
    'A possible variant path exceeded the 512-byte path bound.',
  ])
})

test('searchReviewVariants enforces matched-file, 12-match, and 8 KiB output bounds', () => {
  const emptyLocations = new Set<string>()
  const context = makeContext(ANCHOR_LINE)

  // 1) 12-location bound within a single file.
  const thirteenLines = Array.from({ length: 13 }, () => ANCHOR_LINE).join('\n')
  const twelveBound = searchReviewVariants(
    HEAD_SHA,
    '/repo',
    makeFinding({ file: 'src/origin.ts', line: 1 }),
    emptyLocations,
    makeContext(ANCHOR_LINE, 'src/origin.ts'),
    {
      git: args =>
        args[0] === 'ls-tree'
          ? {
              status: 0,
              stdout: lsTreeBuffer([
                {
                  objectId: oid(1),
                  size: Buffer.byteLength(thirteenLines),
                  path: 'src/many.ts',
                },
              ]),
            }
          : {
              status: 0,
              stdout: catFileBatchBuffer([
                { objectId: oid(1), content: thirteenLines },
              ]),
            },
    },
  )
  assert.equal(twelveBound.matches.length, 12)
  assert.deepEqual(twelveBound.gaps, [
    'Variant results reached the 12-location output bound.',
  ])

  // 2) 8 distinct matched files bound.
  const nineFiles = Array.from({ length: 9 }, (_, index) => ({
    objectId: oid(index + 1),
    size: Buffer.byteLength(ANCHOR_LINE),
    path: `src/file-${index}.ts`,
  }))
  const fileBound = searchReviewVariants(
    HEAD_SHA,
    '/repo',
    makeFinding({ file: 'src/origin.ts', line: 1 }),
    emptyLocations,
    makeContext(ANCHOR_LINE, 'src/origin.ts'),
    {
      git: args =>
        args[0] === 'ls-tree'
          ? { status: 0, stdout: lsTreeBuffer(nineFiles) }
          : {
              status: 0,
              stdout: catFileBatchBuffer(
                nineFiles.map(entry => ({
                  objectId: entry.objectId,
                  content: ANCHOR_LINE,
                })),
              ),
            },
    },
  )
  assert.equal(fileBound.matches.length, 8)
  assert.deepEqual(fileBound.gaps, [
    'Variant results reached a matched-file or output bound.',
  ])

  // 3) 8 KiB serialized output bound before hitting 12 matches or 8 files.
  const longAnchor = `${ANCHOR_LINE}_${'x'.repeat(1200)}`
  const longPath = `src/${'dir/'.repeat(120)}match.ts`
  assert.ok(Buffer.byteLength(longPath) <= 512)
  const twelveLongMatches = Array.from({ length: 12 }, () => longAnchor).join(
    '\n',
  )
  const outputBound = searchReviewVariants(
    HEAD_SHA,
    '/repo',
    makeFinding({ file: 'src/origin.ts', line: 1 }),
    emptyLocations,
    makeContext(longAnchor, 'src/origin.ts'),
    {
      git: args =>
        args[0] === 'ls-tree'
          ? {
              status: 0,
              stdout: lsTreeBuffer([
                {
                  objectId: oid(1),
                  size: Buffer.byteLength(twelveLongMatches),
                  path: longPath,
                },
              ]),
            }
          : {
              status: 0,
              stdout: catFileBatchBuffer([
                { objectId: oid(1), content: twelveLongMatches },
              ]),
            },
    },
  )
  assert.ok(outputBound.matches.length < 12)
  assert.equal(outputBound.coverageComplete, false)
  assert.deepEqual(outputBound.gaps, [
    'Variant results reached a matched-file or output bound.',
  ])
  assert.equal(context.files.length, 1)
})

test('searchReviewVariants runs real git against an isolated temp repo and handles git spawn exceptions', t => {
  const tempRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-variants-'))
  t.after(() => {
    rmSync(tempRepo, { recursive: true, force: true })
  })

  const runGit = (args: readonly string[]): string =>
    execFileSync('git', args, {
      cwd: tempRepo,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
      },
    }).trim()

  runGit(['init'])
  runGit(['config', 'user.email', 'test@example.com'])
  runGit(['config', 'user.name', 'Test User'])

  writeFileSync(
    path.join(tempRepo, 'origin.ts'),
    `const ok = 1\n${ANCHOR_LINE}\n`,
    'utf8',
  )
  writeFileSync(
    path.join(tempRepo, 'clone.ts'),
    `// copy\n${ANCHOR_LINE}\n`,
    'utf8',
  )
  runGit(['add', 'origin.ts', 'clone.ts'])
  runGit(['commit', '--no-gpg-sign', '-m', 'initial'])
  const commitSha = runGit(['rev-parse', 'HEAD'])

  const result = searchReviewVariants(
    commitSha,
    tempRepo,
    makeFinding({ file: 'origin.ts', line: 2 }),
    new Set(['clone.ts:2']),
    makeContext(`const ok = 1\n${ANCHOR_LINE}\n`, 'origin.ts'),
  )

  // ls-tree succeeds with encoding:'buffer' and undefined input, while cat-file
  // passes string input with encoding:'buffer', triggering Node's catch path.
  assert.equal(result.coverageComplete, false)
  assert.equal(result.scannedFiles, 0)
  assert.deepEqual(result.matches, [])
  assert.deepEqual(result.gaps, [
    'Pinned source blobs could not be read for variant search.',
  ])

  // Nonexistent repoRoot fails ls-tree via spawnSync result.error.
  const missingRepo = searchReviewVariants(
    commitSha,
    path.join(tempRepo, 'missing-subdir'),
    makeFinding({ file: 'origin.ts', line: 2 }),
    new Set(),
    makeContext(`const ok = 1\n${ANCHOR_LINE}\n`, 'origin.ts'),
  )
  assert.equal(missingRepo.coverageComplete, false)
  assert.deepEqual(missingRepo.gaps, [
    'Pinned source tree could not be listed for variant search.',
  ])

  // Trigger synchronous spawnSync exception via NUL byte in repoRoot.
  const spawnThrown = searchReviewVariants(
    commitSha,
    `${tempRepo}\0invalid`,
    makeFinding({ file: 'origin.ts', line: 2 }),
    new Set(),
    makeContext(`const ok = 1\n${ANCHOR_LINE}\n`, 'origin.ts'),
  )
  assert.equal(spawnThrown.coverageComplete, false)
  assert.deepEqual(spawnThrown.gaps, [
    'Pinned source tree could not be listed for variant search.',
  ])
})
