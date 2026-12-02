import { lstatSync } from 'node:fs'

export interface CiFixCommandResult {
  readonly code: number
  readonly stdout: string
}

export interface CiFixSnapshot {
  readonly changedFiles: readonly string[]
  readonly deliverableFiles: readonly string[]
  readonly entries: readonly CiFixSnapshotEntry[]
  readonly id: string
  readonly startingHead: string
}

export interface CiFixSnapshotEntry {
  readonly hash?: string | undefined
  readonly mode?: string | undefined
  readonly path: string
}

export interface CiFixSnapshotOptions {
  readonly generatedArtifacts?: readonly string[] | undefined
  readonly readMode?: ((path: string) => string | undefined) | undefined
}

function readWorkingTreeMode(path: string): string | undefined {
  let stat
  try {
    stat = lstatSync(path)
  } catch {
    return undefined
  }
  if (stat.isSymbolicLink()) {
    throw new Error(
      `CI delivery blocked. Where: repaired path ${path}. Saw: a symbolic link; wanted a regular deliverable file. Fix: repair the link through an attended change.`,
    )
  }
  return stat.mode & 0o111 ? '100755' : '100644'
}

export async function readCiFixSnapshot(
  run: (
    command: string,
    args: readonly string[],
  ) => Promise<CiFixCommandResult>,
  options: CiFixSnapshotOptions = {},
): Promise<CiFixSnapshot> {
  const values = { __proto__: null, ...options }
  const {
    0: head,
    1: tracked,
    2: untracked,
  } = await Promise.all([
    run('git', ['rev-parse', 'HEAD']),
    run('git', ['diff', '--name-only', '-z', 'HEAD', '--']),
    run('git', ['ls-files', '--others', '--exclude-standard', '-z']),
  ])
  if (head.code !== 0 || tracked.code !== 0 || untracked.code !== 0) {
    throw new Error(
      'CI delivery failed. Where: repaired paths. Saw: Git could not enumerate the repair delta; wanted an exact path list. Fix: inspect the worktree and retry delivery.',
    )
  }
  const deliverableFiles = [
    ...new Set(
      `${tracked.stdout}${untracked.stdout}`.split('\0').filter(Boolean),
    ),
  ].toSorted()
  const changedFiles = [
    ...new Set([...deliverableFiles, ...(values.generatedArtifacts ?? [])]),
  ].toSorted()
  const generatedArtifacts = new Set(values.generatedArtifacts ?? [])
  const entries = await Promise.all(
    changedFiles.map(async path => {
      const hashed = await run('git', ['hash-object', '--', path])
      if (generatedArtifacts.has(path) && hashed.code !== 0) {
        throw new Error(
          `CI delivery blocked. Where: generated artifact ${path}. Saw: unreadable or missing bytes; wanted the declared output from the verified repair. Fix: regenerate the artifact before delivery.`,
        )
      }
      const mode =
        (values.readMode ?? readWorkingTreeMode)(path) ??
        (hashed.code === 0 ? '100644' : undefined)
      return {
        __proto__: null,
        ...(hashed.code === 0 ? { hash: hashed.stdout.trim() } : {}),
        ...(mode ? { mode } : {}),
        path,
      }
    }),
  )
  const startingHead = head.stdout.trim()
  return {
    __proto__: null,
    changedFiles,
    deliverableFiles,
    entries,
    id: JSON.stringify({ entries, startingHead }),
    startingHead,
  } as CiFixSnapshot
}
