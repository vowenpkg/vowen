import { lstatSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import { assertFastForwardGuard } from './fast-forward-guard.mts'
import type { FastForwardGuard } from './fast-forward-guard.mts'
import { gitSync } from './exec.mts'
import { mergeLandJson } from './merge-json.mts'
import { acquireGitMutex } from './mutex.mts'

interface AdoptedUntrackedFile {
  file: string
  mode: string
  oid: string
  worktree: Buffer
}

interface PreservedEdit {
  file: string
  index: Buffer
  indexOid: string
  mergedIndexOid: string
  mergedWorktree: Buffer
  mode: string
  targetOid: string
  worktree: Buffer
}

function landGit(
  repoDir: string,
  args: string[],
  input?: string | Buffer | undefined,
): Buffer {
  const result = gitSync(args, {
    cwd: repoDir,
    input: typeof input === 'string' ? Buffer.from(input) : input,
    stdioString: false,
  })
  if (result.status !== 0) {
    throw new Error(
      `Git landing failed in ${repoDir}: ${args[0]}. Resolve the Git error before retrying.`,
    )
  }
  return Buffer.from(result.stdout ?? '')
}

function landOid(repoDir: string, bytes: Buffer): string {
  return landGit(repoDir, ['hash-object', '-w', '--stdin'], bytes)
    .toString()
    .trim()
}

function landFileEntry(
  repoDir: string,
  ref: string,
  file: string,
): { mode: string; oid: string } {
  const indexed = ref === ':'
  const output = landGit(
    repoDir,
    indexed
      ? ['ls-files', '--stage', '-z', '--', file]
      : ['ls-tree', '-z', ref, '--', file],
  ).toString()
  const match = indexed
    ? // Index entries carry a regular-file mode, object ID, stage zero, and NUL-terminated path.
      /^(100644|100755) ([a-f0-9]+) 0\t[^\0]+\0$/.exec(output)
    : // Tree entries carry a regular-file mode, blob type, object ID, and NUL-terminated path.
      /^(100644|100755) blob ([a-f0-9]+)\t[^\0]+\0$/.exec(output)
  if (!match) {
    throw new Error(
      `Cannot preserve ${file} while landing in ${repoDir}. Expected a regular tracked file; resolve additions, deletions, or conflicts first.`,
    )
  }
  return { mode: match[1]!, oid: match[2]! }
}

function mergeLandBytes(
  repoDir: string,
  scratch: string,
  file: string,
  current: Buffer,
  base: Buffer,
  incoming: Buffer,
): Buffer {
  if (current.equals(base)) {
    return incoming
  }
  if (incoming.equals(base) || current.equals(incoming)) {
    return current
  }
  if ([current, base, incoming].some(bytes => bytes.includes(0))) {
    throw new Error(
      `Cannot merge binary edits in ${file}. Resolve this file before landing.`,
    )
  }
  const files = ['current', 'base', 'incoming'].map(name =>
    path.join(scratch, name),
  )
  for (const [index, bytes] of [current, base, incoming].entries()) {
    writeFileSync(files[index]!, bytes)
  }
  const result = gitSync(['merge-file', '--stdout', ...files], {
    cwd: repoDir,
    stdioString: false,
  })
  if (result.status !== 0) {
    const mergedJson = file.endsWith('.json')
      ? mergeLandJson(current, base, incoming)
      : undefined
    if (mergedJson) {
      return mergedJson
    }
    throw new Error(
      `Landing conflicts with edits in ${file}. The checkout is unchanged; resolve this file before retrying.`,
    )
  }
  return Buffer.from(result.stdout ?? '')
}

function prepareLandEdit(
  repoDir: string,
  scratch: string,
  head: string,
  tip: string,
  file: string,
): PreservedEdit {
  const before = landFileEntry(repoDir, head, file)
  const staged = landFileEntry(repoDir, ':', file)
  const incoming = landFileEntry(repoDir, tip, file)
  const stat = lstatSync(path.join(repoDir, file))
  if (
    !stat.isFile() ||
    before.mode !== staged.mode ||
    staged.mode !== incoming.mode
  ) {
    throw new Error(
      `Cannot preserve file mode changes in ${file}. Resolve this file before landing.`,
    )
  }
  const readBlob = (oid: string): Buffer =>
    landGit(repoDir, ['cat-file', 'blob', oid])
  const base = readBlob(before.oid)
  const index = readBlob(staged.oid)
  const target = readBlob(incoming.oid)
  const worktree = readFileSync(path.join(repoDir, file))
  const mergedIndex = mergeLandBytes(
    repoDir,
    scratch,
    file,
    index,
    base,
    target,
  )
  const mergedWorktree = mergeLandBytes(
    repoDir,
    scratch,
    file,
    worktree,
    index,
    mergedIndex,
  )
  return {
    file,
    index,
    indexOid: staged.oid,
    mergedIndexOid: landOid(repoDir, mergedIndex),
    mergedWorktree,
    mode: staged.mode,
    targetOid: incoming.oid,
    worktree,
  }
}

function updateLandIndex(
  repoDir: string,
  edits: PreservedEdit[],
  field: 'indexOid' | 'targetOid' | 'mergedIndexOid',
): void {
  if (edits.length === 0) {
    return
  }
  landGit(
    repoDir,
    ['update-index', '-z', '--index-info'],
    edits.map(edit => `${edit.mode} ${edit[field]}\t${edit.file}\0`).join(''),
  )
}

function updateAdoptedIndex(
  repoDir: string,
  adoptions: AdoptedUntrackedFile[],
): void {
  if (adoptions.length === 0) {
    return
  }
  landGit(
    repoDir,
    ['update-index', '-z', '--index-info'],
    adoptions.map(file => `${file.mode} ${file.oid}\t${file.file}\0`).join(''),
  )
}

function removeAdoptedIndexEntries(
  repoDir: string,
  adoptions: AdoptedUntrackedFile[],
): void {
  const removable = adoptions.filter(adoption => {
    try {
      const current = landFileEntry(repoDir, ':', adoption.file)
      return current.mode === adoption.mode && current.oid === adoption.oid
    } catch {
      return false
    }
  })
  if (removable.length === 0) {
    return
  }
  const zeroOid = '0'.repeat(removable[0]!.oid.length)
  landGit(
    repoDir,
    ['update-index', '-z', '--index-info'],
    removable.map(file => `0 ${zeroOid}\t${file.file}\0`).join(''),
  )
}

function landSnapshot(repoDir: string): string {
  return landGit(repoDir, ['ls-files', '--stage', '-z']).toString()
}

function discoverUntrackedAdoptions(
  repoDir: string,
  head: string,
  tip: string,
  snapshot: string,
): AdoptedUntrackedFile[] {
  const additions = landGit(repoDir, [
    'diff',
    '--no-renames',
    '--diff-filter=A',
    '--name-only',
    '-z',
    head,
    tip,
  ])
    .toString()
    .split('\0')
    .filter(Boolean)
  const indexed = new Set(
    snapshot
      .split('\0')
      .filter(Boolean)
      .map(entry => entry.slice(entry.indexOf('\t') + 1)),
  )
  const untracked = new Set(
    landGit(repoDir, ['ls-files', '--others', '--exclude-standard', '-z'])
      .toString()
      .split('\0')
      .filter(Boolean),
  )
  const adoptions: AdoptedUntrackedFile[] = []
  for (let i = 0, { length } = additions; i < length; i += 1) {
    const file = additions[i]!
    if (!untracked.has(file) || indexed.has(file)) {
      continue
    }
    const output = landGit(repoDir, [
      'ls-tree',
      '-z',
      tip,
      '--',
      file,
    ]).toString()
    // Tree entries carry mode, blob type, object ID, and a NUL-terminated path.
    const match = /^(100644|100755) blob ([a-f0-9]+)\t[^\0]+\0$/.exec(output)
    if (!match) {
      throw new Error(
        `Cannot adopt ${file} while landing in ${repoDir}. Expected a regular target file.`,
      )
    }
    const mode = match[1]!
    const oid = match[2]!
    const absolute = path.join(repoDir, file)
    const stat = lstatSync(absolute)
    const localMode = stat.mode & 0o111 ? '100755' : '100644'
    if (!stat.isFile() || localMode !== mode) {
      throw new Error(
        `Cannot adopt ${file} while landing in ${repoDir}. Local file type or mode differs from the target.`,
      )
    }
    const worktree = readFileSync(absolute)
    const target = landGit(repoDir, ['cat-file', 'blob', oid])
    if (!worktree.equals(target)) {
      throw new Error(
        `Cannot adopt ${file} while landing in ${repoDir}. Local bytes differ from the target.`,
      )
    }
    adoptions.push({ file, mode, oid, worktree })
  }
  return adoptions
}

function verifyUntrackedAdoptions(
  repoDir: string,
  adoptions: AdoptedUntrackedFile[],
): boolean {
  return adoptions.every(adoption => {
    const absolute = path.join(repoDir, adoption.file)
    const stat = lstatSync(absolute)
    const mode = stat.mode & 0o111 ? '100755' : '100644'
    return (
      stat.isFile() &&
      mode === adoption.mode &&
      readFileSync(absolute).equals(adoption.worktree)
    )
  })
}

function applyLandEdits(
  repoDir: string,
  tip: string,
  head: string,
  snapshot: string,
  edits: PreservedEdit[],
  adoptions: AdoptedUntrackedFile[],
  guard: FastForwardGuard,
): void {
  assertFastForwardGuard(repoDir, guard)
  if (
    landGit(repoDir, ['rev-parse', 'HEAD']).toString().trim() !== head ||
    landSnapshot(repoDir) !== snapshot ||
    edits.some(
      edit =>
        !readFileSync(path.join(repoDir, edit.file)).equals(edit.worktree),
    ) ||
    !verifyUntrackedAdoptions(repoDir, adoptions)
  ) {
    throw new Error(
      `Checkout changed while preparing a landing in ${repoDir}. Retry against the current edits.`,
    )
  }
  let landed = false
  try {
    for (let i = 0, { length } = edits; i < length; i += 1) {
      const edit = edits[i]!
      writeThroughMirrorLock(path.join(repoDir, edit.file), edit.mergedWorktree)
    }
    // Git preserves a dirty file when its index entry already matches the incoming tree.
    updateLandIndex(repoDir, edits, 'targetOid')
    updateAdoptedIndex(repoDir, adoptions)
    landGit(repoDir, ['merge', '--ff-only', tip])
    landed = true
    if (
      edits.some(
        edit => landFileEntry(repoDir, ':', edit.file).oid !== edit.targetOid,
      )
    ) {
      throw new Error(
        `The index changed during landing in ${repoDir}. Preserve the recovery data before restoring staged edits.`,
      )
    }
    updateLandIndex(repoDir, edits, 'mergedIndexOid')
    if (!verifyUntrackedAdoptions(repoDir, adoptions)) {
      throw new Error(
        `Adopted files changed during landing in ${repoDir}. Check the recovery data before continuing.`,
      )
    }
    if (
      adoptions.some(adoption => {
        const current = landFileEntry(repoDir, ':', adoption.file)
        return current.mode !== adoption.mode || current.oid !== adoption.oid
      })
    ) {
      throw new Error(
        `Adopted index entries changed during landing in ${repoDir}. Check the recovery data before continuing.`,
      )
    }
    if (
      edits.some(
        edit =>
          landFileEntry(repoDir, ':', edit.file).oid !== edit.mergedIndexOid ||
          !readFileSync(path.join(repoDir, edit.file)).equals(
            edit.mergedWorktree,
          ),
      )
    ) {
      throw new Error(
        `Preserved edits changed during landing in ${repoDir}. Check the recovery data before continuing.`,
      )
    }
  } catch (error) {
    if (
      !landed &&
      landGit(repoDir, ['rev-parse', 'HEAD']).toString().trim() === head
    ) {
      if (
        edits.some(edit => {
          const current = readFileSync(path.join(repoDir, edit.file))
          return (
            !current.equals(edit.worktree) &&
            !current.equals(edit.mergedWorktree)
          )
        })
      ) {
        throw new Error(
          `Files changed during landing in ${repoDir}. Preserve the recovery data before restoring edits.`,
          { cause: error },
        )
      }
      updateLandIndex(repoDir, edits, 'indexOid')
      removeAdoptedIndexEntries(repoDir, adoptions)
      for (let i = 0, { length } = edits; i < length; i += 1) {
        const edit = edits[i]!
        writeThroughMirrorLock(path.join(repoDir, edit.file), edit.worktree)
      }
    }
    throw error
  }
}

export async function fastForwardPreservingEdits(
  repoDir: string,
  tip: string,
  guard: FastForwardGuard = {},
): Promise<void> {
  const release = await acquireGitMutex(repoDir, { timeoutMs: 1000 })
  if (!release) {
    throw new Error(
      `Another landing owns ${repoDir}. Retry after it completes.`,
    )
  }
  let scratch: string | undefined
  let preserveBackup = false
  try {
    assertFastForwardGuard(repoDir, guard)
    const scratchDir = mkdtempSync(path.join(os.tmpdir(), 'keel-land-edits-'))
    scratch = scratchDir
    const head = landGit(repoDir, ['rev-parse', 'HEAD']).toString().trim()
    landGit(repoDir, ['merge-base', '--is-ancestor', head, tip])
    const snapshot = landSnapshot(repoDir)
    const incoming = new Set(
      landGit(repoDir, ['diff', '--name-only', '-z', head, tip])
        .toString()
        .split('\0')
        .filter(Boolean),
    )
    const stagedDifference = new Set(
      landGit(repoDir, ['diff', '--cached', '--name-only', '-z', tip])
        .toString()
        .split('\0')
        .filter(Boolean),
    )
    const dirty = new Set([
      ...landGit(repoDir, ['diff', '--name-only', '-z']).toString().split('\0'),
      ...landGit(repoDir, ['diff', '--cached', '--name-only', '-z'])
        .toString()
        .split('\0'),
    ])
    const edits = [...dirty]
      .filter(file => incoming.has(file) && stagedDifference.has(file))
      .map(file => prepareLandEdit(repoDir, scratchDir, head, tip, file))
    const adoptions = discoverUntrackedAdoptions(repoDir, head, tip, snapshot)
    writeFileSync(
      path.join(scratchDir, 'edits.json'),
      JSON.stringify({ repoDir, head, tip, edits, adoptions }),
    )
    preserveBackup = true
    applyLandEdits(repoDir, tip, head, snapshot, edits, adoptions, guard)
    preserveBackup = false
  } catch (error) {
    if (preserveBackup) {
      throw new Error(
        `Landing stopped in ${repoDir}. Edit recovery data: ${scratch}. Resolve the failure before retrying.`,
        { cause: error },
      )
    }
    throw error
  } finally {
    try {
      if (scratch && !preserveBackup) {
        safeDeleteSync(scratch)
      }
    } finally {
      await release()
    }
  }
}
