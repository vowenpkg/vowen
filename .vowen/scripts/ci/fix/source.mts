import { readCiFixSnapshot } from './snapshot.mts'
import type { CiFixSnapshot } from './snapshot.mts'

interface CiFixSourceDeps {
  readonly run: (
    command: string,
    args: readonly string[],
  ) => Promise<{ readonly code: number; readonly stdout: string }>
}

export async function assertCiFixSource(
  config: { readonly branch: string },
  deps: CiFixSourceDeps,
): Promise<string> {
  const parent = await deps.run('git', ['rev-parse', 'HEAD'])
  const staged = await deps.run('git', [
    'diff',
    '--cached',
    '--name-only',
    '-z',
  ])
  const remote = await deps.run('git', [
    'ls-remote',
    '--heads',
    'origin',
    `refs/heads/${config.branch}`,
  ])
  const parentSha = parent.stdout.trim()
  if (
    parent.code !== 0 ||
    staged.code !== 0 ||
    staged.stdout !== '' ||
    remote.code !== 0 ||
    remote.stdout.split(/\s/u)[0] !== parentSha
  ) {
    throw new Error(
      `CI delivery blocked. Where: origin/${config.branch}. Saw: source moved or could not be read; wanted exact parent ${parentSha || 'unknown'}. Fix: restart from the current remote branch.`,
    )
  }
  return parentSha
}

export async function assertPendingCiFixRemote(
  config: { readonly repo: string },
  pending: { readonly destination: string; readonly pushedSha: string },
  deps: CiFixSourceDeps,
): Promise<void> {
  const remote = await deps.run('git', [
    'ls-remote',
    '--heads',
    'origin',
    `refs/heads/${pending.destination}`,
  ])
  if (
    remote.code !== 0 ||
    remote.stdout.split(/\s/u)[0] !== pending.pushedSha
  ) {
    throw new Error(
      `CI delivery blocked. Where: origin/${pending.destination}. Saw: a moved or missing published SHA; wanted ${pending.pushedSha} for ${config.repo}. Fix: preserve the receipt and restart delivery from the current remote state.`,
    )
  }
}

export async function stageCiFixSnapshot(
  snapshot: CiFixSnapshot,
  generatedArtifacts: readonly string[] | undefined,
  verifiedSnapshot: string | undefined,
  deps: CiFixSourceDeps,
): Promise<ReadonlyArray<CiFixSnapshot['entries'][number]>> {
  const staged = await deps.run('git', [
    'add',
    '--all',
    '--',
    ...snapshot.deliverableFiles,
  ])
  const stagedPaths = await deps.run('git', [
    'diff',
    '--cached',
    '--name-only',
    '-z',
  ])
  const actual = stagedPaths.stdout
    .split('\0')
    .filter(Boolean)
    .toSorted()
    .join('\0')
  if (
    staged.code !== 0 ||
    stagedPaths.code !== 0 ||
    actual !== snapshot.deliverableFiles.join('\0')
  ) {
    throw new Error(
      'CI delivery blocked. Where: staged repair. Saw: staged paths differ from the repair delta; wanted only the measured changed paths. Fix: preserve the checkout and inspect concurrent changes.',
    )
  }
  await assertStagedCiFixEntries(snapshot, deps)
  const checked = await readCiFixSnapshot(deps.run, {
    generatedArtifacts,
  })
  if (checked.id !== verifiedSnapshot) {
    throw new Error(
      'CI delivery blocked. Where: staged repair bytes. Saw: the worktree changed during staging; wanted the exact tested snapshot. Fix: preserve concurrent work and restart in an isolated checkout.',
    )
  }
  return snapshot.entries.filter(entry =>
    snapshot.deliverableFiles.includes(entry.path),
  )
}

async function assertStagedCiFixEntries(
  snapshot: CiFixSnapshot,
  deps: CiFixSourceDeps,
): Promise<void> {
  const index = await deps.run('git', [
    'ls-files',
    '--stage',
    '-z',
    '--',
    ...snapshot.deliverableFiles,
  ])
  const entries = readStagedCiFixEntries(index.stdout)
  const expectedEntries = new Map(
    snapshot.entries
      .filter(entry => snapshot.deliverableFiles.includes(entry.path))
      .map(entry => [entry.path, entry]),
  )
  if (
    index.code !== 0 ||
    entries.size !==
      [...expectedEntries.values()].filter(entry => entry.hash !== undefined)
        .length ||
    [...expectedEntries].some(([path, expected]) => {
      const actual = entries.get(path)
      return (
        (expected.hash === undefined && actual !== undefined) ||
        (expected.hash !== undefined &&
          (actual?.hash !== expected.hash || actual.mode !== expected.mode))
      )
    })
  ) {
    throw new Error(
      'CI delivery blocked. Where: staged repair bytes. Saw: index entries differ from the verified repair snapshot; wanted exact tested hashes and modes. Fix: preserve the checkout and restart delivery.',
    )
  }
}

function readStagedCiFixEntries(
  output: string,
): Map<string, { readonly hash: string; readonly mode: string }> {
  const entries = new Map<
    string,
    { readonly hash: string; readonly mode: string }
  >()
  const fields = output.split('\0').filter(Boolean)
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index]!
    // mode, object ID, stage, and tab-separated path from git ls-files --stage.
    const match = /^(\d{6}) (\S+) \d\t(.+)$/u.exec(field)
    if (!match) {
      continue
    }
    entries.set(match[3]!, { hash: match[2]!, mode: match[1]! })
  }
  return entries
}
