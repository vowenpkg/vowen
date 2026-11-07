import { lstatSync } from 'node:fs'
import path from 'node:path'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { gitSync, withIsolatedIndex } from '../exec.mts'
import { isGitObjectId } from '../object-id.mts'

export function deliveryGit(repoRoot: string, args: readonly string[]): string {
  const result = gitSync(args, { cwd: repoRoot })
  if (result.status !== 0) {
    throw new Error(
      `Delivery Git operation failed. Where: ${args[0]}. Saw: exit ${result.status}; wanted exit 0. Fix: resolve the Git error and resume. ${String(result.stderr ?? '').trim()}`,
    )
  }
  return String(result.stdout ?? '')
}

export function validateDeliveryPath(repoRoot: string, value: string): string {
  // Git pathspec/glob characters cannot be passed to the plain-path commit helper.
  const hasMagic = /[:*?[\]\\]/u.test(value)
  const normalized = normalizePath(path.normalize(value))
  if (
    !value ||
    path.isAbsolute(value) ||
    value.includes('\0') ||
    hasMagic ||
    normalized !== value ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../')
  ) {
    throw new Error(
      `Invalid delivery path. Where: ${JSON.stringify(value)}. Saw: ambiguous path; wanted a literal repository-relative file. Fix: list each file without traversal or wildcards.`,
    )
  }
  const stat = lstatSync(path.join(repoRoot, value), { throwIfNoEntry: false })
  if (stat && !stat.isFile() && !stat.isSymbolicLink()) {
    throw new Error(
      `Invalid delivery scope. Where: ${value}. Saw: non-file; wanted a file or tracked deletion. Fix: list individual files.`,
    )
  }
  if (!stat) {
    deliveryGit(repoRoot, ['ls-files', '--error-unmatch', '--', value])
  }
  return value
}

export interface DeliveryCandidate {
  head: string
  tree: string
  paths: string[]
}

export function captureDeliveryCandidate(
  repoRoot: string,
  requestedPaths: readonly string[],
): DeliveryCandidate {
  const paths = [
    ...new Set(
      requestedPaths.map(value => validateDeliveryPath(repoRoot, value)),
    ),
  ].toSorted()
  if (!paths.length) {
    throw new Error(
      'Empty delivery scope. Where: paths. Saw: no files; wanted explicit files. Fix: pass the files to deliver.',
    )
  }
  if (
    deliveryGit(repoRoot, [
      'diff',
      '--cached',
      '--name-only',
      '-z',
      '--',
      ...paths,
    ])
  ) {
    throw new Error(
      'Delivery index is occupied. Where: selected paths. Saw: staged changes; wanted unstaged edits. Fix: finish the existing commit first.',
    )
  }
  if (deliveryGit(repoRoot, ['ls-files', '--unmerged', '-z'])) {
    throw new Error(
      'Delivery has unresolved conflicts. Where: index. Saw: unmerged files; wanted resolved files. Fix: resolve conflicts before delivery.',
    )
  }
  const identity = deliveryGit(repoRoot, [
    'log',
    '-1',
    '--format=%H%x00%T',
    'HEAD',
  ]).split('\0')
  const head = identity[0]?.trim() ?? ''
  const headTree = identity[1]?.trim() ?? ''
  if (!isGitObjectId(head) || !isGitObjectId(headTree)) {
    throw new Error(
      'Delivery identity is invalid. Where: candidate. Saw: invalid object IDs; wanted full Git IDs. Fix: repair the checkout.',
    )
  }
  const tree = withIsolatedIndex(() => {
    deliveryGit(repoRoot, ['read-tree', head])
    deliveryGit(repoRoot, ['add', '-A', '--', ...paths])
    return deliveryGit(repoRoot, ['write-tree']).trim()
  })
  if (!isGitObjectId(tree)) {
    throw new Error(
      'Delivery identity is invalid. Where: candidate. Saw: invalid object IDs; wanted full Git IDs. Fix: repair the checkout.',
    )
  }
  if (tree === headTree) {
    throw new Error(
      'Delivery is empty. Where: selected paths. Saw: unchanged tree; wanted edits. Fix: select changed files.',
    )
  }
  return { head, tree, paths }
}
