import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  captureDeliveryCandidate,
  deliveryGit,
  validateDeliveryPath,
} from '../../../../../.vowen/scripts/git/commit/candidate.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../..',
)
const CANDIDATE_PATH = path.join(
  REPO_ROOT,
  '.vowen/scripts/git/commit/candidate.mts',
)

function runGit(cwd: string, args: readonly string[]): string {
  const result = spawnSync('git', [...args], { cwd, encoding: 'utf8' })
  assert.equal(
    result.status,
    0,
    `git ${args.join(' ')} failed: ${result.stderr}`,
  )
  return result.stdout.trim()
}

function createTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-candidate-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  runGit(dir, ['init'])
  runGit(dir, ['config', 'user.name', 'Test User'])
  runGit(dir, ['config', 'user.email', 'test@example.com'])
  runGit(dir, ['config', 'commit.gpgsign', 'false'])
  writeFileSync(path.join(dir, 'tracked.txt'), 'initial\n')
  writeFileSync(path.join(dir, 'delete-me.txt'), 'bye\n')
  runGit(dir, ['add', 'tracked.txt', 'delete-me.txt'])
  runGit(dir, ['commit', '-m', 'init'])
  return dir
}

test('deliveryGit returns stdout on success and throws with details on failure', t => {
  const repo = createTempRepo(t)
  const branch = deliveryGit(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()
  assert.ok(branch.length > 0)

  assert.throws(
    () =>
      deliveryGit(repo, ['rev-parse', '--verify', 'refs/heads/no-such-branch']),
    /Delivery Git operation failed\. Where: rev-parse\. Saw: exit 128; wanted exit 0\./,
  )
})

test('validateDeliveryPath validates literal repo-relative files, symlinks, and tracked deletions', t => {
  const repo = createTempRepo(t)
  mkdirSync(path.join(repo, 'subdir'))
  symlinkSync('tracked.txt', path.join(repo, 'link.txt'))
  unlinkSync(path.join(repo, 'delete-me.txt'))

  assert.equal(validateDeliveryPath(repo, 'tracked.txt'), 'tracked.txt')
  assert.equal(validateDeliveryPath(repo, 'link.txt'), 'link.txt')
  assert.equal(validateDeliveryPath(repo, 'delete-me.txt'), 'delete-me.txt')

  const invalidPaths = [
    '',
    '/abs/path.txt',
    'nul\0byte',
    'glob*.txt',
    'glob?.txt',
    'glob[0].txt',
    'colon:path',
    'back\\slash',
    './tracked.txt',
    'a//b.txt',
    'a/../tracked.txt',
    '.',
    '..',
    '../outside.txt',
  ]
  for (const invalid of invalidPaths) {
    assert.throws(
      () => validateDeliveryPath(repo, invalid),
      /Invalid delivery path\./,
    )
  }

  assert.throws(
    () => validateDeliveryPath(repo, 'subdir'),
    /Invalid delivery scope\. Where: subdir\. Saw: non-file/,
  )

  assert.throws(
    () => validateDeliveryPath(repo, 'never-tracked.txt'),
    /Delivery Git operation failed\. Where: ls-files\./,
  )
})

test('captureDeliveryCandidate rejects empty scope, staged files, conflicts, and unchanged trees', t => {
  const repo = createTempRepo(t)

  assert.throws(
    () => captureDeliveryCandidate(repo, []),
    /Empty delivery scope\./,
  )

  assert.throws(
    () => captureDeliveryCandidate(repo, ['tracked.txt']),
    /Delivery is empty\. Where: selected paths\. Saw: unchanged tree/,
  )

  writeFileSync(path.join(repo, 'tracked.txt'), 'staged change\n')
  runGit(repo, ['add', 'tracked.txt'])
  assert.throws(
    () => captureDeliveryCandidate(repo, ['tracked.txt']),
    /Delivery index is occupied\. Where: selected paths\. Saw: staged changes/,
  )
  runGit(repo, ['reset', 'HEAD', '--', 'tracked.txt'])

  // Create an unmerged entry in the index using update-index --index-info
  const blobSha = runGit(repo, ['hash-object', '-w', 'tracked.txt'])
  const unmerged = spawnSync('git', ['update-index', '--index-info'], {
    cwd: repo,
    encoding: 'utf8',
    input: `100644 ${blobSha} 1\tconflict.txt\n100644 ${blobSha} 2\tconflict.txt\n`,
  })
  assert.equal(unmerged.status, 0, unmerged.stderr)
  writeFileSync(path.join(repo, 'other.txt'), 'new\n')
  assert.throws(
    () => captureDeliveryCandidate(repo, ['other.txt']),
    /Delivery has unresolved conflicts\. Where: index\. Saw: unmerged files/,
  )
})

test('captureDeliveryCandidate deduplicates, sorts, and captures tree via isolated index', t => {
  const repo = createTempRepo(t)
  writeFileSync(path.join(repo, 'tracked.txt'), 'updated\n')
  writeFileSync(path.join(repo, 'added.txt'), 'fresh\n')
  unlinkSync(path.join(repo, 'delete-me.txt'))

  const candidate = captureDeliveryCandidate(repo, [
    'added.txt',
    'tracked.txt',
    'delete-me.txt',
    'tracked.txt',
  ])
  assert.deepEqual(candidate.paths, [
    'added.txt',
    'delete-me.txt',
    'tracked.txt',
  ])
  assert.match(candidate.head, /^[0-9a-f]{40}$/)
  assert.match(candidate.tree, /^[0-9a-f]{40}$/)
  assert.notEqual(candidate.tree, candidate.head)
  // Shared index must remain clean (unstaged)
  assert.equal(runGit(repo, ['diff', '--cached', '--name-only']), '')
})

test('captureDeliveryCandidate validates head, headTree, and written tree object IDs', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-candidate-mock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(path.join(dir, 'file.txt'), 'hello\n')

  const hookPath = path.join(dir, 'hooks.mjs')
  const runnerPath = path.join(dir, 'runner.mjs')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/.vowen/scripts/git/exec.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function withIsolatedIndex(fn) { return fn() }
          export function gitSync(args) {
            const cmd = args[0]
            const mode = globalThis.__candidateMode
            if (cmd === 'diff' || cmd === 'ls-files' || cmd === 'read-tree' || cmd === 'add') {
              return { status: 0, stdout: undefined, stderr: undefined }
            }
            if (cmd === 'log') {
              if (mode === 'bad-head') return { status: 0, stdout: 'bad\\0' + 'a'.repeat(40), stderr: undefined }
              if (mode === 'empty-log') return { status: 0, stdout: '', stderr: undefined }
              return { status: 0, stdout: 'a'.repeat(40) + '\\0' + 'b'.repeat(40), stderr: undefined }
            }
            if (cmd === 'write-tree') {
              if (mode === 'bad-tree') return { status: 0, stdout: 'not-an-oid', stderr: undefined }
              return { status: 0, stdout: 'c'.repeat(40), stderr: undefined }
            }
            if (cmd === 'fail-no-stderr') {
              return { status: 2, stdout: undefined, stderr: undefined }
            }
            return { status: 1, stdout: '', stderr: 'unexpected' }
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )
  writeFileSync(
    runnerPath,
    `import assert from 'node:assert/strict'
import { captureDeliveryCandidate, deliveryGit } from ${JSON.stringify(CANDIDATE_PATH)}

const repo = ${JSON.stringify(dir)}

assert.throws(
  () => deliveryGit(repo, ['fail-no-stderr']),
  /Delivery Git operation failed\\. Where: fail-no-stderr\\. Saw: exit 2; wanted exit 0\\./,
)

globalThis.__candidateMode = 'bad-head'
assert.throws(
  () => captureDeliveryCandidate(repo, ['file.txt']),
  /Delivery identity is invalid\\./,
)

globalThis.__candidateMode = 'empty-log'
assert.throws(
  () => captureDeliveryCandidate(repo, ['file.txt']),
  /Delivery identity is invalid\\./,
)

globalThis.__candidateMode = 'bad-tree'
assert.throws(
  () => captureDeliveryCandidate(repo, ['file.txt']),
  /Delivery identity is invalid\\./,
)
`,
  )

  const result = spawnSync(
    process.execPath,
    ['--import', hookPath, runnerPath],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 0, result.stderr)
})
