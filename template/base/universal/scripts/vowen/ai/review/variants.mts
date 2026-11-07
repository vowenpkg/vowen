import { Buffer } from 'node:buffer'

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { sanitizeReviewText, truncateReviewText } from './jev/extraction.mts'
import type { ReviewFinding } from './findings.mts'
import type { ReviewSourceContext } from './source-context.mts'
import { reviewSnapshotEntries } from './snapshot.mts'

const MAX_TREE_BYTES = 8 * 1024 * 1024
const MAX_BLOB_BYTES = 64 * 1024
const MAX_BATCH_FILES = 16
const MAX_BATCH_BYTES = 2 * 1024 * 1024
const MAX_SCANNED_FILES = 256
const MAX_MATCHED_FILES = 8
const MAX_MATCHES = 12
const MAX_EXCERPT_BYTES = 256
const MAX_PATH_BYTES = 512
const MAX_OUTPUT_BYTES = 8 * 1024
const MAX_SEARCH_MS = 30_000
const MAX_GIT_COMMAND_MS = 10_000
const MIN_PATTERN_LENGTH = 24
const MIN_PATTERN_WORD_CHARS = 12

export type ReviewVariantLocation = {
  readonly excerpt: string
  readonly kind: 'changed-line' | 'pre-existing'
  readonly line: number
  readonly path: string
}

export type ReviewVariantSearchResult = {
  readonly coverageComplete: boolean
  readonly gaps: readonly string[]
  readonly matches: readonly ReviewVariantLocation[]
  readonly scannedFiles: number
}

export type ReviewVariantGitOutput = {
  readonly error?: Error | undefined
  readonly status: number | undefined
  readonly stdout: Buffer
}

export type ReviewVariantGitRunner = (
  args: readonly string[],
  input: string | undefined,
  repoRoot: string,
  timeoutMs: number,
) => ReviewVariantGitOutput

export type ReviewVariantSearchOptions = {
  readonly deadlineAtMs?: number | undefined
  readonly git?: ReviewVariantGitRunner | undefined
}

export function searchReviewVariants(
  headSha: string,
  repoRoot: string,
  finding: Pick<ReviewFinding, 'file' | 'line' | 'severity' | 'status'>,
  changedLocations: ReadonlySet<string>,
  sourceContext: ReviewSourceContext,
  options?: ReviewVariantSearchOptions | undefined,
): ReviewVariantSearchResult {
  const configuration = { __proto__: null, ...options }
  if (
    finding.status !== 'confirmed' ||
    (finding.severity !== 'critical' && finding.severity !== 'high')
  ) {
    return emptyVariantResult()
  }
  const gaps: string[] = []
  const deadlineAtMs = Math.min(
    configuration.deadlineAtMs ?? Number.POSITIVE_INFINITY,
    Date.now() + MAX_SEARCH_MS,
  )
  const anchor = variantAnchor(finding, sourceContext, gaps)
  if (anchor === undefined) {
    return variantResult({
      matches: [],
      gaps,
      scannedFiles: 0,
      coverageComplete: false,
    })
  }
  if (!/^[a-f0-9]{40,64}$/u.test(headSha)) {
    return variantResult({
      matches: [],
      gaps: ['Pinned review commit is not a full object id.'],
      scannedFiles: 0,
      coverageComplete: false,
    })
  }
  const git = configuration.git ?? runReviewVariantGit
  const treeResult = readReviewVariantTree(headSha, repoRoot, git, deadlineAtMs)
  if (!treeResult.ok) {
    return variantResult({
      matches: [],
      gaps: treeResult.gaps,
      scannedFiles: 0,
      coverageComplete: false,
    })
  }
  return scanReviewVariantEntries({
    entries: treeResult.entries,
    finding,
    anchor,
    changedLocations,
    git,
    repoRoot,
    deadlineAtMs,
    gaps: treeResult.gaps,
  })
}

type SizedVariantEntry = {
  readonly objectId: string
  readonly path: string
  readonly size: number
}

type VariantTreeResult = {
  readonly entries: readonly SizedVariantEntry[]
  readonly gaps: readonly string[]
  readonly ok: boolean
}

function readReviewVariantTree(
  headSha: string,
  repoRoot: string,
  git: ReviewVariantGitRunner,
  deadlineAtMs: number,
): VariantTreeResult {
  const timeoutMs = remainingGitTime(deadlineAtMs)
  if (timeoutMs === undefined) {
    return {
      entries: [],
      gaps: ['Review deadline expired before variant search began.'],
      ok: false,
    }
  }
  const tree = git(
    [
      'ls-tree',
      '-rz',
      '--full-tree',
      '--format=%(objectmode) %(objecttype) %(objectname) %(objectsize)%x09%(path)',
      headSha,
    ],
    undefined,
    repoRoot,
    timeoutMs,
  )
  if (tree.error || tree.status !== 0) {
    return {
      entries: [],
      gaps: ['Pinned source tree could not be listed for variant search.'],
      ok: false,
    }
  }
  if (tree.stdout.byteLength > MAX_TREE_BYTES) {
    return {
      entries: [],
      gaps: ['Pinned source tree listing exceeded the 8 MiB search bound.'],
      ok: false,
    }
  }
  return createReviewVariantEntries(tree.stdout)
}

function createReviewVariantEntries(tree: Buffer): VariantTreeResult {
  const records = tree.toString('utf8').split('\0').filter(Boolean)
  const entries = reviewSnapshotEntries(records)
  const sizes = treeEntrySizes(records)
  const gaps: string[] = []
  const eligible: SizedVariantEntry[] = []
  for (const entry of entries) {
    const size = sizes.get(entry.path)
    if (!Number.isSafeInteger(size) || size === undefined || size < 0) {
      gaps.push('Some committed source blob sizes could not be read.')
      continue
    }
    eligible.push({ ...entry, size })
  }
  eligible.sort((left, right) => left.path.localeCompare(right.path))
  if (eligible.length > MAX_SCANNED_FILES) {
    gaps.push('Variant search stopped at the 256 source-file scan bound.')
  }
  const boundedEntries = eligible.slice(0, MAX_SCANNED_FILES)
  const scanEntries: SizedVariantEntry[] = []
  for (let index = 0, { length } = boundedEntries; index < length; index += 1) {
    const entry = boundedEntries[index]!
    if (entry.size > MAX_BLOB_BYTES) {
      gaps.push('Some source blobs exceeded the 64 KiB scan bound.')
      continue
    }
    scanEntries.push(entry)
  }
  return { entries: scanEntries, gaps, ok: true }
}

type VariantScanArguments = {
  readonly entries: readonly SizedVariantEntry[]
  readonly finding: Pick<ReviewFinding, 'file' | 'line'>
  readonly anchor: string
  readonly changedLocations: ReadonlySet<string>
  readonly git: ReviewVariantGitRunner
  readonly repoRoot: string
  readonly deadlineAtMs: number
  readonly gaps: readonly string[]
}

function scanReviewVariantEntries(
  args: VariantScanArguments,
): ReviewVariantSearchResult {
  const state: VariantScanState = {
    gaps: [...args.gaps],
    matchedFiles: new Set(),
    matches: [],
    scannedFiles: 0,
  }
  for (
    let offset = 0;
    offset < args.entries.length && state.matches.length < MAX_MATCHES;
    offset += MAX_BATCH_FILES
  ) {
    const batch = args.entries.slice(offset, offset + MAX_BATCH_FILES)
    const timeoutMs = remainingGitTime(args.deadlineAtMs)
    if (timeoutMs === undefined) {
      state.gaps.push('Review deadline expired during variant search.')
      return variantResult({ ...state, coverageComplete: false })
    }
    const result = args.git(
      ['cat-file', '--batch'],
      `${batch.map(entry => entry.objectId).join('\n')}\n`,
      args.repoRoot,
      timeoutMs,
    )
    if (result.error || result.status !== 0) {
      state.gaps.push(
        'Pinned source blobs could not be read for variant search.',
      )
      return variantResult({ ...state, coverageComplete: false })
    }
    const blobs = parseVariantBlobBatch(result.stdout, batch)
    if (blobs === undefined) {
      state.gaps.push(
        'Pinned source blob output did not match the requested objects.',
      )
      return variantResult({ ...state, coverageComplete: false })
    }
    for (let index = 0; index < batch.length; index += 1) {
      state.scannedFiles += 1
      const entry = batch[index]!
      const blob = blobs[index]!
      if (scanReviewVariantBlob(entry, blob, args, state)) {
        return variantResult({ ...state, coverageComplete: false })
      }
    }
  }
  return variantResult({
    ...state,
    coverageComplete: state.gaps.length === 0,
  })
}

type VariantScanState = {
  readonly gaps: string[]
  readonly matchedFiles: Set<string>
  readonly matches: ReviewVariantLocation[]
  scannedFiles: number
}

function scanReviewVariantBlob(
  entry: SizedVariantEntry,
  blob: Buffer,
  args: VariantScanArguments,
  state: VariantScanState,
): boolean {
  const source = blob.toString('utf8')
  if (blob.includes(0) || !Buffer.from(source).equals(blob)) {
    state.gaps.push(
      'A committed source blob was binary or not valid UTF-8 text.',
    )
    return false
  }
  const lines = source.split(/\r?\n/u)
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index]!.trim() !== args.anchor) {
      continue
    }
    const line = index + 1
    if (entry.path === args.finding.file && line === args.finding.line) {
      continue
    }
    const candidate = createReviewVariantLocation(
      entry.path,
      line,
      lines[index]!,
      args.changedLocations,
      state,
    )
    if (candidate === undefined) {
      continue
    }
    if (addReviewVariantLocation(candidate, state)) {
      return true
    }
  }
  return false
}

function createReviewVariantLocation(
  file: string,
  line: number,
  sourceLine: string,
  changedLocations: ReadonlySet<string>,
  state: VariantScanState,
): ReviewVariantLocation | undefined {
  const safePath = sanitizeReviewText(file)
  const safeLine = sanitizeReviewText(sourceLine)
  if (!safePath.accepted || !safeLine.accepted) {
    state.gaps.push(
      'A possible variant location was withheld by privacy screening.',
    )
    return undefined
  }
  if (Buffer.byteLength(safePath.text) > MAX_PATH_BYTES) {
    state.gaps.push('A possible variant path exceeded the 512-byte path bound.')
    return undefined
  }
  return {
    excerpt: truncateReviewText(safeLine.text.trim(), MAX_EXCERPT_BYTES),
    kind: changedLocations.has(`${file}:${line}`)
      ? 'changed-line'
      : 'pre-existing',
    line,
    path: safePath.text,
  }
}

function addReviewVariantLocation(
  candidate: ReviewVariantLocation,
  state: VariantScanState,
): boolean {
  if (
    state.matches.length >= MAX_MATCHES ||
    (!state.matchedFiles.has(candidate.path) &&
      state.matchedFiles.size >= MAX_MATCHED_FILES) ||
    Buffer.byteLength(JSON.stringify([...state.matches, candidate])) >
      MAX_OUTPUT_BYTES
  ) {
    state.gaps.push('Variant results reached a matched-file or output bound.')
    return true
  }
  state.matchedFiles.add(candidate.path)
  state.matches.push(candidate)
  if (state.matches.length >= MAX_MATCHES) {
    state.gaps.push('Variant results reached the 12-location output bound.')
    return true
  }
  return false
}

function variantAnchor(
  finding: Pick<ReviewFinding, 'file' | 'line'>,
  sourceContext: ReviewSourceContext,
  gaps: string[],
): string | undefined {
  const source = sourceContext.files.find(file => file.path === finding.file)
  if (!source) {
    gaps.push(
      'The finding source line is absent from frozen sanitized context.',
    )
    return undefined
  }
  if (
    sourceContext.gaps.some(gap =>
      gap.includes(`for ${finding.file} was truncated`),
    )
  ) {
    gaps.push('The finding source file was truncated in frozen context.')
    return undefined
  }
  const line = source.text.split(/\r?\n/u)[finding.line - 1]
  if (line === undefined) {
    gaps.push('The finding line is outside frozen sanitized context.')
    return undefined
  }
  const anchor = line.trim()
  const wordCharacters = anchor.match(/[a-z\d]/giu)?.length ?? 0
  if (
    anchor.length < MIN_PATTERN_LENGTH ||
    wordCharacters < MIN_PATTERN_WORD_CHARS ||
    anchor.includes('<private-path>')
  ) {
    gaps.push('The finding line has no safe, nontrivial exact variant pattern.')
    return undefined
  }
  return anchor
}

function treeEntrySizes(records: readonly string[]): Map<string, number> {
  const sizes = new Map<string, number>()
  for (let index = 0, { length } = records; index < length; index += 1) {
    const record = records[index]!
    const separator = record.indexOf('\t')
    if (separator < 0) {
      continue
    }
    const metadata = record.slice(0, separator).split(' ')
    const size = Number(metadata[3])
    if (Number.isSafeInteger(size) && size >= 0) {
      sizes.set(record.slice(separator + 1), size)
    }
  }
  return sizes
}

type VariantBlobEntry = {
  readonly objectId: string
  readonly size: number
}

function parseVariantBlobBatch(
  bytes: Buffer,
  entries: readonly VariantBlobEntry[],
): Buffer[] | undefined {
  if (bytes.byteLength > MAX_BATCH_BYTES) {
    return undefined
  }
  const blobs: Buffer[] = []
  let cursor = 0
  for (let index = 0, { length } = entries; index < length; index += 1) {
    const entry = entries[index]!
    const headerEnd = bytes.indexOf(0x0a, cursor)
    if (headerEnd < 0) {
      return undefined
    }
    const header = bytes.toString('utf8', cursor, headerEnd).split(' ')
    const size = Number(header[2])
    const contentStart = headerEnd + 1
    const contentEnd = contentStart + size
    if (
      header[0] !== entry.objectId ||
      header[1] !== 'blob' ||
      !Number.isSafeInteger(size) ||
      size !== entry.size ||
      size > MAX_BLOB_BYTES ||
      contentEnd >= bytes.byteLength ||
      bytes[contentEnd] !== 0x0a
    ) {
      return undefined
    }
    blobs.push(bytes.subarray(contentStart, contentEnd))
    cursor = contentEnd + 1
  }
  return cursor === bytes.byteLength ? blobs : undefined
}

function runReviewVariantGit(
  args: readonly string[],
  input: string | undefined,
  repoRoot: string,
  timeoutMs: number,
): ReviewVariantGitOutput {
  try {
    const result = spawnSync('git', args, {
      cwd: repoRoot,
      encoding: 'buffer',
      input,
      maxBuffer: args[0] === 'ls-tree' ? MAX_TREE_BYTES : MAX_BATCH_BYTES,
      stdio: 'pipe',
      timeout: timeoutMs,
    })
    return {
      error: result.error,
      status: result.status ?? undefined,
      stdout: Buffer.from(result.stdout ?? ''),
    }
  } catch (error) {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
      status: undefined,
      stdout: Buffer.alloc(0),
    }
  }
}

function remainingGitTime(deadlineAtMs: number): number | undefined {
  const remainingMs = deadlineAtMs - Date.now()
  return remainingMs > 0
    ? Math.min(MAX_GIT_COMMAND_MS, Math.max(1, Math.floor(remainingMs)))
    : undefined
}

function emptyVariantResult(): ReviewVariantSearchResult {
  return variantResult({
    matches: [],
    gaps: [],
    scannedFiles: 0,
    coverageComplete: true,
  })
}

function variantResult(
  result: ReviewVariantSearchResult,
): ReviewVariantSearchResult {
  const output = {
    ...result,
    gaps: [...new Set(result.gaps)].slice(0, 16),
  }
  return Object.setPrototypeOf(output, null)
}
