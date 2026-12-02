import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  computeSkillContentDigest,
  isPassingSkillReport,
  measureDirectoryBytes,
  planSkillScans,
  readSkillReceipts,
  resolveSkillSpectorConcurrency,
  runWithConcurrency,
  sortSkillDirectoriesBySize,
  writeSkillReceipts,
} from '../../../../.vowen/scripts/security/skill-selection.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-skill-sel-test-'))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

test('resolveSkillSpectorConcurrency respects --workers, env, CI, and clamping', () => {
  assert.equal(
    resolveSkillSpectorConcurrency({
      argv: ['node', 's.mts', '--workers=3'],
      env: {},
    }),
    3,
  )
  assert.equal(
    resolveSkillSpectorConcurrency({
      argv: [],
      env: { VOWEN_SKILLSPECTOR_WORKERS: '99' },
    }),
    16,
  )
  assert.equal(
    resolveSkillSpectorConcurrency({
      argv: [],
      env: {},
      isCi: true,
      parallelism: 8,
    }),
    2,
  )
  assert.equal(
    resolveSkillSpectorConcurrency({
      argv: [],
      env: {},
      isCi: false,
      parallelism: 8,
    }),
    4,
  )
})

test('sortSkillDirectoriesBySize orders largest-first and runWithConcurrency preserves order', async t => {
  const root = makeTempDir(t)
  const small = path.join(root, 'small')
  const large = path.join(root, 'large')
  mkdirSync(path.join(small, '.git'), { recursive: true })
  mkdirSync(path.join(small, 'node_modules'), { recursive: true })
  mkdirSync(path.join(large, 'nested'), { recursive: true })
  writeFileSync(path.join(small, 'SKILL.md'), 'hi')
  writeFileSync(path.join(small, '.git', 'HEAD'), 'x'.repeat(1000))
  writeFileSync(path.join(small, 'node_modules', 'big.js'), 'y'.repeat(1000))
  writeFileSync(path.join(large, 'SKILL.md'), 'x'.repeat(100))
  writeFileSync(path.join(large, 'nested', 'helper.md'), 'z'.repeat(400))

  assert.equal(await measureDirectoryBytes(small), 2)
  assert.equal(await measureDirectoryBytes(large), 500)
  assert.equal(await measureDirectoryBytes(path.join(root, 'missing')), 0)

  const sorted = await sortSkillDirectoriesBySize([small, large])
  assert.deepEqual(sorted, [large, small])

  let active = 0
  let maxActive = 0
  const out = await runWithConcurrency([10, 20, 30, 40], 2, async item => {
    active += 1
    maxActive = Math.max(maxActive, active)
    await new Promise(resolve => setTimeout(resolve, 10))
    active -= 1
    return item * 2
  })
  assert.deepEqual(out, [20, 40, 60, 80])
  assert.ok(maxActive <= 2)
  assert.deepEqual(await runWithConcurrency([], 2, async x => x), [])
})

test('computeSkillContentDigest, receipts, and planSkillScans handle skip-all, incremental, and unsafe symlinks', async t => {
  const root = makeTempDir(t)
  const skillA = path.join(root, '.claude/skills/a')
  const skillB = path.join(root, '.claude/skills/b')
  mkdirSync(skillA, { recursive: true })
  mkdirSync(skillB, { recursive: true })
  writeFileSync(path.join(skillA, 'SKILL.md'), '# A\n')
  writeFileSync(path.join(skillB, 'SKILL.md'), '# B\n')

  const receiptPath = path.join(root, 'receipts.json')
  assert.deepEqual(readSkillReceipts(receiptPath), { entries: {}, version: 1 })

  // Malformed JSON and invalid schema both reset safely to an empty store.
  const badJsonPath = path.join(root, 'bad-receipts.json')
  writeFileSync(badJsonPath, '{broken')
  assert.deepEqual(readSkillReceipts(badJsonPath), { entries: {}, version: 1 })

  const badSchemaPath = path.join(root, 'bad-schema.json')
  writeFileSync(badSchemaPath, JSON.stringify({ entries: {}, version: 2 }))
  assert.deepEqual(readSkillReceipts(badSchemaPath), {
    entries: {},
    version: 1,
  })
  writeFileSync(badSchemaPath, JSON.stringify({ entries: null, version: 1 }))
  assert.deepEqual(readSkillReceipts(badSchemaPath), {
    entries: {},
    version: 1,
  })

  // Nested subdirectories are hashed; node_modules is skipped.
  mkdirSync(path.join(skillA, 'refs'), { recursive: true })
  mkdirSync(path.join(skillA, 'node_modules'), { recursive: true })
  writeFileSync(path.join(skillA, 'refs', 'guide.md'), 'guide')
  writeFileSync(path.join(skillA, 'node_modules', 'ignored.js'), 'ignored')

  const dA = await computeSkillContentDigest({
    backportSha: '1413',
    directory: skillA,
    platformKey: 'darwin-arm64',
    toolPin: 'pin1',
  })
  assert.ok(dA.digest.length === 64)

  // Missing directory fails safe with unreadable-directory.
  const missingDigest = await computeSkillContentDigest({
    backportSha: '1413',
    directory: path.join(root, 'does-not-exist'),
    platformKey: 'darwin-arm64',
    toolPin: 'pin1',
  })
  assert.equal(missingDigest.unsafeReason, 'unreadable-directory')

  // Nested .git directory fails safe with git-submodule-present.
  const gitSkill = path.join(root, '.claude/skills/git-sub')
  mkdirSync(path.join(gitSkill, 'sub', '.git'), { recursive: true })
  writeFileSync(path.join(gitSkill, 'SKILL.md'), '# git\n')
  const gitUnsafe = await computeSkillContentDigest({
    backportSha: '1413',
    directory: gitSkill,
    platformKey: 'darwin-arm64',
    toolPin: 'pin1',
  })
  assert.equal(gitUnsafe.unsafeReason, 'git-submodule-present')

  const store = {
    entries: {
      '.claude/skills/a': {
        backportSha: '1413',
        digest: dA.digest,
        passedAt: 1000,
        toolPin: 'pin1',
      },
    },
    version: 1 as const,
  }
  await writeSkillReceipts(receiptPath, store)
  assert.deepEqual(readSkillReceipts(receiptPath), store)

  const incremental = await planSkillScans({
    backportSha: '1413',
    directories: [skillA, skillB],
    forceFull: false,
    nowMs: 2000,
    osvTtlMs: 10_000,
    platformKey: 'darwin-arm64',
    receipts: store,
    repoRoot: root,
    toolPin: 'pin1',
  })
  assert.equal(incremental.state, 'incremental-scan')
  assert.deepEqual(incremental.cachedSkipped, [skillA])
  assert.deepEqual(incremental.toScan, [skillB])

  const skipAll = await planSkillScans({
    backportSha: '1413',
    directories: [skillA],
    forceFull: false,
    nowMs: 2000,
    osvTtlMs: 10_000,
    platformKey: 'darwin-arm64',
    receipts: store,
    repoRoot: root,
    toolPin: 'pin1',
  })
  assert.equal(skipAll.state, 'skip-all')

  const forced = await planSkillScans({
    backportSha: '1413',
    directories: [skillA],
    forceFull: true,
    nowMs: 2000,
    osvTtlMs: 10_000,
    platformKey: 'darwin-arm64',
    receipts: store,
    repoRoot: root,
    toolPin: 'pin1',
  })
  assert.equal(forced.state, 'full-scan')

  symlinkSync(path.join(skillA, 'SKILL.md'), path.join(skillA, 'link.md'))
  const unsafe = await computeSkillContentDigest({
    backportSha: '1413',
    directory: skillA,
    platformKey: 'darwin-arm64',
    toolPin: 'pin1',
  })
  assert.equal(unsafe.unsafeReason, 'symlink-present')

  // Unsafe directories (symlink, nested .git, unreadable) must fail safe and
  // never be skipped via cached receipts.
  const unsafePlan = await planSkillScans({
    backportSha: '1413',
    directories: [skillA, gitSkill, path.join(root, 'does-not-exist')],
    forceFull: false,
    nowMs: 2000,
    osvTtlMs: 10_000,
    platformKey: 'darwin-arm64',
    receipts: store,
    repoRoot: root,
    toolPin: 'pin1',
  })
  assert.equal(unsafePlan.state, 'full-scan')
  assert.deepEqual(unsafePlan.cachedSkipped, [])
  assert.deepEqual(unsafePlan.toScan, [
    skillA,
    gitSkill,
    path.join(root, 'does-not-exist'),
  ])
  assert.deepEqual(unsafePlan.digests, {})
})

test('isPassingSkillReport accepts only clean complete code-0 reports', () => {
  assert.equal(
    isPassingSkillReport(
      JSON.stringify({
        analysis_completeness: { is_complete: true },
        execution_successful: true,
        issues: [],
      }),
      0,
    ),
    true,
  )
  assert.equal(isPassingSkillReport('{}', 1), false)
  assert.equal(isPassingSkillReport('not-json', 0), false)
})
