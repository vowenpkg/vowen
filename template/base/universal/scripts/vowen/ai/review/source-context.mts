import { Buffer } from 'node:buffer'

import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { sanitizeReviewText, truncateReviewText } from './jev/extraction.mts'
import { reviewSnapshotEntries } from './snapshot.mts'

export type ReviewSourceFile = {
  readonly path: string
  readonly text: string
}

export type ReviewSourceContext = {
  readonly files: readonly ReviewSourceFile[]
  readonly gaps: readonly string[]
}

const MAX_SOURCE_FILES = 32
const MAX_SOURCE_BYTES = 96 * 1024

export async function collectReviewSourceContext(
  headSha: string,
  changedFiles: readonly string[],
  repoRoot: string,
): Promise<ReviewSourceContext> {
  const records = await listTrackedSourceEntries(headSha, repoRoot)
  const byPath = new Map(records.map(entry => [entry.path, entry]))
  const paths = [...changedFiles].toSorted()
  const gaps: string[] = []
  const files: ReviewSourceFile[] = []
  let remainingBytes = MAX_SOURCE_BYTES
  for (let index = 0, { length } = paths; index < length; index += 1) {
    const file = paths[index]!
    if (files.length >= MAX_SOURCE_FILES) {
      gaps.push('Changed source context was capped at 32 files.')
      break
    }
    const entry = byPath.get(file)
    if (!entry) {
      gaps.push(`No frozen source blob was available for ${file}.`)
      continue
    }
    const source = await readReviewBlob(entry.objectId, repoRoot)
    const sanitized = sanitizeBlob(source)
    if (!sanitized) {
      gaps.push('<sensitive-or-binary-source-context>')
      continue
    }
    const text = truncateReviewText(sanitized.text, remainingBytes)
    if (text.length === 0) {
      gaps.push('Changed source context exceeded the 96 KiB bound.')
      break
    }
    remainingBytes -= Buffer.byteLength(text)
    files.push({ path: file, text })
    if (text.length < sanitized.text.length) {
      gaps.push(`Changed source context for ${file} was truncated.`)
    }
  }
  if (files.length > 0) {
    gaps.push('Supplemental source context is limited to changed files.')
  }
  return { files, gaps }
}

async function listTrackedSourceEntries(
  headSha: string,
  repoRoot: string,
): Promise<ReturnType<typeof reviewSnapshotEntries>> {
  const result = await spawn(
    'git',
    [
      'ls-tree',
      '-rz',
      '--full-tree',
      '--format=%(objectmode) %(objecttype) %(objectname)%x09%(path)',
      headSha,
    ],
    { cwd: repoRoot, stdio: 'pipe', stdioString: false },
  )
  const records = Buffer.from(result.stdout ?? '')
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
  return reviewSnapshotEntries(records)
}

async function readReviewBlob(
  objectId: string,
  repoRoot: string,
): Promise<Buffer> {
  const result = await spawn('git', ['cat-file', 'blob', objectId], {
    cwd: repoRoot,
    stdio: 'pipe',
    stdioString: false,
  })
  return Buffer.from(result.stdout ?? '')
}

function sanitizeBlob(
  sourceBytes: Buffer,
): { readonly text: string } | undefined {
  if (sourceBytes.indexOf(0) !== -1) {
    return undefined
  }
  const decodedText = sourceBytes.toString('utf8')
  if (!Buffer.from(decodedText).equals(sourceBytes)) {
    return undefined
  }
  const sanitized = sanitizeReviewText(decodedText)
  return sanitized.accepted ? { text: sanitized.text } : undefined
}
