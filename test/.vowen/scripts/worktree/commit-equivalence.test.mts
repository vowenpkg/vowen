import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { hasExactCommitEquivalent } from '../../../../.vowen/scripts/worktree/commit-equivalence.mts'
import type { WorktreeCommand } from '../../../../.vowen/scripts/worktree/safety.mts'

const HEAD = 'a'.repeat(40)
const PARENT = 'b'.repeat(40)
const TARGET = 'c'.repeat(40)
const OTHER_TARGET = 'd'.repeat(40)
const TREE = 'e'.repeat(40)
const OTHER_TREE = 'f'.repeat(40)
const SHA256_COMMIT = '1'.repeat(64)
const SHA256_PARENT = '2'.repeat(64)
const SHA256_TREE = '3'.repeat(64)

function makeCommitObject(tree: string, parents: readonly string[]): string {
  const lines = [`tree ${tree}`, ...parents.map(p => `parent ${p}`)]
  return `${lines.join('\n')}\nauthor Test <t@e.com> 0 +0000\n\nmsg\n`
}

function withCleanGraftEnv(t: test.TestContext, value?: string): void {
  const prev = process.env['GIT_GRAFT_FILE']
  if (value === undefined) {
    delete process.env['GIT_GRAFT_FILE']
  } else {
    process.env['GIT_GRAFT_FILE'] = value
  }
  t.after(() => {
    if (prev === undefined) {
      delete process.env['GIT_GRAFT_FILE']
    } else {
      process.env['GIT_GRAFT_FILE'] = prev
    }
  })
}

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-commit-equiv-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, '.git', 'info'), { recursive: true })
  return dir
}

test('hasExactCommitEquivalent detects exact commit equivalents (40-hex and 64-hex)', async t => {
  withCleanGraftEnv(t)
  const repoRoot = makeTempRepo(t)
  const sourceBody = makeCommitObject(TREE, [PARENT])
  const targetBody = makeCommitObject(TREE, [PARENT])
  const nonMatchingBody = makeCommitObject(OTHER_TREE, [PARENT])

  const run: WorktreeCommand = async args => {
    if (args.includes('--is-shallow-repository')) {
      return { code: 0, stdout: 'false\n', stderr: '' }
    }
    if (args.includes('info/grafts')) {
      return { code: 0, stdout: '.git/info/grafts\n', stderr: '' }
    }
    if (args[1] === 'rev-list' && args[5] === HEAD) {
      return { code: 0, stdout: `${HEAD} ${PARENT}\n`, stderr: '' }
    }
    if (args[1] === 'rev-list' && args[5] === TARGET) {
      return {
        code: 0,
        stdout:
          [
            `${'0'.repeat(40)} ${'9'.repeat(40)}`, // wrong parent
            `${'8'.repeat(40)}`, // root commit (length !== 2)
            `${OTHER_TARGET} ${PARENT}`, // tree mismatch
            `${TARGET} ${PARENT}`, // match
          ].join('\n') + '\n',
        stderr: '',
      }
    }
    if (args[1] === 'cat-file' && args[2] === '-s') {
      const id = args[3]!
      const body =
        id === HEAD
          ? sourceBody
          : id === OTHER_TARGET
            ? nonMatchingBody
            : targetBody
      return { code: 0, stdout: `${Buffer.byteLength(body)}\n`, stderr: '' }
    }
    if (args[1] === 'cat-file' && args[2] === 'commit') {
      const id = args[3]!
      const body =
        id === HEAD
          ? sourceBody
          : id === OTHER_TARGET
            ? nonMatchingBody
            : targetBody
      return { code: 0, stdout: body, stderr: '' }
    }
    return { code: 1, stdout: '', stderr: 'unexpected' }
  }

  assert.equal(
    await hasExactCommitEquivalent({
      deadline: Date.now() + 10_000,
      head: HEAD,
      repoRoot,
      run,
      targetCommit: TARGET,
    }),
    true,
  )

  // Also test SHA-256 object IDs and empty grafts file (size === 0)
  const graftsFile = path.join(repoRoot, '.git', 'info', 'grafts')
  writeFileSync(graftsFile, '')
  const sha256Body = makeCommitObject(SHA256_TREE, [SHA256_PARENT])
  const run256: WorktreeCommand = async args => {
    if (args.includes('--is-shallow-repository')) {
      return { code: 0, stdout: 'false\n', stderr: '' }
    }
    if (args.includes('info/grafts')) {
      return { code: 0, stdout: `${graftsFile}\n`, stderr: '' }
    }
    if (args[1] === 'rev-list' && args[5] === SHA256_COMMIT) {
      return {
        code: 0,
        stdout: `${SHA256_COMMIT} ${SHA256_PARENT}\n`,
        stderr: '',
      }
    }
    if (args[1] === 'rev-list' && args[5] === TARGET) {
      return {
        code: 0,
        stdout: `${'4'.repeat(64)} ${SHA256_PARENT}\n`,
        stderr: '',
      }
    }
    if (args[1] === 'cat-file' && args[2] === '-s') {
      return {
        code: 0,
        stdout: `${Buffer.byteLength(sha256Body)}`,
        stderr: '',
      }
    }
    if (args[1] === 'cat-file' && args[2] === 'commit') {
      return { code: 0, stdout: sha256Body, stderr: '' }
    }
    return { code: 1, stdout: '', stderr: '' }
  }

  assert.equal(
    await hasExactCommitEquivalent({
      deadline: Date.now() + 10_000,
      head: SHA256_COMMIT,
      repoRoot,
      run: run256,
      targetCommit: TARGET,
    }),
    true,
  )
})

test('hasExactCommitEquivalent rejects grafts, shallow repos, and invalid repository checks', async t => {
  const repoRoot = makeTempRepo(t)
  const graftsFile = path.join(repoRoot, '.git', 'info', 'grafts')

  // Deadline already expired
  withCleanGraftEnv(t)
  assert.equal(
    await hasExactCommitEquivalent({
      deadline: Date.now() - 1,
      head: HEAD,
      repoRoot,
      run: async () => ({ code: 0, stdout: '', stderr: '' }),
      targetCommit: TARGET,
    }),
    false,
  )

  // GIT_GRAFT_FILE env var set
  withCleanGraftEnv(t, '/some/grafts')
  assert.equal(
    await hasExactCommitEquivalent({
      deadline: Date.now() + 10_000,
      head: HEAD,
      repoRoot,
      run: async () => ({ code: 0, stdout: '', stderr: '' }),
      targetCommit: TARGET,
    }),
    false,
  )

  withCleanGraftEnv(t)

  // Shallow repository error / true
  for (const shallowRes of [
    { code: 1, stdout: '', stderr: 'err' },
    { code: 0, stdout: 'true\n', stderr: '' },
    { code: 0, stdout: 'false\ntrue\n', stderr: '' },
    { code: 0, stdout: 'false\r', stderr: '' },
  ]) {
    assert.equal(
      await hasExactCommitEquivalent({
        deadline: Date.now() + 10_000,
        head: HEAD,
        repoRoot,
        run: async () => shallowRes,
        targetCommit: TARGET,
      }),
      false,
    )
  }

  // Non-empty grafts file
  writeFileSync(graftsFile, 'graft-entry\n')
  assert.equal(
    await hasExactCommitEquivalent({
      deadline: Date.now() + 10_000,
      head: HEAD,
      repoRoot,
      run: async args =>
        args.includes('--is-shallow-repository')
          ? { code: 0, stdout: 'false\n', stderr: '' }
          : { code: 0, stdout: `${graftsFile}\n`, stderr: '' },
      targetCommit: TARGET,
    }),
    false,
  )

  // rev-parse info/grafts fails or returns empty
  for (const graftRes of [
    { code: 1, stdout: '', stderr: 'err' },
    { code: 0, stdout: '\n', stderr: '' },
  ]) {
    assert.equal(
      await hasExactCommitEquivalent({
        deadline: Date.now() + 10_000,
        head: HEAD,
        repoRoot,
        run: async args =>
          args.includes('--is-shallow-repository')
            ? { code: 0, stdout: 'false\n', stderr: '' }
            : graftRes,
        targetCommit: TARGET,
      }),
      false,
    )
  }

  // Non-ENOENT stat error on grafts path (ENOTDIR)
  const fileNotDir = path.join(repoRoot, 'regular-file')
  writeFileSync(fileNotDir, 'x')
  assert.equal(
    await hasExactCommitEquivalent({
      deadline: Date.now() + 10_000,
      head: HEAD,
      repoRoot,
      run: async args =>
        args.includes('--is-shallow-repository')
          ? { code: 0, stdout: 'false\n', stderr: '' }
          : {
              code: 0,
              stdout: `${path.join(fileNotDir, 'grafts')}\n`,
              stderr: '',
            },
      targetCommit: TARGET,
    }),
    false,
  )
})

test('hasExactCommitEquivalent handles malformed history, commit headers, and mismatched structures', async t => {
  withCleanGraftEnv(t)
  const repoRoot = makeTempRepo(t)
  const makeResponse = (
    override: { code: number; stdout: string } | undefined,
    fallbackStdout: string,
  ) => ({
    code: override?.code ?? 0,
    stdout: override?.stdout ?? fallbackStdout,
    stderr: '',
  })
  const baseRun =
    (overrides: {
      sourceHistory?: { code: number; stdout: string }
      targetHistory?: { code: number; stdout: string }
      catSize?: (id: string) => { code: number; stdout: string }
      catCommit?: (id: string) => { code: number; stdout: string }
    }): WorktreeCommand =>
    async args => {
      if (args.includes('--is-shallow-repository')) {
        return { code: 0, stdout: 'false\n', stderr: '' }
      }
      if (args.includes('info/grafts')) {
        return { code: 0, stdout: '.git/info/grafts\n', stderr: '' }
      }
      if (args[1] === 'rev-list') {
        return args[5] === HEAD
          ? makeResponse(overrides.sourceHistory, `${HEAD} ${PARENT}\n`)
          : makeResponse(overrides.targetHistory, `${TARGET} ${PARENT}\n`)
      }
      if (args[1] === 'cat-file') {
        const id = args[3]!
        return args[2] === '-s'
          ? makeResponse(overrides.catSize?.(id), '10\n')
          : makeResponse(overrides.catCommit?.(id), '')
      }
      return { code: 1, stdout: '', stderr: '' }
    }

  const cases: Array<Parameters<typeof baseRun>[0]> = [
    // sourceHistory fails / bad format / >200 lines / bad object id / duplicate / wrong length
    { sourceHistory: { code: 1, stdout: '' } },
    { sourceHistory: { code: 0, stdout: `${HEAD} ${PARENT}` } },
    {
      sourceHistory: {
        code: 0,
        stdout: Array.from({ length: 201 }, () => `${HEAD} ${PARENT}\n`).join(
          '',
        ),
      },
    },
    { sourceHistory: { code: 0, stdout: 'not-an-oid\n' } },
    {
      sourceHistory: {
        code: 0,
        stdout: `${HEAD} ${PARENT}\n${HEAD} ${PARENT}\n`,
      },
    },
    { sourceHistory: { code: 0, stdout: `${OTHER_TARGET} ${PARENT}\n` } },
    { sourceHistory: { code: 0, stdout: `${HEAD}\n` } },
    // cat-file -s failures
    { catSize: () => ({ code: 1, stdout: '' }) },
    { catSize: () => ({ code: 0, stdout: '0\n' }) },
    { catSize: () => ({ code: 0, stdout: `${1024 * 1024 + 1}\n` }) },
    { catSize: () => ({ code: 0, stdout: 'abc\n' }) },
    // cat-file commit failures & malformed commit headers
    {
      catSize: () => ({ code: 0, stdout: '5\n' }),
      catCommit: () => ({ code: 1, stdout: '12345' }),
    },
    {
      catSize: () => ({ code: 0, stdout: '5\n' }),
      catCommit: () => ({ code: 0, stdout: '123' }),
    },
    // No blank line
    (() => {
      const body = `tree ${TREE}\nauthor A\n`
      return {
        catSize: () => ({ code: 0, stdout: `${Buffer.byteLength(body)}\n` }),
        catCommit: () => ({ code: 0, stdout: body }),
      }
    })(),
    // Duplicate tree
    (() => {
      const body = `tree ${TREE}\ntree ${TREE}\n\nmsg`
      return {
        catSize: () => ({ code: 0, stdout: `${Buffer.byteLength(body)}\n` }),
        catCommit: () => ({ code: 0, stdout: body }),
      }
    })(),
    // Bad tree/parent header prefix
    (() => {
      const body = `tree bad\n\nmsg`
      return {
        catSize: () => ({ code: 0, stdout: `${Buffer.byteLength(body)}\n` }),
        catCommit: () => ({ code: 0, stdout: body }),
      }
    })(),
    (() => {
      const body = `tree ${TREE}\nparent bad\n\nmsg`
      return {
        catSize: () => ({ code: 0, stdout: `${Buffer.byteLength(body)}\n` }),
        catCommit: () => ({ code: 0, stdout: body }),
      }
    })(),
    // Missing tree header
    (() => {
      const body = `parent ${PARENT}\n\nmsg`
      return {
        catSize: () => ({ code: 0, stdout: `${Buffer.byteLength(body)}\n` }),
        catCommit: () => ({ code: 0, stdout: body }),
      }
    })(),
    // Source parent mismatch or merge commit
    (() => {
      const body = makeCommitObject(TREE, [PARENT, OTHER_TARGET])
      return {
        catSize: () => ({ code: 0, stdout: `${Buffer.byteLength(body)}\n` }),
        catCommit: () => ({ code: 0, stdout: body }),
      }
    })(),
    // targetHistory fails
    (() => {
      const body = makeCommitObject(TREE, [PARENT])
      return {
        catSize: () => ({ code: 0, stdout: `${Buffer.byteLength(body)}\n` }),
        catCommit: () => ({ code: 0, stdout: body }),
        targetHistory: { code: 1, stdout: '' },
      }
    })(),
    // Candidate has different parent count or different parent in commit object
    (() => {
      const src = makeCommitObject(TREE, [PARENT])
      const cand = makeCommitObject(TREE, [PARENT, OTHER_TARGET])
      return {
        catSize: id => ({
          code: 0,
          stdout: `${Buffer.byteLength(id === HEAD ? src : cand)}\n`,
        }),
        catCommit: id => ({ code: 0, stdout: id === HEAD ? src : cand }),
      }
    })(),
    (() => {
      const src = makeCommitObject(TREE, [PARENT])
      const cand = makeCommitObject(TREE, [OTHER_TARGET])
      return {
        catSize: id => ({
          code: 0,
          stdout: `${Buffer.byteLength(id === HEAD ? src : cand)}\n`,
        }),
        catCommit: id => ({ code: 0, stdout: id === HEAD ? src : cand }),
      }
    })(),
  ]

  for (const overrides of cases) {
    assert.equal(
      await hasExactCommitEquivalent({
        deadline: Date.now() + 10_000,
        head: HEAD,
        repoRoot,
        run: baseRun(overrides),
        targetCommit: TARGET,
      }),
      false,
    )
  }
})

test('hasExactCommitEquivalent stops cleanly when deadline expires mid-execution', async t => {
  withCleanGraftEnv(t)
  const repoRoot = makeTempRepo(t)
  const body = makeCommitObject(TREE, [PARENT])

  // Test deadline expiring at each stage via Date.now call count
  for (let expireAtCall = 1; expireAtCall <= 16; expireAtCall += 1) {
    let calls = 0
    t.mock.method(Date, 'now', () => {
      calls += 1
      return calls >= expireAtCall ? 2000 : 1000
    })

    const run: WorktreeCommand = async args => {
      if (args.includes('--is-shallow-repository')) {
        return { code: 0, stdout: 'false\n', stderr: '' }
      }
      if (args.includes('info/grafts')) {
        return { code: 0, stdout: '.git/info/grafts\n', stderr: '' }
      }
      if (args[1] === 'rev-list' && args[5] === HEAD) {
        return { code: 0, stdout: `${HEAD} ${PARENT}\n`, stderr: '' }
      }
      if (args[1] === 'rev-list' && args[5] === TARGET) {
        return { code: 0, stdout: `${TARGET} ${PARENT}\n`, stderr: '' }
      }
      if (args[1] === 'cat-file' && args[2] === '-s') {
        return { code: 0, stdout: `${Buffer.byteLength(body)}\n`, stderr: '' }
      }
      if (args[1] === 'cat-file' && args[2] === 'commit') {
        return { code: 0, stdout: body, stderr: '' }
      }
      return { code: 1, stdout: '', stderr: '' }
    }

    assert.equal(
      await hasExactCommitEquivalent({
        deadline: 1500,
        head: HEAD,
        repoRoot,
        run,
        targetCommit: TARGET,
      }),
      false,
    )
  }
})
