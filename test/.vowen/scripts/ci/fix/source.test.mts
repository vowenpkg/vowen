import assert from 'node:assert/strict'
import test from 'node:test'

import type { CiFixSnapshot } from '../../../../../.vowen/scripts/ci/fix/snapshot.mts'
import {
  assertCiFixSource,
  assertPendingCiFixRemote,
  stageCiFixSnapshot,
} from '../../../../../.vowen/scripts/ci/fix/source.mts'

const HEAD_SHA = '1234567890abcdef1234567890abcdef12345678'
const OTHER_SHA = 'abcdef1234567890abcdef1234567890abcdef12'

test('assertCiFixSource returns parent SHA when clean and matching remote', async () => {
  const sha = await assertCiFixSource(
    { branch: 'main' },
    {
      async run(_command, args) {
        if (args[0] === 'rev-parse') {
          return { code: 0, stdout: `${HEAD_SHA}\n` }
        }
        if (args[0] === 'diff') {
          return { code: 0, stdout: '' }
        }
        if (args[0] === 'ls-remote') {
          return { code: 0, stdout: `${HEAD_SHA}\trefs/heads/main\n` }
        }
        throw new Error(`Unexpected git args: ${args.join(' ')}`)
      },
    },
  )
  assert.equal(sha, HEAD_SHA)
})

test('assertCiFixSource blocks on git failures, staged changes, or moved remote branch', async () => {
  const cases = [
    {
      name: 'rev-parse fails with empty stdout',
      revParse: { code: 1, stdout: '' },
      diff: { code: 0, stdout: '' },
      lsRemote: { code: 0, stdout: '' },
      expected: /wanted exact parent unknown\./,
    },
    {
      name: 'diff fails',
      revParse: { code: 0, stdout: HEAD_SHA },
      diff: { code: 1, stdout: '' },
      lsRemote: { code: 0, stdout: `${HEAD_SHA}\trefs/heads/main\n` },
      expected: new RegExp(`wanted exact parent ${HEAD_SHA}\\.`),
    },
    {
      name: 'staged changes exist',
      revParse: { code: 0, stdout: HEAD_SHA },
      diff: { code: 0, stdout: 'a.txt\0' },
      lsRemote: { code: 0, stdout: `${HEAD_SHA}\trefs/heads/main\n` },
      expected: /source moved or could not be read/,
    },
    {
      name: 'ls-remote fails',
      revParse: { code: 0, stdout: HEAD_SHA },
      diff: { code: 0, stdout: '' },
      lsRemote: { code: 1, stdout: '' },
      expected: /Where: origin\/main/,
    },
    {
      name: 'remote SHA mismatches',
      revParse: { code: 0, stdout: HEAD_SHA },
      diff: { code: 0, stdout: '' },
      lsRemote: { code: 0, stdout: `${OTHER_SHA}\trefs/heads/main\n` },
      expected: /Where: origin\/main/,
    },
  ]

  for (const item of cases) {
    await assert.rejects(
      () =>
        assertCiFixSource(
          { branch: 'main' },
          {
            async run(_command, args) {
              if (args[0] === 'rev-parse') {
                return item.revParse
              }
              if (args[0] === 'diff') {
                return item.diff
              }
              return item.lsRemote
            },
          },
        ),
      item.expected,
      item.name,
    )
  }
})

test('assertPendingCiFixRemote validates remote SHA and rejects missing or moved refs', async () => {
  await assertPendingCiFixRemote(
    { repo: 'acme/repo' },
    { destination: 'ci-fix/main-1', pushedSha: HEAD_SHA },
    {
      async run() {
        return { code: 0, stdout: `${HEAD_SHA}\trefs/heads/ci-fix/main-1\n` }
      },
    },
  )

  await assert.rejects(
    () =>
      assertPendingCiFixRemote(
        { repo: 'acme/repo' },
        { destination: 'ci-fix/main-1', pushedSha: HEAD_SHA },
        {
          async run() {
            return { code: 1, stdout: '' }
          },
        },
      ),
    /Where: origin\/ci-fix\/main-1.*acme\/repo/,
  )

  await assert.rejects(
    () =>
      assertPendingCiFixRemote(
        { repo: 'acme/repo' },
        { destination: 'ci-fix/main-1', pushedSha: HEAD_SHA },
        {
          async run() {
            return {
              code: 0,
              stdout: `${OTHER_SHA}\trefs/heads/ci-fix/main-1\n`,
            }
          },
        },
      ),
    /wanted 1234567890abcdef/,
  )
})

function makeSnapshot(): CiFixSnapshot {
  const entries = [
    { hash: 'hash-a', mode: '100644', path: 'a.txt' },
    { path: 'b-deleted.txt' },
    { hash: 'hash-dist', mode: '100644', path: 'dist/out.js' },
  ]
  return {
    changedFiles: ['a.txt', 'b-deleted.txt', 'dist/out.js'],
    deliverableFiles: ['a.txt', 'b-deleted.txt'],
    entries,
    id: JSON.stringify({ entries, startingHead: HEAD_SHA }),
    startingHead: HEAD_SHA,
  }
}

test('stageCiFixSnapshot verifies staged delta, index entries, and unchanged snapshot', async () => {
  const snapshot = makeSnapshot()
  const result = await stageCiFixSnapshot(
    snapshot,
    ['dist/out.js'],
    snapshot.id,
    {
      async run(_command, args) {
        if (args[0] === 'add') {
          return { code: 0, stdout: '' }
        }
        if (args[0] === 'diff' && args[1] === '--cached') {
          return { code: 0, stdout: 'b-deleted.txt\0a.txt\0' }
        }
        if (args[0] === 'ls-files' && args[1] === '--stage') {
          return {
            code: 0,
            stdout: 'malformed-line\x00100644 hash-a 0\ta.txt\0',
          }
        }
        if (args[0] === 'rev-parse') {
          return { code: 0, stdout: HEAD_SHA }
        }
        if (args[0] === 'diff') {
          return { code: 0, stdout: 'a.txt\0b-deleted.txt\0' }
        }
        if (args[0] === 'ls-files') {
          return { code: 0, stdout: '' }
        }
        if (args[0] === 'hash-object') {
          if (args[2] === 'a.txt') {
            return { code: 0, stdout: 'hash-a\n' }
          }
          if (args[2] === 'dist/out.js') {
            return { code: 0, stdout: 'hash-dist\n' }
          }
          return { code: 1, stdout: '' }
        }
        throw new Error(`Unexpected git args: ${args.join(' ')}`)
      },
    },
  )

  assert.deepEqual(result, [
    { hash: 'hash-a', mode: '100644', path: 'a.txt' },
    { path: 'b-deleted.txt' },
  ])
})

test('stageCiFixSnapshot rejects staging path mismatches, index mismatches, and concurrent tree changes', async () => {
  const snapshot = makeSnapshot()

  // git add fails
  await assert.rejects(
    () =>
      stageCiFixSnapshot(snapshot, ['dist/out.js'], snapshot.id, {
        async run(_command, args) {
          if (args[0] === 'add') {
            return { code: 1, stdout: '' }
          }
          return { code: 0, stdout: 'a.txt\0b-deleted.txt\0' }
        },
      }),
    /Where: staged repair\./,
  )

  // git diff --cached fails
  await assert.rejects(
    () =>
      stageCiFixSnapshot(snapshot, ['dist/out.js'], snapshot.id, {
        async run(_command, args) {
          if (args[0] === 'add') {
            return { code: 0, stdout: '' }
          }
          return { code: 1, stdout: '' }
        },
      }),
    /Where: staged repair\./,
  )

  // staged paths differ
  await assert.rejects(
    () =>
      stageCiFixSnapshot(snapshot, ['dist/out.js'], snapshot.id, {
        async run(_command, args) {
          if (args[0] === 'add') {
            return { code: 0, stdout: '' }
          }
          return { code: 0, stdout: 'a.txt\0' }
        },
      }),
    /Where: staged repair\./,
  )

  // index command fails
  await assert.rejects(
    () =>
      stageCiFixSnapshot(snapshot, ['dist/out.js'], snapshot.id, {
        async run(_command, args) {
          if (args[0] === 'add') {
            return { code: 0, stdout: '' }
          }
          if (args[0] === 'diff' && args[1] === '--cached') {
            return { code: 0, stdout: 'a.txt\0b-deleted.txt\0' }
          }
          return { code: 1, stdout: '' }
        },
      }),
    /index entries differ/,
  )

  // deleted entry unexpectedly staged in index (size mismatch / expected.hash === undefined)
  await assert.rejects(
    () =>
      stageCiFixSnapshot(snapshot, ['dist/out.js'], snapshot.id, {
        async run(_command, args) {
          if (args[0] === 'add') {
            return { code: 0, stdout: '' }
          }
          if (args[0] === 'diff' && args[1] === '--cached') {
            return { code: 0, stdout: 'a.txt\0b-deleted.txt\0' }
          }
          return {
            code: 0,
            stdout:
              '100644 hash-a 0\ta.txt\x00100644 hash-b 0\tb-deleted.txt\0',
          }
        },
      }),
    /index entries differ/,
  )

  // same count, but deleted entry present instead of a.txt (hits expected.hash === undefined && actual !== undefined)
  await assert.rejects(
    () =>
      stageCiFixSnapshot(snapshot, ['dist/out.js'], snapshot.id, {
        async run(_command, args) {
          if (args[0] === 'add') {
            return { code: 0, stdout: '' }
          }
          if (args[0] === 'diff' && args[1] === '--cached') {
            return { code: 0, stdout: 'a.txt\0b-deleted.txt\0' }
          }
          return {
            code: 0,
            stdout: '100644 hash-b 0\tb-deleted.txt\0',
          }
        },
      }),
    /index entries differ/,
  )

  // hash mismatch in index
  await assert.rejects(
    () =>
      stageCiFixSnapshot(snapshot, ['dist/out.js'], snapshot.id, {
        async run(_command, args) {
          if (args[0] === 'add') {
            return { code: 0, stdout: '' }
          }
          if (args[0] === 'diff' && args[1] === '--cached') {
            return { code: 0, stdout: 'a.txt\0b-deleted.txt\0' }
          }
          return {
            code: 0,
            stdout: '100644 hash-wrong 0\ta.txt\0',
          }
        },
      }),
    /index entries differ/,
  )

  // mode mismatch in index
  await assert.rejects(
    () =>
      stageCiFixSnapshot(snapshot, ['dist/out.js'], snapshot.id, {
        async run(_command, args) {
          if (args[0] === 'add') {
            return { code: 0, stdout: '' }
          }
          if (args[0] === 'diff' && args[1] === '--cached') {
            return { code: 0, stdout: 'a.txt\0b-deleted.txt\0' }
          }
          return {
            code: 0,
            stdout: '100755 hash-a 0\ta.txt\0',
          }
        },
      }),
    /index entries differ/,
  )

  // snapshot id changes during staging
  await assert.rejects(
    () =>
      stageCiFixSnapshot(snapshot, ['dist/out.js'], 'different-snapshot-id', {
        async run(_command, args) {
          if (args[0] === 'add') {
            return { code: 0, stdout: '' }
          }
          if (args[0] === 'diff' && args[1] === '--cached') {
            return { code: 0, stdout: 'a.txt\0b-deleted.txt\0' }
          }
          if (args[0] === 'ls-files' && args[1] === '--stage') {
            return { code: 0, stdout: '100644 hash-a 0\ta.txt\0' }
          }
          if (args[0] === 'rev-parse') {
            return { code: 0, stdout: HEAD_SHA }
          }
          if (args[0] === 'diff') {
            return { code: 0, stdout: 'a.txt\0b-deleted.txt\0' }
          }
          if (args[0] === 'ls-files') {
            return { code: 0, stdout: '' }
          }
          if (args[0] === 'hash-object') {
            if (args[2] === 'a.txt') {
              return { code: 0, stdout: 'hash-a\n' }
            }
            if (args[2] === 'dist/out.js') {
              return { code: 0, stdout: 'hash-dist\n' }
            }
            return { code: 1, stdout: '' }
          }
          return { code: 0, stdout: '' }
        },
      }),
    /the worktree changed during staging/,
  )
})
