import assert from 'node:assert/strict'
import test from 'node:test'

import {
  exactLandingObjectId,
  landingManifestRestoresSourcePreimage,
  landingManifestsEqual,
  readLandingHistory,
  readLandingManifest,
} from '../../../../.vowen/scripts/worktree/landing-history.mts'
import type {
  LandingCommit,
  LandingHistoryConfig,
} from '../../../../.vowen/scripts/worktree/landing-history.mts'
import type { WorktreeCommand } from '../../../../.vowen/scripts/worktree/safety.mts'

const SHA_1 = '1111111111111111111111111111111111111111'
const SHA_2 = '2222222222222222222222222222222222222222'
const SHA_3 = '3333333333333333333333333333333333333333'
const SHA256_1 = 'a'.repeat(64)
const SHA256_2 = 'b'.repeat(64)
const BLOB_0 = '0'.repeat(40)
const BLOB_A = 'a'.repeat(40)
const BLOB_B = 'b'.repeat(40)

function makeConfig(
  run: WorktreeCommand,
  deadline = Date.now() + 60_000,
): LandingHistoryConfig {
  return {
    deadline,
    repoRoot: '/tmp/repo',
    run,
  }
}

test('exactLandingObjectId accepts 40-char and 64-char hex object ids and rejects invalid values', () => {
  assert.equal(exactLandingObjectId(`  ${SHA_1}\n`), SHA_1)
  assert.equal(exactLandingObjectId(SHA256_1), SHA256_1)

  for (const invalid of [
    '',
    '   ',
    `${SHA_1}\n${SHA_2}`,
    'A'.repeat(40),
    '1'.repeat(39),
    '1'.repeat(41),
    '1'.repeat(63),
    `${'g'.repeat(40)}`,
  ]) {
    assert.equal(exactLandingObjectId(invalid), undefined)
  }
})

test('readLandingHistory parses valid rev-list output and validates limits, duplicates, and deadlines', async () => {
  let called = false
  const expiredConfig = makeConfig(async () => {
    called = true
    return { code: 0, stderr: '', stdout: '' }
  }, Date.now() - 1)
  assert.equal(await readLandingHistory(expiredConfig, 10, ['HEAD']), undefined)
  assert.equal(called, false)

  const failConfig = makeConfig(async () => ({
    code: 1,
    stderr: 'bad revision',
    stdout: '',
  }))
  assert.equal(await readLandingHistory(failConfig, 10, ['HEAD']), undefined)

  const expiresDuringRun = makeConfig(async () => {
    expiresDuringRunRef.deadline = Date.now() - 1
    return { code: 0, stderr: '', stdout: `${SHA_1}\n` }
  })
  const expiresDuringRunRef = expiresDuringRun as { deadline: number }
  assert.equal(
    await readLandingHistory(expiresDuringRun, 10, ['HEAD']),
    undefined,
  )

  const tooManyConfig = makeConfig(async () => ({
    code: 0,
    stderr: '',
    stdout: `${SHA_1}\n${SHA_2}\n`,
  }))
  assert.equal(await readLandingHistory(tooManyConfig, 1, ['HEAD']), undefined)

  const emptyConfig = makeConfig(async () => ({
    code: 0,
    stderr: '',
    stdout: '\n',
  }))
  assert.deepEqual(await readLandingHistory(emptyConfig, 10, ['HEAD']), [])

  const badIdConfig = makeConfig(async () => ({
    code: 0,
    stderr: '',
    stdout: `${SHA_1} not-an-id\n`,
  }))
  assert.equal(await readLandingHistory(badIdConfig, 10, ['HEAD']), undefined)

  const dupShaConfig = makeConfig(async () => ({
    code: 0,
    stderr: '',
    stdout: `${SHA_1} ${SHA_2}\n${SHA_1} ${SHA_3}\n`,
  }))
  assert.equal(await readLandingHistory(dupShaConfig, 10, ['HEAD']), undefined)

  let capturedArgs: readonly string[] = []
  const validConfig = makeConfig(async args => {
    capturedArgs = args
    return {
      code: 0,
      stderr: '',
      stdout: `${SHA_1} ${SHA_2} ${SHA_3}\r\n${SHA256_1} ${SHA256_2}\n${SHA_3}\n`,
    }
  })
  assert.deepEqual(
    await readLandingHistory(validConfig, 5, ['HEAD', '--not', 'main']),
    [
      { parents: [SHA_2, SHA_3], sha: SHA_1 },
      { parents: [SHA256_2], sha: SHA256_1 },
      { parents: [], sha: SHA_3 },
    ],
  )
  assert.deepEqual(capturedArgs, [
    'rev-list',
    '--topo-order',
    '--parents',
    '--max-count=6',
    'HEAD',
    '--not',
    'main',
  ])
})

test('readLandingManifest handles parent rules, deadline checks, and raw diff validation', async () => {
  const rootCommit: LandingCommit = { parents: [], sha: SHA_1 }
  const mergeCommit: LandingCommit = { parents: [SHA_2, SHA_3], sha: SHA_1 }
  const normalCommit: LandingCommit = { parents: [SHA_2], sha: SHA_1 }

  const noopConfig = makeConfig(async () => ({
    code: 0,
    stderr: '',
    stdout: '',
  }))
  assert.equal(await readLandingManifest(noopConfig, rootCommit), undefined)
  assert.equal(await readLandingManifest(noopConfig, mergeCommit), undefined)

  const expiredConfig = makeConfig(
    async () => ({ code: 0, stderr: '', stdout: '' }),
    Date.now() - 1,
  )
  assert.equal(
    await readLandingManifest(expiredConfig, normalCommit),
    undefined,
  )

  const failedDiffConfig = makeConfig(async () => ({
    code: 1,
    stderr: 'err',
    stdout: '',
  }))
  assert.equal(
    await readLandingManifest(failedDiffConfig, normalCommit),
    undefined,
  )

  const expiresDuringDiff = makeConfig(async () => {
    expiresDuringDiffRef.deadline = Date.now() - 1
    return { code: 0, stderr: '', stdout: '' }
  })
  const expiresDuringDiffRef = expiresDuringDiff as { deadline: number }
  assert.equal(
    await readLandingManifest(expiresDuringDiff, normalCommit),
    undefined,
  )

  const emptyDiffConfig = makeConfig(async () => ({
    code: 0,
    stderr: '',
    stdout: '',
  }))
  assert.deepEqual(await readLandingManifest(emptyDiffConfig, normalCommit), [])

  const noTrailingNewline = makeConfig(async () => ({
    code: 0,
    stderr: '',
    stdout: `:000000 100644 ${BLOB_0} ${BLOB_A} A\tfile.txt`,
  }))
  assert.equal(
    await readLandingManifest(noTrailingNewline, normalCommit),
    undefined,
  )

  for (const unsafeChar of ['\0', '\r', '\x01', '\x7f', '\u00e9']) {
    const unsafeConfig = makeConfig(async () => ({
      code: 0,
      stderr: '',
      stdout: `:000000 100644 ${BLOB_0} ${BLOB_A} A\tfile${unsafeChar}.txt\n`,
    }))
    assert.equal(
      await readLandingManifest(unsafeConfig, normalCommit),
      undefined,
    )
  }

  for (const badLine of [
    'no-tab-here',
    `:000000 100644 ${BLOB_0} ${BLOB_A} A\t`,
    `000000 100644 ${BLOB_0} ${BLOB_A} A\tfile.txt`,
    `:000000 100644 ${BLOB_0} ${BLOB_A}\tfile.txt`,
    `:00000 100644 ${BLOB_0} ${BLOB_A} A\tfile.txt`,
    `:000000 100648 ${BLOB_0} ${BLOB_A} A\tfile.txt`,
    `:000000 100644 bad ${BLOB_A} A\tfile.txt`,
    `:000000 100644 ${BLOB_0} bad A\tfile.txt`,
    `:000000 100644 ${BLOB_0} ${BLOB_A} R\tfile.txt`,
  ]) {
    const badLineConfig = makeConfig(async () => ({
      code: 0,
      stderr: '',
      stdout: `${badLine}\n`,
    }))
    assert.equal(
      await readLandingManifest(badLineConfig, normalCommit),
      undefined,
    )
  }

  const lines = [
    `:000000 100644 ${BLOB_0} ${BLOB_A} A\tsrc/a.ts`,
    `:100644 100644 ${BLOB_A} ${BLOB_B} M\tsrc/b.ts`,
    `:100644 000000 ${BLOB_B} ${BLOB_0} D\tsrc/c.ts`,
    `:100644 120000 ${BLOB_A} ${BLOB_B} T\tsrc/d.ts`,
  ]
  let capturedArgs: readonly string[] = []
  const validMergeConfig = makeConfig(async args => {
    capturedArgs = args
    return {
      code: 0,
      stderr: '',
      stdout: `${lines.join('\n')}\n`,
    }
  })
  assert.deepEqual(
    await readLandingManifest(validMergeConfig, mergeCommit, {
      firstParent: true,
    }),
    lines,
  )
  assert.equal(capturedArgs.at(-3), SHA_2)
  assert.equal(capturedArgs.at(-2), SHA_1)
})

test('landingManifestsEqual and landingManifestRestoresSourcePreimage compare manifests', () => {
  const source = [
    `:100644 100644 ${BLOB_A} ${BLOB_B} M\tsrc/file.ts`,
    `:000000 100644 ${BLOB_0} ${BLOB_A} A\tsrc/added.ts`,
  ]
  assert.equal(landingManifestsEqual(source, [...source]), true)
  assert.equal(landingManifestsEqual(source, [source[0]!]), false)
  assert.equal(
    landingManifestsEqual(source, [
      source[0]!,
      `:000000 100644 ${BLOB_0} ${BLOB_B} A\tsrc/added.ts`,
    ]),
    false,
  )

  assert.equal(
    landingManifestRestoresSourcePreimage(source, [
      `:100644 100644 ${BLOB_B} ${BLOB_A} M\tsrc/file.ts`,
    ]),
    true,
  )
  assert.equal(
    landingManifestRestoresSourcePreimage(source, [
      `:100755 100755 ${BLOB_B} ${BLOB_A} M\tsrc/file.ts`,
    ]),
    false,
  )
  assert.equal(
    landingManifestRestoresSourcePreimage(source, [
      `:100644 100644 ${BLOB_B} ${BLOB_A} M\tsrc/other.ts`,
    ]),
    false,
  )
  assert.equal(
    landingManifestRestoresSourcePreimage(['malformed'], ['also-malformed']),
    false,
  )
})
