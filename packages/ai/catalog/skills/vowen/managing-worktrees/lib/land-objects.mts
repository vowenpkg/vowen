import { gitSync } from '../../../../../../../.vowen/scripts/git/exec.mts'
import type { GitSyncResult } from '../../../../../../../.vowen/scripts/git/exec.mts'
import { isGitObjectId } from '../../../../../../../.vowen/scripts/git/object-id.mts'
import { safeProcessEnv } from '../../../../../../../.vowen/scripts/process/safe-env.mts'

export type LandObjectCommand = (
  repoDir: string,
  args: readonly string[],
  options?:
    | { input?: string | undefined; env?: NodeJS.ProcessEnv | undefined }
    | undefined,
) => GitSyncResult

export type SingleCommitLandObject =
  | { readonly kind: 'created'; readonly sha: string }
  | { readonly kind: 'empty'; readonly sha: string }
  | { readonly kind: 'fallback' }

export function createSingleCommitLandObject(
  repoDir: string,
  baseSha: string,
  sourceSha: string,
  options?: { readonly runGit?: LandObjectCommand | undefined } | undefined,
): SingleCommitLandObject {
  if (!isGitObjectId(baseSha) || !isGitObjectId(sourceSha)) {
    throw landObjectError('base or source is not a full Git object ID')
  }
  const opts = { __proto__: null, ...options }
  const runGit = opts.runGit ?? defaultLandObjectCommand
  const parent = verifyLandSource(repoDir, sourceSha, runGit)
  if (!parent || !verifyLandParent(repoDir, parent, baseSha, runGit)) {
    return { kind: 'fallback' }
  }
  const tree = createLandTree(repoDir, baseSha, sourceSha, runGit)
  if (tree === readLandBaseTree(repoDir, baseSha, runGit)) {
    return { kind: 'empty', sha: baseSha }
  }
  return signLandObject(repoDir, baseSha, sourceSha, tree, runGit)
}

function verifyLandSource(
  repoDir: string,
  sourceSha: string,
  runGit: LandObjectCommand,
): string | undefined {
  const source = runGit(repoDir, [
    'rev-list',
    '--parents',
    '-n',
    '1',
    sourceSha,
  ])
  if (source.status !== 0) {
    throw landObjectError('source commit could not be inspected')
  }
  // `rev-list --parents` emits one commit ID followed by each parent ID.
  const sourceFields = String(source.stdout).trim().split(' ')
  const { 0: sha, 1: parent } = sourceFields
  if (
    !isGitObjectId(sha) ||
    sha !== sourceSha ||
    !isGitObjectId(parent) ||
    sourceFields.length !== 2
  ) {
    return undefined
  }
  const signature = runGit(repoDir, ['verify-commit', sourceSha])
  if (signature.status !== 0) {
    throw landObjectError('source commit signature did not verify')
  }
  return parent
}

function verifyLandParent(
  repoDir: string,
  parent: string,
  baseSha: string,
  runGit: LandObjectCommand,
): boolean {
  const ancestor = runGit(repoDir, [
    'merge-base',
    '--is-ancestor',
    parent,
    baseSha,
  ])
  if (ancestor.status === 1) {
    return false
  }
  if (ancestor.status !== 0) {
    throw landObjectError('source parent ancestry could not be verified')
  }
  return true
}

function createLandTree(
  repoDir: string,
  baseSha: string,
  sourceSha: string,
  runGit: LandObjectCommand,
): string {
  const merged = runGit(repoDir, [
    'merge-tree',
    '--write-tree',
    baseSha,
    sourceSha,
  ])
  if (merged.status === 1) {
    throw landObjectError('source changes conflict with the local base')
  }
  if (merged.status !== 0) {
    throw landObjectError('merge tree could not be prepared')
  }
  const tree = String(merged.stdout).trim().split(/\r?\n/u)[0]
  if (!isGitObjectId(tree)) {
    throw landObjectError('merge tree did not return a tree object')
  }
  return tree
}

function readLandBaseTree(
  repoDir: string,
  baseSha: string,
  runGit: LandObjectCommand,
): string {
  const baseTree = runGit(repoDir, [
    'rev-parse',
    '--verify',
    `${baseSha}^{tree}`,
  ])
  if (baseTree.status !== 0 || !isGitObjectId(String(baseTree.stdout).trim())) {
    throw landObjectError('local base tree could not be resolved')
  }
  return String(baseTree.stdout).trim()
}

function signLandObject(
  repoDir: string,
  baseSha: string,
  sourceSha: string,
  tree: string,
  runGit: LandObjectCommand,
): SingleCommitLandObject {
  const metadata = readLandCommitMetadata(repoDir, sourceSha, runGit)
  const authorEnvironment = {
    ...safeProcessEnv(),
    GIT_AUTHOR_NAME: metadata.name,
    GIT_AUTHOR_EMAIL: metadata.email,
    GIT_AUTHOR_DATE: metadata.date,
  }
  const created = runGit(
    repoDir,
    ['commit-tree', tree, '-p', baseSha, '-S', '-F', '-'],
    { input: metadata.message, env: authorEnvironment },
  )
  const createdSha = String(created.stdout).trim()
  if (created.status !== 0 || !isGitObjectId(createdSha)) {
    throw landObjectError('signed landing commit could not be created')
  }
  return { kind: 'created', sha: createdSha }
}

function readLandCommitMetadata(
  repoDir: string,
  sha: string,
  runGit: LandObjectCommand,
): { date: string; email: string; message: string; name: string } {
  const result = runGit(repoDir, ['cat-file', 'commit', sha])
  if (result.status !== 0) {
    throw landObjectError('source commit metadata could not be read')
  }
  const raw = String(result.stdout)
  const separator = raw.indexOf('\n\n')
  if (separator < 0) {
    throw landObjectError('source commit metadata is malformed')
  }
  // The author header ends with Unix seconds and a numeric timezone offset.
  const author = /^author (.+) <([^<>]+)> (\d+ [+-]\d{4})$/mu.exec(
    raw.slice(0, separator),
  )
  if (!author) {
    throw landObjectError('source author metadata is malformed')
  }
  return {
    date: author[3]!,
    email: author[2]!,
    message: raw.slice(separator + 2),
    name: author[1]!,
  }
}

function defaultLandObjectCommand(
  repoDir: string,
  args: readonly string[],
  options?:
    | { input?: string | undefined; env?: NodeJS.ProcessEnv | undefined }
    | undefined,
): GitSyncResult {
  const opts = { __proto__: null, ...options }
  return gitSync(args, {
    cwd: repoDir,
    stdioString: args[0] !== 'cat-file',
    ...(opts.input === undefined ? {} : { input: opts.input }),
    ...(opts.env === undefined ? {} : { env: opts.env }),
  })
}

function landObjectError(detail: string): Error {
  return new Error(
    `Cannot prepare local landing object. Where: signed commit tree. Saw: ${detail}; wanted an unambiguous signed commit. Fix: inspect the source and local base before retrying.`,
  )
}
