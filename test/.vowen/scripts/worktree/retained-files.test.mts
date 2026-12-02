import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { REPO_ROOT } from '../../../../.vowen/scripts/paths.mts'
import {
  fileMatchesBlob,
  hasNoFilterAttribute,
  inspectAll,
  inspectRetainedFiles,
  parseUntrackedStatus,
  readCommit,
  retainedFileProofsMatch,
  stateStillSafeBeforeUnlink,
  untrackedMatchesExpected,
} from '../../../../.vowen/scripts/worktree/retained-files.mts'
import type {
  RetainedFileConfig,
  RetainedFileProof,
} from '../../../../.vowen/scripts/worktree/retained-files.mts'
import type { WorktreeCommand } from '../../../../.vowen/scripts/worktree/safety.mts'

const HEAD_OID = 'a'.repeat(40)
const RETAINED_OID = 'b'.repeat(40)
const BLOB_OID = 'c'.repeat(40)
const SHA256_OID = 'd'.repeat(64)

function createTempDir(t: test.TestContext): string {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-retained-')),
  )
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

function makeConfig(
  candidatePath: string,
  run: WorktreeCommand,
  overrides: Partial<RetainedFileConfig> = {},
): RetainedFileConfig {
  return {
    candidatePath,
    deadline: Date.now() + 60_000,
    paths: ['a.txt'],
    repoRoot: path.dirname(candidatePath),
    retainedRef: 'refs/heads/main',
    run,
    ...overrides,
  }
}

function porcelainEntry(fields: {
  branch?: string | undefined
  head: string
  locked?: boolean
  path: string
  prunable?: boolean
}): string {
  const lines = [`worktree ${fields.path}`, `HEAD ${fields.head}`]
  if (fields.branch) {
    lines.push(`branch ${fields.branch}`)
  }
  if (fields.locked) {
    lines.push('locked')
  }
  if (fields.prunable) {
    lines.push('prunable gitdir file points to non-existent location')
  }
  return `${lines.join('\0')}\0\0`
}

test('parseUntrackedStatus parses untracked-only NUL porcelain output', () => {
  assert.deepEqual(parseUntrackedStatus(''), new Set())
  assert.deepEqual(
    parseUntrackedStatus('?? a.txt\0?? dir/b.txt\0'),
    new Set(['a.txt', 'dir/b.txt']),
  )
  assert.equal(parseUntrackedStatus(' M a.txt\0'), undefined)
  assert.equal(parseUntrackedStatus('?? \0'), undefined)
})

test('readCommit validates refs, OIDs, expectedHead, and deadlines', async () => {
  const okRun: WorktreeCommand = async args => {
    if (args[2] === 'HEAD^{commit}') {
      return { code: 0, stderr: '', stdout: `${HEAD_OID}\n` }
    }
    return { code: 0, stderr: '', stdout: `${SHA256_OID}\n` }
  }

  assert.deepEqual(await readCommit(makeConfig('/tmp/wt', okRun)), {
    head: HEAD_OID,
    retainedCommit: SHA256_OID,
  })
  assert.deepEqual(
    await readCommit(makeConfig('/tmp/wt', okRun, { expectedHead: HEAD_OID })),
    {
      head: HEAD_OID,
      retainedCommit: SHA256_OID,
    },
  )

  // Invalid retainedRef formats.
  assert.equal(
    await readCommit(makeConfig('/tmp/wt', okRun, { retainedRef: 'main' })),
    undefined,
  )
  assert.equal(
    await readCommit(
      makeConfig('/tmp/wt', okRun, { retainedRef: 'refs/heads/a..b' }),
    ),
    undefined,
  )

  // Non-zero codes, invalid OIDs, expectedHead mismatch, expired deadline.
  assert.equal(
    await readCommit(
      makeConfig('/tmp/wt', async args =>
        args[2] === 'HEAD^{commit}'
          ? { code: 1, stderr: 'bad', stdout: '' }
          : { code: 0, stderr: '', stdout: `${RETAINED_OID}\n` },
      ),
    ),
    undefined,
  )
  assert.equal(
    await readCommit(
      makeConfig('/tmp/wt', async args =>
        args[2] === 'HEAD^{commit}'
          ? { code: 0, stderr: '', stdout: `${HEAD_OID}\n` }
          : { code: 1, stderr: 'bad', stdout: '' },
      ),
    ),
    undefined,
  )
  assert.equal(
    await readCommit(
      makeConfig('/tmp/wt', async () => ({
        code: 0,
        stderr: '',
        stdout: 'not-an-oid\n',
      })),
    ),
    undefined,
  )
  assert.equal(
    await readCommit(
      makeConfig('/tmp/wt', okRun, { expectedHead: 'f'.repeat(40) }),
    ),
    undefined,
  )
  assert.equal(
    await readCommit(
      makeConfig('/tmp/wt', okRun, { deadline: Date.now() - 1 }),
    ),
    undefined,
  )
})

test('fileMatchesBlob checks hash-object output and deadline', async () => {
  const matchRun: WorktreeCommand = async () => ({
    code: 0,
    stderr: '',
    stdout: `${BLOB_OID}\n`,
  })
  assert.equal(
    await fileMatchesBlob(makeConfig('/tmp/wt', matchRun), 'a.txt', BLOB_OID),
    true,
  )
  assert.equal(
    await fileMatchesBlob(
      makeConfig('/tmp/wt', matchRun),
      'a.txt',
      '0'.repeat(40),
    ),
    false,
  )
  assert.equal(
    await fileMatchesBlob(
      makeConfig('/tmp/wt', async () => ({
        code: 1,
        stderr: '',
        stdout: `${BLOB_OID}\n`,
      })),
      'a.txt',
      BLOB_OID,
    ),
    false,
  )
  assert.equal(
    await fileMatchesBlob(
      makeConfig('/tmp/wt', async () => ({
        code: 0,
        stderr: '',
        stdout: 'bad\n',
      })),
      'a.txt',
      BLOB_OID,
    ),
    false,
  )
  assert.equal(
    await fileMatchesBlob(
      makeConfig('/tmp/wt', matchRun, { deadline: Date.now() - 1 }),
      'a.txt',
      BLOB_OID,
    ),
    false,
  )
})

test('hasNoFilterAttribute checks git check-attr output and deadline', async () => {
  for (const state of ['unset', 'unspecified']) {
    assert.equal(
      await hasNoFilterAttribute(
        makeConfig('/tmp/wt', async () => ({
          code: 0,
          stderr: '',
          stdout: `a.txt\0filter\0${state}\0`,
        })),
        'a.txt',
      ),
      true,
    )
  }
  assert.equal(
    await hasNoFilterAttribute(
      makeConfig('/tmp/wt', async () => ({
        code: 0,
        stderr: '',
        stdout: 'a.txt\0filter\0set\0',
      })),
      'a.txt',
    ),
    false,
  )
  assert.equal(
    await hasNoFilterAttribute(
      makeConfig('/tmp/wt', async () => ({
        code: 0,
        stderr: '',
        stdout: 'a.txt\0filter',
      })),
      'a.txt',
    ),
    false,
  )
  assert.equal(
    await hasNoFilterAttribute(
      makeConfig('/tmp/wt', async () => ({
        code: 1,
        stderr: '',
        stdout: 'a.txt\0filter\0unset\0',
      })),
      'a.txt',
    ),
    false,
  )
  assert.equal(
    await hasNoFilterAttribute(
      makeConfig(
        '/tmp/wt',
        async () => ({
          code: 0,
          stderr: '',
          stdout: 'a.txt\0filter\0unset\0',
        }),
        { deadline: Date.now() - 1 },
      ),
      'a.txt',
    ),
    false,
  )
})

test('untrackedMatchesExpected compares sets strictly', () => {
  assert.equal(untrackedMatchesExpected(undefined, new Set()), false)
  assert.equal(
    untrackedMatchesExpected(new Set(['a.txt']), new Set(['a.txt', 'b.txt'])),
    false,
  )
  assert.equal(
    untrackedMatchesExpected(new Set(['a.txt']), new Set(['b.txt'])),
    false,
  )
  assert.equal(
    untrackedMatchesExpected(
      new Set(['a.txt', 'b.txt']),
      new Set(['b.txt', 'a.txt']),
    ),
    true,
  )
})

test('inspectAll and inspectRetainedFiles validate paths, tree entries, modes, blobs, and TOCTOU', async t => {
  const dir = createTempDir(t)
  const repoRoot = path.join(dir, 'repo')
  const candidatePath = path.join(dir, 'candidate')
  mkdirSync(repoRoot)
  mkdirSync(candidatePath)

  const fileA = path.join(candidatePath, 'a.txt')
  const scriptB = path.join(candidatePath, 'run.sh')
  writeFileSync(fileA, 'alpha\n')
  writeFileSync(scriptB, '#!/bin/sh\n')
  chmodSync(scriptB, 0o755)

  const okRun: WorktreeCommand = async args => {
    if (args[2] === 'HEAD^{commit}') {
      return { code: 0, stderr: '', stdout: `${HEAD_OID}\n` }
    }
    if (args[2] === '--quiet') {
      return { code: 0, stderr: '', stdout: `${RETAINED_OID}\n` }
    }
    if (args[0] === 'status') {
      return { code: 0, stderr: '', stdout: '?? a.txt\0?? run.sh\0' }
    }
    if (args[1] === 'ls-tree') {
      const target = args[6]
      if (target === 'a.txt') {
        return {
          code: 0,
          stderr: '',
          stdout: `100644 blob ${BLOB_OID}\ta.txt\0`,
        }
      }
      if (target === 'run.sh') {
        return {
          code: 0,
          stderr: '',
          stdout: `100755 blob ${BLOB_OID}\trun.sh\0`,
        }
      }
      return {
        code: 0,
        stderr: '',
        stdout: `100644 blob ${BLOB_OID}\tmissing.txt\0`,
      }
    }
    if (args[0] === 'hash-object') {
      return { code: 0, stderr: '', stdout: `${BLOB_OID}\n` }
    }
    if (args[1] === 'check-attr') {
      return { code: 0, stderr: '', stdout: `${args[5]}\0filter\0unset\0` }
    }
    return { code: 1, stderr: 'unexpected', stdout: '' }
  }

  // Happy path with present regular, present executable, and missing files.
  const inspection = await inspectRetainedFiles(
    makeConfig(candidatePath, okRun, {
      paths: ['a.txt', 'run.sh', 'missing.txt'],
      repoRoot,
    }),
  )
  assert.ok(inspection.proof)
  assert.equal(inspection.proof.paths.length, 3)
  assert.equal(inspection.proof.paths[0]?.present, true)
  assert.ok(inspection.proof.paths[0]?.identity)
  assert.equal(inspection.proof.paths[1]?.mode, '100755')
  assert.equal(inspection.proof.paths[2]?.present, false)
  assert.equal(inspection.proof.paths[2]?.identity, undefined)

  // Invalid and empty paths.
  assert.match(
    (
      await inspectAll(
        makeConfig(candidatePath, okRun, { paths: ['../bad'], repoRoot }),
      )
    ).reason ?? '',
    /invalid retained-file path/,
  )
  assert.equal(
    (
      await inspectAll(
        makeConfig(candidatePath, okRun, { paths: [], repoRoot }),
      )
    ).reason,
    'no retained-file paths were selected',
  )

  // Commit pinning failure.
  assert.equal(
    (
      await inspectAll(
        makeConfig(candidatePath, okRun, {
          repoRoot,
          retainedRef: 'bad-ref',
        }),
      )
    ).reason,
    'worktree HEAD or retained branch could not be pinned',
  )

  // Non-directory candidate path.
  const regularFileCandidate = path.join(dir, 'not-a-dir')
  writeFileSync(regularFileCandidate, 'x')
  assert.equal(
    (await inspectAll(makeConfig(regularFileCandidate, okRun, { repoRoot })))
      .reason,
    'candidate worktree path is not a regular directory',
  )

  // Dirty status / unselected untracked / status error.
  for (const statusOut of [
    { code: 1, stderr: '', stdout: '' },
    { code: 0, stderr: '', stdout: ' M a.txt\0' },
    { code: 0, stderr: '', stdout: '?? a.txt\0?? extra.txt\0' },
  ]) {
    assert.equal(
      (
        await inspectAll(
          makeConfig(
            candidatePath,
            async (args, cwd) =>
              args[0] === 'status' ? statusOut : okRun(args, cwd),
            { paths: ['a.txt', 'run.sh'], repoRoot },
          ),
        )
      ).reason,
      'tracked dirt or unselected untracked content is present',
    )
  }

  // Mismatch between status untracked set and present snapshots.
  assert.equal(
    (
      await inspectAll(
        makeConfig(
          candidatePath,
          async (args, cwd) =>
            args[0] === 'status'
              ? { code: 0, stderr: '', stdout: '?? missing.txt\0' }
              : okRun(args, cwd),
          { paths: ['missing.txt'], repoRoot },
        ),
      )
    ).reason,
    'tracked dirt or unselected untracked content is present',
  )

  // Tree entry failure variants.
  const badLsTreePayloads = [
    { code: 1, stderr: '', stdout: '' },
    { code: 0, stderr: '', stdout: '' },
    {
      code: 0,
      stderr: '',
      stdout: `100644 blob ${BLOB_OID}\ta.txt\x00100644 blob ${BLOB_OID}\tb.txt\0`,
    },
    { code: 0, stderr: '', stdout: `100644 blob ${BLOB_OID} a.txt\0` },
    { code: 0, stderr: '', stdout: `100644 blob ${BLOB_OID}\tother.txt\0` },
    { code: 0, stderr: '', stdout: `120000 blob ${BLOB_OID}\ta.txt\0` },
    { code: 0, stderr: '', stdout: `100644 tree ${BLOB_OID}\ta.txt\0` },
    { code: 0, stderr: '', stdout: '100644 blob invalid\ta.txt\0' },
    {
      code: 0,
      stderr: '',
      stdout: `100755 blob ${BLOB_OID}\ta.txt\0`,
    },
  ]
  for (const payload of badLsTreePayloads) {
    assert.equal(
      (
        await inspectAll(
          makeConfig(
            candidatePath,
            async (args, cwd) => {
              if (args[0] === 'status') {
                return { code: 0, stderr: '', stdout: '?? a.txt\0' }
              }
              if (args[1] === 'ls-tree') {
                return payload
              }
              return okRun(args, cwd)
            },
            { paths: ['a.txt'], repoRoot },
          ),
        )
      ).reason,
      'retained-file proof failed: a.txt',
    )
  }

  // Deadline expiring mid-inspection (during ls-tree).
  const expiringConfig = makeConfig(
    candidatePath,
    async (args, cwd) => {
      if (args[0] === 'status') {
        return { code: 0, stderr: '', stdout: '?? a.txt\0' }
      }
      if (args[1] === 'ls-tree') {
        ;(expiringConfig as { deadline: number }).deadline = Date.now() - 1
      }
      return okRun(args, cwd)
    },
    { paths: ['a.txt'], repoRoot },
  )
  assert.equal(
    (await inspectAll(expiringConfig)).reason,
    'retained-file proof failed: a.txt',
  )

  // Symlink path fails verifyRetainedPathComponents.
  const sym = path.join(candidatePath, 'sym.txt')
  symlinkSync(fileA, sym)
  assert.equal(
    (
      await inspectAll(
        makeConfig(
          candidatePath,
          async (args, cwd) => {
            if (args[0] === 'status') {
              return { code: 0, stderr: '', stdout: '?? sym.txt\0' }
            }
            if (args[1] === 'ls-tree') {
              return {
                code: 0,
                stderr: '',
                stdout: `100644 blob ${BLOB_OID}\tsym.txt\0`,
              }
            }
            return okRun(args, cwd)
          },
          { paths: ['sym.txt'], repoRoot },
        ),
      )
    ).reason,
    'retained-file proof failed: sym.txt',
  )
  unlinkSync(sym)

  // fileMatchesBlob failure.
  assert.equal(
    (
      await inspectAll(
        makeConfig(
          candidatePath,
          async (args, cwd) => {
            if (args[0] === 'status') {
              return { code: 0, stderr: '', stdout: '?? a.txt\0' }
            }
            if (args[0] === 'hash-object') {
              return { code: 0, stderr: '', stdout: `${'0'.repeat(40)}\n` }
            }
            return okRun(args, cwd)
          },
          { paths: ['a.txt'], repoRoot },
        ),
      )
    ).reason,
    'retained-file proof failed: a.txt',
  )

  // hasNoFilterAttribute failure.
  assert.equal(
    (
      await inspectAll(
        makeConfig(
          candidatePath,
          async (args, cwd) => {
            if (args[0] === 'status') {
              return { code: 0, stderr: '', stdout: '?? a.txt\0' }
            }
            if (args[1] === 'check-attr') {
              return {
                code: 0,
                stderr: '',
                stdout: 'a.txt\0filter\0custom\0',
              }
            }
            return okRun(args, cwd)
          },
          { paths: ['a.txt'], repoRoot },
        ),
      )
    ).reason,
    'retained-file proof failed: a.txt',
  )

  // TOCTOU: file modified between initial verify and post-hash check.
  const toctouFile = path.join(candidatePath, 'toctou.txt')
  writeFileSync(toctouFile, 'before')
  assert.equal(
    (
      await inspectAll(
        makeConfig(
          candidatePath,
          async (args, cwd) => {
            if (args[0] === 'status') {
              return { code: 0, stderr: '', stdout: '?? toctou.txt\0' }
            }
            if (args[1] === 'ls-tree') {
              return {
                code: 0,
                stderr: '',
                stdout: `100644 blob ${BLOB_OID}\ttoctou.txt\0`,
              }
            }
            if (args[0] === 'hash-object') {
              writeFileSync(toctouFile, 'after-changed-size')
            }
            return okRun(args, cwd)
          },
          { paths: ['toctou.txt'], repoRoot },
        ),
      )
    ).reason,
    'retained-file proof failed: toctou.txt',
  )
})

test('retainedFileProofsMatch checks candidate, commit, ref, and snapshot equality', () => {
  const id1 = {
    device: 1n,
    inode: 2n,
    mode: 0o644,
    modified: 10n,
    size: 5n,
  }
  const id2 = { ...id1, size: 6n }
  const dirId = { ...id1, mode: 0o755 }
  const proof: RetainedFileProof = {
    candidateIdentity: dirId,
    head: HEAD_OID,
    paths: [
      {
        identity: id1,
        mode: '100644',
        objectId: BLOB_OID,
        path: 'a.txt',
        present: true,
      },
      {
        mode: '100644',
        objectId: BLOB_OID,
        path: 'missing.txt',
        present: false,
      },
    ],
    retainedCommit: RETAINED_OID,
    retainedRef: 'refs/heads/main',
  }

  assert.equal(
    retainedFileProofsMatch(proof, {
      ...proof,
      candidateIdentity: { ...dirId },
      paths: [
        { ...proof.paths[0]!, identity: { ...id1 } },
        { ...proof.paths[1]! },
      ],
    }),
    true,
  )
  assert.equal(
    retainedFileProofsMatch(proof, {
      ...proof,
      candidateIdentity: { ...dirId, inode: 99n },
    }),
    false,
  )
  assert.equal(
    retainedFileProofsMatch(proof, { ...proof, head: '0'.repeat(40) }),
    false,
  )
  assert.equal(
    retainedFileProofsMatch(proof, {
      ...proof,
      retainedCommit: '0'.repeat(40),
    }),
    false,
  )
  assert.equal(
    retainedFileProofsMatch(proof, {
      ...proof,
      retainedRef: 'refs/heads/other',
    }),
    false,
  )
  assert.equal(
    retainedFileProofsMatch(proof, { ...proof, paths: [proof.paths[0]!] }),
    false,
  )
  assert.equal(
    retainedFileProofsMatch(proof, {
      ...proof,
      paths: [{ ...proof.paths[0]!, path: 'other.txt' }, proof.paths[1]!],
    }),
    false,
  )
  assert.equal(
    retainedFileProofsMatch(proof, {
      ...proof,
      paths: [{ ...proof.paths[0]!, mode: '100755' }, proof.paths[1]!],
    }),
    false,
  )
  assert.equal(
    retainedFileProofsMatch(proof, {
      ...proof,
      paths: [
        { ...proof.paths[0]!, objectId: '0'.repeat(40) },
        proof.paths[1]!,
      ],
    }),
    false,
  )
  assert.equal(
    retainedFileProofsMatch(proof, {
      ...proof,
      paths: [{ ...proof.paths[0]!, present: false }, proof.paths[1]!],
    }),
    false,
  )
  assert.equal(
    retainedFileProofsMatch(proof, {
      ...proof,
      paths: [{ ...proof.paths[0]!, identity: undefined }, proof.paths[1]!],
    }),
    false,
  )
  assert.equal(
    retainedFileProofsMatch(proof, {
      ...proof,
      paths: [proof.paths[0]!, { ...proof.paths[1]!, identity: id1 }],
    }),
    false,
  )
  assert.equal(
    retainedFileProofsMatch(proof, {
      ...proof,
      paths: [{ ...proof.paths[0]!, identity: id2 }, proof.paths[1]!],
    }),
    false,
  )
})

test('stateStillSafeBeforeUnlink enforces worktree protection and consistency checks', async t => {
  const dir = createTempDir(t)
  const mainPath = path.join(dir, 'main')
  const candidatePath = path.join(dir, 'wt')
  mkdirSync(mainPath)
  mkdirSync(candidatePath)

  const proof: RetainedFileProof = {
    candidateIdentity: {
      device: 1n,
      inode: 2n,
      mode: 0o755,
      modified: 1n,
      size: 0n,
    },
    head: HEAD_OID,
    paths: [],
    retainedCommit: RETAINED_OID,
    retainedRef: 'refs/heads/main',
  }

  const defaultWorktrees = [
    porcelainEntry({
      branch: 'refs/heads/main',
      head: RETAINED_OID,
      path: mainPath,
    }),
    porcelainEntry({
      branch: 'refs/heads/feat',
      head: HEAD_OID,
      path: candidatePath,
    }),
  ].join('')

  const makeRun = (overrides?: {
    containedCode?: number
    headOid?: string
    retainedOid?: string
    statusCode?: number
    statusStdout?: string
    worktreesCode?: number
    worktreesStdout?: string
  }): WorktreeCommand => {
    const responses: Record<
      string,
      { code: number; stderr: string; stdout: string }
    > = {
      'merge-base': {
        code: overrides?.containedCode ?? 0,
        stderr: '',
        stdout: '',
      },
      status: {
        code: overrides?.statusCode ?? 0,
        stderr: '',
        stdout: overrides?.statusStdout ?? '?? a.txt\0',
      },
      worktree: {
        code: overrides?.worktreesCode ?? 0,
        stderr: '',
        stdout: overrides?.worktreesStdout ?? defaultWorktrees,
      },
    }
    const headStdout = `${overrides?.headOid ?? HEAD_OID}\n`
    const retainedStdout = `${overrides?.retainedOid ?? RETAINED_OID}\n`
    return async args => {
      if (args[2] === 'HEAD^{commit}') {
        return { code: 0, stderr: '', stdout: headStdout }
      }
      if (args[2] === '--quiet') {
        return { code: 0, stderr: '', stdout: retainedStdout }
      }
      return responses[args[0] ?? ''] ?? { code: 1, stderr: '', stdout: '' }
    }
  }

  assert.equal(
    await stateStillSafeBeforeUnlink(
      makeConfig(candidatePath, makeRun(), { repoRoot: mainPath }),
      proof,
      new Set(['a.txt']),
    ),
    true,
  )

  const unsafeCases: Array<{
    candidateOverride?: string
    deadlineOverride?: number
    expected?: Set<string>
    run: WorktreeCommand
  }> = [
    { run: makeRun({ headOid: '0'.repeat(40) }) },
    { run: makeRun({ retainedOid: '0'.repeat(40) }) },
    { run: makeRun({ statusCode: 1 }) },
    { expected: new Set(['other.txt']), run: makeRun() },
    { run: makeRun({ worktreesCode: 1 }) },
    {
      run: makeRun({
        worktreesStdout: porcelainEntry({ head: RETAINED_OID, path: mainPath }),
      }),
    },
    {
      run: makeRun({
        worktreesStdout: [
          porcelainEntry({ head: RETAINED_OID, path: mainPath }),
          porcelainEntry({ head: '0'.repeat(40), path: candidatePath }),
        ].join(''),
      }),
    },
    {
      run: makeRun({
        worktreesStdout: [
          porcelainEntry({ head: RETAINED_OID, path: mainPath }),
          porcelainEntry({
            branch: 'refs/heads/feat',
            head: HEAD_OID,
            locked: true,
            path: candidatePath,
          }),
        ].join(''),
      }),
    },
    {
      run: makeRun({
        worktreesStdout: [
          porcelainEntry({ head: RETAINED_OID, path: mainPath }),
          porcelainEntry({
            branch: 'refs/heads/feat',
            head: HEAD_OID,
            path: candidatePath,
            prunable: true,
          }),
        ].join(''),
      }),
    },
    {
      candidateOverride: mainPath,
      run: makeRun({
        worktreesStdout: porcelainEntry({
          branch: 'refs/heads/feat',
          head: HEAD_OID,
          path: mainPath,
        }),
      }),
    },
    {
      run: makeRun({
        worktreesStdout: [
          porcelainEntry({ head: RETAINED_OID, path: mainPath }),
          porcelainEntry({
            branch: 'refs/heads/main',
            head: HEAD_OID,
            path: candidatePath,
          }),
        ].join(''),
      }),
    },
    {
      candidateOverride: REPO_ROOT,
      run: makeRun({
        worktreesStdout: [
          porcelainEntry({ head: RETAINED_OID, path: mainPath }),
          porcelainEntry({
            branch: 'refs/heads/feat',
            head: HEAD_OID,
            path: REPO_ROOT,
          }),
        ].join(''),
      }),
    },
    {
      candidateOverride: path.dirname(REPO_ROOT),
      run: makeRun({
        worktreesStdout: [
          porcelainEntry({ head: RETAINED_OID, path: mainPath }),
          porcelainEntry({
            branch: 'refs/heads/feat',
            head: HEAD_OID,
            path: path.dirname(REPO_ROOT),
          }),
        ].join(''),
      }),
    },
    { run: makeRun({ containedCode: 1 }) },
    { deadlineOverride: Date.now() - 1, run: makeRun() },
  ]

  for (const testCase of unsafeCases) {
    assert.equal(
      await stateStillSafeBeforeUnlink(
        makeConfig(testCase.candidateOverride ?? candidatePath, testCase.run, {
          ...(testCase.deadlineOverride !== undefined
            ? { deadline: testCase.deadlineOverride }
            : {}),
          repoRoot: mainPath,
        }),
        proof,
        testCase.expected ?? new Set(['a.txt']),
      ),
      false,
    )
  }
})
