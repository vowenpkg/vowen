import assert from 'node:assert/strict'
import test from 'node:test'

import {
  commentReviewPathEligible,
  parseCommentReviewScope,
  validCommentRevision,
} from '../../../../.vowen/scripts/comment-review/scope.mts'

test('commentReviewPathEligible filters excluded directories and generated suffixes', () => {
  assert.equal(commentReviewPathEligible('src/app.ts'), true)
  assert.equal(commentReviewPathEligible('.vowen/scripts/run.mts'), true)
  assert.equal(commentReviewPathEligible('src/distributable/file.ts'), true)
  assert.equal(commentReviewPathEligible('src/my-vendor/file.ts'), true)

  for (const excluded of [
    'dist/index.js',
    'packages/a/dist/index.js',
    'packages/a/dist',
    'node_modules/pkg/index.js',
    'upstream/lib.rs',
    'vendor/mod.go',
    'vendored/mod.c',
    'generated/types.ts',
    'src/generated/types.ts',
    'src/schema.generated.ts',
    'public/bundle.min.js',
  ]) {
    assert.equal(
      commentReviewPathEligible(excluded),
      false,
      `expected ${excluded} to be excluded`,
    )
  }
})

test('validCommentRevision accepts plain refs and rejects operators or long names', () => {
  assert.equal(validCommentRevision('main'), true)
  assert.equal(validCommentRevision('v1.2.3-rc.1'), true)
  assert.equal(validCommentRevision('feature/foo_bar'), true)
  assert.equal(validCommentRevision('0123456789abcdef'), true)
  assert.equal(validCommentRevision('a'.repeat(128)), true)

  assert.equal(validCommentRevision(''), false)
  assert.equal(validCommentRevision('-dash'), false)
  assert.equal(validCommentRevision('.dot'), false)
  assert.equal(validCommentRevision('/slash'), false)
  assert.equal(validCommentRevision('a'.repeat(129)), false)
  assert.equal(validCommentRevision('main..HEAD'), false)
  assert.equal(validCommentRevision('main@{0}'), false)
  assert.equal(validCommentRevision('main~1'), false)
  assert.equal(validCommentRevision('main^'), false)
  assert.equal(validCommentRevision('two words'), false)
})

test('parseCommentReviewScope resolves modified, all, staged, and revision scopes', () => {
  assert.deepEqual(parseCommentReviewScope([]), { kind: 'modified' })
  assert.deepEqual(parseCommentReviewScope(['--send']), { kind: 'modified' })
  assert.deepEqual(parseCommentReviewScope(['--all']), { kind: 'all' })
  assert.deepEqual(parseCommentReviewScope(['--staged']), { kind: 'staged' })
  assert.deepEqual(
    parseCommentReviewScope(['--base', 'origin/main', '--head', 'HEAD']),
    { base: 'origin/main', head: 'HEAD', kind: 'revision' },
  )
})

test('parseCommentReviewScope rejects multiple, incomplete, or unsafe scopes', () => {
  assert.throws(() => parseCommentReviewScope(['--all', '--staged']), {
    message: /multiple scopes/,
  })
  assert.throws(
    () =>
      parseCommentReviewScope(['--all', '--base', 'main', '--head', 'HEAD']),
    { message: /multiple scopes/ },
  )
  assert.throws(() => parseCommentReviewScope(['--staged', '--head', 'HEAD']), {
    message: /multiple scopes/,
  })

  for (const args of [
    ['--base', 'main'],
    ['--head', 'HEAD'],
    ['--base', 'main', '--head'],
    ['--base', '--head', 'HEAD'],
    ['--base', 'main', '--head', '--send'],
  ]) {
    assert.throws(() => parseCommentReviewScope(args), {
      message: /incomplete revision pair/,
    })
  }

  assert.throws(
    () => parseCommentReviewScope(['--base', 'main..HEAD', '--head', 'HEAD']),
    { message: /unsafe revision/ },
  )
  assert.throws(
    () => parseCommentReviewScope(['--base', 'main', '--head', 'HEAD@{1}']),
    { message: /unsafe revision/ },
  )
})
