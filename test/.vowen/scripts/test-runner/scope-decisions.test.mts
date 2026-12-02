import assert from 'node:assert/strict'
import test from 'node:test'

import {
  decideCiScope,
  diffHeaderIsJsFamily,
  isCommentLineBody,
  isCommentOnlyDiff,
  isDiffMetadataLine,
  isTestIrrelevant,
  shouldDelegateWorkspace,
  shouldEscalate,
} from '../../../../.vowen/scripts/test-runner/scope-decisions.mts'

test('shouldEscalate matches config and resolution paths only', () => {
  assert.equal(shouldEscalate([]), false)
  assert.equal(
    shouldEscalate(['src/index.mts', '.config/custom.mts', 'scripts/a.mts']),
    false,
  )
  assert.equal(shouldEscalate(['packages/a/pnpm-lock.yaml']), false)

  const escalating = [
    'vitest.config.js',
    'vitest.config.mjs',
    'vitest.config.mts',
    'packages/a/vitest.config.ts',
    'vitest.json',
    'tsconfig.json',
    'packages/a/tsconfig.build.json',
    'package.json',
    'packages/a/package.json',
    'pnpm-lock.yaml',
    '.oxlintrc.json',
    '.oxfmtrc.json',
    'scripts/vowen/test.mts',
    'test/scripts/vowen/setup.mts',
    'packages/a/test/scripts/repo/setup.mts',
    'lockstep.schema.json',
  ]
  for (const filePath of escalating) {
    assert.equal(shouldEscalate(['src/ok.mts', filePath]), true, filePath)
  }
})

test('isTestIrrelevant recognizes docs, images, fonts, and repo metadata', () => {
  const irrelevant = [
    'README.md',
    'docs/guide.MD',
    'docs/intro.mdx',
    'notes.txt',
    'spec.adoc',
    'book.markdown',
    'manual.rst',
    'logo.png',
    'photo.jpg',
    'photo.jpeg',
    'icon.ico',
    'hero.webp',
    'hero.avif',
    'anim.gif',
    'diagram.svg',
    'font.woff',
    'font.woff2',
    'font.ttf',
    'font.otf',
    'font.eot',
    'LICENSE',
    'packages/a/LICENSE.MIT',
    '.gitignore',
    'packages/a/.gitattributes',
    '.github/CODEOWNERS',
  ]
  for (const filePath of irrelevant) {
    assert.equal(isTestIrrelevant(filePath), true, filePath)
  }

  assert.equal(isTestIrrelevant('src/index.mts'), false)
  assert.equal(isTestIrrelevant('package.json'), false)
})

test('isDiffMetadataLine, diffHeaderIsJsFamily, and isCommentLineBody classify diff lines', () => {
  assert.equal(isDiffMetadataLine('@@ -1,2 +1,2 @@'), true)
  assert.equal(isDiffMetadataLine('diff --git a/x.mts b/x.mts'), true)
  assert.equal(isDiffMetadataLine('index abc..def 100644'), true)
  assert.equal(isDiffMetadataLine('+const x = 1'), false)

  assert.equal(diffHeaderIsJsFamily('+++ b/src/app.mts'), true)
  assert.equal(diffHeaderIsJsFamily('--- a/src/app.tsx'), true)
  assert.equal(diffHeaderIsJsFamily('+++ src/app.cjs'), true)
  assert.equal(diffHeaderIsJsFamily('--- a/README.md'), false)
  assert.equal(diffHeaderIsJsFamily('+++ /dev/null'), undefined)
  assert.equal(diffHeaderIsJsFamily('--- /dev/null'), undefined)

  assert.equal(isCommentLineBody('// line comment'), true)
  assert.equal(isCommentLineBody('/* block open'), true)
  assert.equal(isCommentLineBody('* block continue'), true)
  assert.equal(isCommentLineBody('*/'), true)
  assert.equal(isCommentLineBody('const x = 1'), false)
  assert.equal(isCommentLineBody(''), false)
})

test('isCommentOnlyDiff requires unambiguous JS/TS comment-only changes', () => {
  assert.equal(isCommentOnlyDiff(''), false)
  assert.equal(
    isCommentOnlyDiff(
      'diff --git a/src/a.mts b/src/a.mts\n--- a/src/a.mts\n+++ b/src/a.mts\n@@ -1 +1 @@\n unchanged context',
    ),
    false,
  )

  const jsCommentOnly = [
    'diff --git a/src/a.mts b/src/a.mts',
    'index 111..222 100644',
    '--- a/src/a.mts',
    '+++ b/src/a.mts',
    '@@ -1,3 +1,5 @@',
    ' export const a = 1',
    '+',
    '+// updated comment',
    '-/* old block',
    '- * line',
    '- */',
  ].join('\r\n')
  assert.equal(isCommentOnlyDiff(jsCommentOnly), true)

  const addedJsCommentFile = [
    '--- /dev/null',
    '+++ b/src/new.mts',
    '@@ -0,0 +1 @@',
    '+// only a comment',
  ].join('\n')
  assert.equal(isCommentOnlyDiff(addedJsCommentFile), true)

  const deletedJsCommentFile = [
    '--- a/src/old.mts',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-// removed comment',
  ].join('\n')
  assert.equal(isCommentOnlyDiff(deletedJsCommentFile), true)

  const nonJsFile = [
    '--- a/docs/a.md',
    '+++ b/docs/a.md',
    '@@ -1 +1 @@',
    '+// looks like comment in markdown',
  ].join('\n')
  assert.equal(isCommentOnlyDiff(nonJsFile), false)

  const mixedCodeAndComment = [
    '--- a/src/a.mts',
    '+++ b/src/a.mts',
    '@@ -1 +1,2 @@',
    '+// comment',
    '+export const x = 2',
  ].join('\n')
  assert.equal(isCommentOnlyDiff(mixedCodeAndComment), false)
})

test('decideCiScope falls back to all on uncertainty and narrows on safe changes', () => {
  assert.deepEqual(
    decideCiScope('origin/main', ['src/a.mts'], { diffFailed: true }),
    {
      files: [],
      mode: 'all',
      reason: 'the diff command failed, so the changed set is unknown',
    },
  )

  assert.deepEqual(decideCiScope('', ['src/a.mts']), {
    files: [],
    mode: 'all',
    reason: 'no base ref to diff against (shallow clone or detached HEAD)',
  })

  assert.deepEqual(decideCiScope('origin/main', []), {
    files: [],
    mode: 'all',
    reason:
      'no files changed since origin/main, which is more likely a bad range than an empty branch',
  })

  assert.deepEqual(
    decideCiScope('origin/main', ['src/a.mts', 'package.json']),
    {
      files: [],
      mode: 'all',
      reason:
        'a config or resolution file changed, which the module graph cannot see',
    },
  )

  assert.deepEqual(
    decideCiScope('origin/main', ['README.md', 'assets/logo.svg']),
    {
      files: [],
      mode: 'skip',
      reason: '2 changed file(s) are docs or assets, which no test reaches',
    },
  )

  const commentDiff = [
    '--- a/src/a.mts',
    '+++ b/src/a.mts',
    '@@ -1 +1 @@',
    '+// note',
  ].join('\n')
  assert.deepEqual(
    decideCiScope('origin/main', ['src/a.mts'], { diffText: commentDiff }),
    {
      files: [],
      mode: 'skip',
      reason: 'the diff changes only comments, which no test observes',
    },
  )

  const codeDiff = [
    '--- a/src/a.mts',
    '+++ b/src/a.mts',
    '@@ -1 +1 @@',
    '+export const b = 2',
  ].join('\n')
  assert.deepEqual(
    decideCiScope('origin/main', ['src/a.mts'], { diffText: codeDiff }),
    {
      files: ['src/a.mts'],
      mode: 'related',
      reason: '1 file(s) changed since origin/main',
    },
  )
})

test('shouldDelegateWorkspace delegates only non-staged runs without root vitest config', () => {
  assert.equal(
    shouldDelegateWorkspace('all', {
      rootVitestConfigExists: false,
      workspaceManifestExists: true,
    }),
    true,
  )
  assert.equal(
    shouldDelegateWorkspace('staged', {
      rootVitestConfigExists: false,
      workspaceManifestExists: true,
    }),
    false,
  )
  assert.equal(
    shouldDelegateWorkspace('all', {
      rootVitestConfigExists: true,
      workspaceManifestExists: true,
    }),
    false,
  )
  assert.equal(
    shouldDelegateWorkspace('all', {
      rootVitestConfigExists: false,
      workspaceManifestExists: false,
    }),
    false,
  )
})
