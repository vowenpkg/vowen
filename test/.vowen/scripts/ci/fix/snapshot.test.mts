import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { readCiFixSnapshot } from '../../../../../.vowen/scripts/ci/fix/snapshot.mts'

const HEAD_SHA = '1234567890abcdef1234567890abcdef12345678'

test('readCiFixSnapshot reads real working tree modes, deduplicates paths, and merges generated artifacts', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-fix-snapshot-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const regularFile = path.join(dir, 'a.txt')
  const execFile = path.join(dir, 'b.sh')
  const deletedFile = path.join(dir, 'c-deleted.txt')
  const artifactFile = path.join(dir, 'dist.out')
  writeFileSync(regularFile, 'hello\n')
  chmodSync(regularFile, 0o644)
  writeFileSync(execFile, '#!/bin/sh\n')
  chmodSync(execFile, 0o755)
  writeFileSync(artifactFile, 'built\n')
  chmodSync(artifactFile, 0o644)

  const commands: Array<{ args: readonly string[]; command: string }> = []
  const hashes = new Map<string, { code: number; stdout: string }>([
    [regularFile, { code: 0, stdout: 'aaa111\n' }],
    [execFile, { code: 0, stdout: 'bbb222\n' }],
    [deletedFile, { code: 1, stdout: '' }],
    [artifactFile, { code: 0, stdout: 'ddd444\n' }],
  ])

  const snapshot = await readCiFixSnapshot(
    async (command, args) => {
      commands.push({ args, command })
      if (args[0] === 'rev-parse') {
        return { code: 0, stdout: `  ${HEAD_SHA}\n` }
      }
      if (args[0] === 'diff') {
        return { code: 0, stdout: `${execFile}\0${deletedFile}\0` }
      }
      if (args[0] === 'ls-files') {
        return { code: 0, stdout: `${regularFile}\0${execFile}\0\0` }
      }
      if (args[0] === 'hash-object') {
        return hashes.get(args[2]!) ?? { code: 1, stdout: '' }
      }
      throw new Error(`Unexpected command: ${command} ${args.join(' ')}`)
    },
    { generatedArtifacts: [artifactFile, regularFile] },
  )

  assert.equal(snapshot.startingHead, HEAD_SHA)
  assert.deepEqual(
    snapshot.deliverableFiles,
    [regularFile, execFile, deletedFile].toSorted(),
  )
  assert.deepEqual(
    snapshot.changedFiles,
    [regularFile, execFile, deletedFile, artifactFile].toSorted(),
  )
  assert.equal(commands.length, 7)

  const byPath = new Map(snapshot.entries.map(entry => [entry.path, entry]))
  assert.deepEqual(byPath.get(regularFile), {
    __proto__: null,
    hash: 'aaa111',
    mode: '100644',
    path: regularFile,
  })
  assert.deepEqual(byPath.get(execFile), {
    __proto__: null,
    hash: 'bbb222',
    mode: '100755',
    path: execFile,
  })
  assert.deepEqual(byPath.get(deletedFile), {
    __proto__: null,
    path: deletedFile,
  })
  assert.deepEqual(byPath.get(artifactFile), {
    __proto__: null,
    hash: 'ddd444',
    mode: '100644',
    path: artifactFile,
  })
  assert.equal(
    snapshot.id,
    JSON.stringify({
      entries: snapshot.entries,
      startingHead: HEAD_SHA,
    }),
  )
})

test('readCiFixSnapshot supports custom readMode fallback and defaults', async () => {
  const snapshot = await readCiFixSnapshot(
    async (_command, args) => {
      if (args[0] === 'rev-parse') {
        return { code: 0, stdout: `${HEAD_SHA}\n` }
      }
      if (args[0] === 'diff') {
        return { code: 0, stdout: 'src/one.ts\0src/two.ts\0' }
      }
      if (args[0] === 'ls-files') {
        return { code: 0, stdout: '' }
      }
      return { code: 0, stdout: '1111\n' }
    },
    {
      readMode: filePath => (filePath === 'src/one.ts' ? '100755' : undefined),
    },
  )

  assert.deepEqual(snapshot.entries, [
    { __proto__: null, hash: '1111', mode: '100755', path: 'src/one.ts' },
    { __proto__: null, hash: '1111', mode: '100644', path: 'src/two.ts' },
  ])
})

test('readCiFixSnapshot rejects symlinks, missing generated artifacts, and git enumeration failures', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-fix-snap-err-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const target = path.join(dir, 'target.txt')
  const link = path.join(dir, 'link.txt')
  writeFileSync(target, 'data')
  symlinkSync(target, link)

  await assert.rejects(
    () =>
      readCiFixSnapshot(async (_command, args) => {
        if (args[0] === 'rev-parse') {
          return { code: 0, stdout: HEAD_SHA }
        }
        if (args[0] === 'diff') {
          return { code: 0, stdout: `${link}\0` }
        }
        if (args[0] === 'ls-files') {
          return { code: 0, stdout: '' }
        }
        return { code: 0, stdout: 'hash1' }
      }),
    /Where: repaired path .*link\.txt\. Saw: a symbolic link/,
  )

  await assert.rejects(
    () =>
      readCiFixSnapshot(
        async (_command, args) => {
          if (args[0] === 'rev-parse') {
            return { code: 0, stdout: HEAD_SHA }
          }
          if (args[0] === 'diff' || args[0] === 'ls-files') {
            return { code: 0, stdout: '' }
          }
          return { code: 1, stdout: '' }
        },
        { generatedArtifacts: ['dist/missing.js'] },
      ),
    /Where: generated artifact dist\/missing\.js\. Saw: unreadable or missing bytes/,
  )

  for (const failingCmd of ['rev-parse', 'diff', 'ls-files']) {
    await assert.rejects(
      () =>
        readCiFixSnapshot(async (_command, args) => {
          if (args[0] === failingCmd) {
            return { code: 1, stdout: '' }
          }
          return { code: 0, stdout: HEAD_SHA }
        }),
      /CI delivery failed\. Where: repaired paths\./,
    )
  }
})
