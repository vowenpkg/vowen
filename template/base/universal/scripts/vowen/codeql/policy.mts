import crypto from 'node:crypto'
import { lstat, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { isPlainObject as isRecord } from '@fleet/lib-stable/objects/predicates'
import { gitSync } from '../git/exec.mts'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

export { isRecord }

export const CODEQL_ACTION_SHA = 'cdf488f595d80d6e07e03d4674febd5ab45fa938'
export const CODEQL_ACTION_VERSION = 'v4.37.9'
export const CODEQL_CONFIG = 'threat-models: [remote]\n'
export const CODEQL_LANGUAGE = 'javascript-typescript'
export const MAX_CONTEXT_BYTES = 32 * 1024
export const MAX_CONTEXT_LINES = 800

export interface SourceBinding {
  readonly schemaVersion: 1
  readonly baseCommit: string
  readonly path: string
  readonly gitBlobSha: string
  readonly fileSha256: string
  readonly fileBytes: number
  readonly contextStartLine: number
  readonly contextEndLine: number
  readonly contextSha256: string
}

export interface CodeqlBundle {
  readonly schemaVersion: 1
  readonly repository: {
    readonly id: number
    readonly fullName: string
    readonly defaultBranch: string
  }
  readonly run: { readonly id: string; readonly attempt: string }
  readonly alert: {
    readonly number: number
    readonly ruleId: string
    readonly path: string
    readonly startLine: number
    readonly endLine: number
    readonly message: string
    readonly ref: string
  }
  readonly sourceBinding: SourceBinding
  readonly modelInput: {
    readonly alert: {
      readonly message: string
      readonly path: string
      readonly ruleId: string
      readonly helpText?: string | undefined
    }
    readonly source: {
      readonly content: string
      readonly sourceSha256: string
      readonly startLine: number
    }
  }
}

export interface CodeqlProposal {
  readonly status: 'patch' | 'abstain'
  readonly edits: ReadonlyArray<{
    readonly startLine: number
    readonly endLine: number
    readonly replacement: string
  }>
  readonly rationale: string
  readonly sourceSha256: string
}

export interface CandidateBinding {
  readonly schemaVersion: 1
  readonly baseCommit: string
  readonly path: string
  readonly baseBlobSha: string
  readonly candidateFileSha256: string
  readonly candidateTreeSha256: string
  readonly proposalSha256: string
  readonly contextSha256: string
}

export function sha256(value: string | Uint8Array): string {
  return crypto.createHash('sha256').update(value).digest('hex')
}

export function gitBlobSha(value: Uint8Array): string {
  const header = Buffer.from(`blob ${value.byteLength}\0`)
  return crypto.createHash('sha1').update(header).update(value).digest('hex')
}

export function sourcePathIsAllowed(repoPath: string): boolean {
  if (
    repoPath.length === 0 ||
    repoPath.length > 1024 ||
    normalizePath(repoPath).startsWith('/') ||
    normalizePath(repoPath).includes('\\') ||
    repoPath.includes('\0') ||
    !/^[A-Za-z0-9._/-]+$/u.test(repoPath)
  ) {
    return false
  }
  const segments = normalizePath(repoPath).split('/')
  if (
    segments.some(
      segment =>
        segment.length === 0 ||
        segment === '.' ||
        segment === '..' ||
        segment.startsWith('.'),
    )
  ) {
    return false
  }
  const deniedSegments = new Set([
    'actions',
    'build',
    'coverage',
    'dist',
    'generated',
    'node_modules',
    'release',
    'releases',
    'security',
    'test',
    'tests',
    'upstream',
    'vendor',
    'workflow',
    'workflows',
  ])
  if (segments.some(segment => deniedSegments.has(segment.toLowerCase()))) {
    return false
  }
  if (
    !/^(?:app|cmd|crates|internal|lib|packages|source|src)\//u.test(
      normalizePath(repoPath),
    )
  ) {
    return false
  }
  const basename = segments.at(-1) ?? ''
  // This allowlist excludes package-manager state, credentials and key material.
  if (
    /(?:^|\.)generated\./iu.test(basename) ||
    /(?:^|\.)gen\./iu.test(basename) ||
    /(?:package(?:-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|go\.sum|\.npmrc|\.env(?:\.|$)|\.pem$|\.key$)/iu.test(
      basename,
    )
  ) {
    return false
  }
  return /\.(?:c|cc|cpp|cxx|h|hpp|cs|go|java|js|jsx|mjs|cjs|py|rb|rs|swift|ts|tsx)$/u.test(
    basename,
  )
}

export async function assertRegularSourceFile(
  repositoryRoot: string,
  repoPath: string,
): Promise<string> {
  if (!sourcePathIsAllowed(repoPath)) {
    throw new Error(
      `CodeQL source path is outside the repair allowlist: ${repoPath}`,
    )
  }
  const absolutePath = path.join(
    repositoryRoot,
    ...normalizePath(repoPath).split('/'),
  )
  const relative = path.relative(repositoryRoot, absolutePath)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('CodeQL source path escapes the repository.')
  }
  let current = repositoryRoot
  const pathSegments = normalizePath(repoPath).split('/')
  for (let index = 0; index < pathSegments.length; index += 1) {
    const segment = pathSegments[index]!
    current = path.join(current, segment)
    const stat = await lstat(current)
    if (stat.isSymbolicLink()) {
      throw new Error(
        `CodeQL source path contains a symbolic link: ${repoPath}`,
      )
    }
    if (current !== absolutePath && !stat.isDirectory()) {
      throw new Error(
        `CodeQL source path has a non-directory parent: ${repoPath}`,
      )
    }
    if (current === absolutePath && !stat.isFile()) {
      throw new Error(`CodeQL source path is not a regular file: ${repoPath}`)
    }
  }
  return absolutePath
}

export function gitText(
  repositoryRoot: string,
  args: readonly string[],
): string {
  const result = gitSync(args, { cwd: repositoryRoot })
  if (result.status !== 0) {
    throw new Error(
      `Trusted Git read failed. Where: ${repositoryRoot}. Saw: exit ${result.status}; wanted: exit 0. Fix: verify the bound source revision and retry.`,
    )
  }
  return String(result.stdout ?? '')
}

export function gitBuffer(
  repositoryRoot: string,
  args: readonly string[],
): Buffer {
  const result = gitSync(args, {
    cwd: repositoryRoot,
    stdioString: false,
  })
  if (result.status !== 0) {
    throw new Error(
      `Trusted Git read failed. Where: ${repositoryRoot}. Saw: exit ${result.status}; wanted: exit 0. Fix: verify the bound source revision and retry.`,
    )
  }
  return Buffer.isBuffer(result.stdout)
    ? result.stdout
    : Buffer.from(result.stdout ?? '')
}

export function assertCommit(repositoryRoot: string, commit: string): void {
  if (!/^[a-f0-9]{40}$/u.test(commit)) {
    throw new Error('CodeQL base commit must be a full Git object ID.')
  }
  const actual = gitText(repositoryRoot, ['rev-parse', 'HEAD^{commit}']).trim()
  if (actual !== commit) {
    throw new Error(
      `CodeQL base commit changed. Saw: ${actual}; wanted: ${commit}. Fix: rerun from the captured default-branch commit.`,
    )
  }
}

export function assertCleanSource(repositoryRoot: string): void {
  const status = gitBuffer(repositoryRoot, [
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
  ])
  if (status.byteLength !== 0) {
    throw new Error(
      'CodeQL source checkout is not clean. Fix: use a fresh checkout of the captured base commit.',
    )
  }
}

export function readBoundBlob(
  repositoryRoot: string,
  commit: string,
  repoPath: string,
): Buffer {
  if (!sourcePathIsAllowed(repoPath)) {
    throw new Error(
      `CodeQL source path is outside the repair allowlist: ${repoPath}`,
    )
  }
  const treeLine = gitText(repositoryRoot, [
    'ls-tree',
    '-z',
    commit,
    '--',
    repoPath,
  ])
  const entries = treeLine.split('\0').filter(Boolean)
  if (
    entries.length !== 1 ||
    !/^100(?:644|755) blob [a-f0-9]{40}\t/u.test(entries[0]!)
  ) {
    throw new Error(
      `CodeQL source object is not one regular Git blob: ${repoPath}`,
    )
  }
  const actualPath = entries[0]!.slice(entries[0]!.indexOf('\t') + 1)
  if (actualPath !== repoPath) {
    throw new Error('CodeQL source tree returned a different path.')
  }
  const content = gitBuffer(repositoryRoot, [
    'cat-file',
    'blob',
    `${commit}:${repoPath}`,
  ])
  const text = content.toString('utf8')
  if (!Buffer.from(text, 'utf8').equals(content) || text.includes('\0')) {
    throw new Error(`CodeQL source blob is not valid UTF-8 text: ${repoPath}`)
  }
  return content
}

export function makeSourceContext(
  source: Buffer,
  alertLine: number,
): { content: string; startLine: number; endLine: number; sha256: string } {
  if (!Number.isSafeInteger(alertLine) || alertLine < 1) {
    throw new Error('CodeQL alert line must be a positive integer.')
  }
  const content = source.toString('utf8')
  if (!Buffer.from(content, 'utf8').equals(source) || content.includes('\0')) {
    throw new Error('CodeQL source is not valid UTF-8 text.')
  }
  const lines = content.split(/\r?\n/)
  if (alertLine > lines.length) {
    throw new Error('CodeQL alert line is outside its bound source file.')
  }
  const radius = Math.min(80, Math.floor(MAX_CONTEXT_LINES / 2))
  let startLine = Math.max(1, alertLine - radius)
  let endLine = Math.min(lines.length, alertLine + radius)
  let excerpt = lines.slice(startLine - 1, endLine).join('\n')
  while (
    (Buffer.byteLength(excerpt) > MAX_CONTEXT_BYTES ||
      endLine - startLine + 1 > MAX_CONTEXT_LINES) &&
    (startLine < alertLine || endLine > alertLine)
  ) {
    if (alertLine - startLine >= endLine - alertLine && startLine < alertLine) {
      startLine += 1
    } else if (endLine > alertLine) {
      endLine -= 1
    }
    excerpt = lines.slice(startLine - 1, endLine).join('\n')
  }
  if (Buffer.byteLength(excerpt) > MAX_CONTEXT_BYTES) {
    throw new Error(
      'CodeQL alert line has no source context within the model limit.',
    )
  }
  return {
    content: excerpt,
    startLine,
    endLine,
    sha256: sha256(excerpt),
  }
}

export function validateProposal(
  value: unknown,
  contextSha256: string,
): CodeqlProposal {
  assertProposalShape(value)
  const metadata = parseProposalMetadata(value, contextSha256)
  if (!metadata) {
    throw new Error(
      'ODAI CodeQL proposal failed schema or source binding checks.',
    )
  }
  const { status, edits: editsValue, rationale, sourceSha256 } = metadata
  if (editsValue.length > 32) {
    throw new Error('ODAI CodeQL proposal has too many edits.')
  }
  const edits: Array<CodeqlProposal['edits'][number]> = []
  let previousEnd = 0
  let totalReplacementBytes = 0
  for (let index = 0; index < editsValue.length; index += 1) {
    const parsed = parseProposalEdit(editsValue[index], previousEnd)
    previousEnd = parsed.edit.endLine
    totalReplacementBytes += parsed.bytes
    edits.push(parsed.edit)
  }
  if (totalReplacementBytes > 16 * 1024) {
    throw new Error('ODAI CodeQL proposal exceeds the total edit size limit.')
  }
  if (
    (status === 'patch' && edits.length === 0) ||
    (status === 'abstain' && edits.length !== 0)
  ) {
    throw new Error('ODAI CodeQL proposal status does not match its edits.')
  }
  return {
    status,
    edits,
    rationale,
    sourceSha256,
  }
}

function parseProposalMetadata(
  value: Record<string, unknown>,
  contextSha256: string,
):
  | {
      status: CodeqlProposal['status']
      edits: unknown[]
      rationale: string
      sourceSha256: string
    }
  | undefined {
  const status = value['status']
  const edits = value['edits']
  const rationale = value['rationale']
  const sourceSha256 = value['sourceSha256']
  if (
    (status === 'abstain' || status === 'patch') &&
    Array.isArray(edits) &&
    typeof rationale === 'string' &&
    Buffer.byteLength(rationale) <= 2048 &&
    rationale.length > 0 &&
    !rationale.includes('\0') &&
    sourceSha256 === contextSha256
  ) {
    return { status, edits, rationale, sourceSha256 }
  }
  return undefined
}

function assertProposalShape(
  value: unknown,
): asserts value is Record<string, unknown> {
  if (
    !isRecord(value) ||
    !sameKeys(value, ['status', 'edits', 'rationale', 'sourceSha256'])
  ) {
    throw new Error('ODAI CodeQL proposal has an invalid top-level schema.')
  }
}

function parseProposalEdit(
  entry: unknown,
  previousEnd: number,
): { edit: CodeqlProposal['edits'][number]; bytes: number } {
  if (
    !isRecord(entry) ||
    !sameKeys(entry, ['startLine', 'endLine', 'replacement'])
  ) {
    throw new Error('ODAI CodeQL proposal contains an invalid edit schema.')
  }
  const { startLine, endLine, replacement } = entry
  if (
    !Number.isSafeInteger(startLine) ||
    !Number.isSafeInteger(endLine) ||
    Number(startLine) < 1 ||
    Number(endLine) < Number(startLine) ||
    Number(startLine) <= previousEnd ||
    typeof replacement !== 'string' ||
    replacement.includes('\0') ||
    replacement.includes('\r') ||
    Buffer.byteLength(replacement) > 4096
  ) {
    throw new Error(
      'ODAI CodeQL proposal contains an invalid or overlapping edit.',
    )
  }
  return {
    edit: {
      startLine: Number(startLine),
      endLine: Number(endLine),
      replacement,
    },
    bytes: Buffer.byteLength(replacement),
  }
}

export async function readJsonFile(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, 'utf8')) as unknown
}

export async function writeJsonFile(
  file: string,
  value: unknown,
): Promise<void> {
  await writeFile(file, JSON.stringify(value, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  })
}

export function sameKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  const actual = Object.keys(value).toSorted()
  const expected = [...keys].toSorted()
  return (
    actual.length === expected.length &&
    actual.every((key, index) => key === expected[index])
  )
}
