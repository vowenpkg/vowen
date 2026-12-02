import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyCanonicalReplacements } from '../../../../../../../template/base/universal/.git-hooks/_shared/canonical/replacements.mts'

const SOURCE = 'template/base/universal/file.txt'

function makePatch(body: string, source = SOURCE): Uint8Array {
  return Buffer.from(
    [
      `diff --git a/${source} b/${source}`,
      'index 1111111..2222222 100644',
      `--- a/${source}`,
      `+++ b/${source}`,
      body,
    ].join('\n'),
  )
}

test('applyCanonicalReplacements applies unique runs across hunks regardless of line numbers', () => {
  const content = Buffer.from('one\ntwo\nthree\nfour\nfive\nsix\n')
  const patch = makePatch(
    [
      '@@ -99,4 +99,5 @@',
      ' one',
      '-two',
      '+TWO',
      ' three',
      '-four',
      '+FOUR_A',
      '+FOUR_B',
      '@@ -200,2 +201,2 @@',
      '-five',
      '+FIVE',
      ' six',
      '',
    ].join('\n'),
  )
  const updated = applyCanonicalReplacements(content, patch)
  assert.ok(updated)
  assert.equal(
    Buffer.from(updated).toString('utf8'),
    'one\nTWO\nthree\nFOUR_A\nFOUR_B\nFIVE\nsix\n',
  )
})

test('applyCanonicalReplacements supports omitted hunk counts and no-newline markers', () => {
  const replaceUnterminated = applyCanonicalReplacements(
    Buffer.from('alpha\nomega'),
    makePatch(
      [
        '@@ -1 +1,2 @@',
        '-omega',
        '\\ No newline at end of file',
        '+OMEGA',
        '+tail',
        '',
      ].join('\n'),
    ),
  )
  assert.ok(replaceUnterminated)
  assert.equal(
    Buffer.from(replaceUnterminated).toString('utf8'),
    'alpha\nOMEGA\ntail\n',
  )

  const produceUnterminated = applyCanonicalReplacements(
    Buffer.from('alpha\nomega\n'),
    makePatch(
      ['@@ -1 +1 @@', '-omega', '+OMEGA', '\\ No newline at end of file'].join(
        '\n',
      ),
    ),
  )
  assert.ok(produceUnterminated)
  assert.equal(
    Buffer.from(produceUnterminated).toString('utf8'),
    'alpha\nOMEGA',
  )

  const contextUnterminated = applyCanonicalReplacements(
    Buffer.from('alpha\nomega'),
    makePatch(
      [
        '@@ -1,2 +1,2 @@',
        '-alpha',
        '+ALPHA',
        ' omega',
        '\\ No newline at end of file',
      ].join('\n'),
    ),
  )
  assert.ok(contextUnterminated)
  assert.equal(
    Buffer.from(contextUnterminated).toString('utf8'),
    'ALPHA\nomega',
  )
})

test('applyCanonicalReplacements rejects invalid UTF-8, NUL bytes, and bad patch structure', () => {
  const validPatch = makePatch('@@ -1 +1 @@\n-old\n+new\n')
  assert.equal(
    applyCanonicalReplacements(Buffer.from('old\0\n'), validPatch),
    undefined,
  )
  assert.equal(
    applyCanonicalReplacements(Buffer.from([0xff, 0xfe]), validPatch),
    undefined,
  )
  assert.equal(
    applyCanonicalReplacements(
      Buffer.from('old\n'),
      Buffer.from('diff --git a/x b/x\n\0'),
    ),
    undefined,
  )
  assert.equal(
    applyCanonicalReplacements(Buffer.from('old\n'), Buffer.from([0xff, 0xfe])),
    undefined,
  )
  assert.equal(
    applyCanonicalReplacements(
      Buffer.from('old\n'),
      Buffer.from('not a git diff\n'),
    ),
    undefined,
  )
  assert.equal(
    applyCanonicalReplacements(
      Buffer.from('old\n'),
      Buffer.from(
        `diff --git a/${SOURCE} b/${SOURCE}\nnew mode 100755\n--- a/${SOURCE}\n+++ b/${SOURCE}\n@@ -1 +1 @@\n-old\n+new\n`,
      ),
    ),
    undefined,
  )
})

test('applyCanonicalReplacements rejects malformed hunks and non-unique or misaligned runs', () => {
  // Malformed @@ header
  assert.equal(
    applyCanonicalReplacements(
      Buffer.from('old\n'),
      makePatch('@@ bad-header\n-old\n+new\n'),
    ),
    undefined,
  )

  // Pure insertion run (no '-' line before context/end)
  assert.equal(
    applyCanonicalReplacements(
      Buffer.from('keep\n'),
      makePatch('@@ -1 +1,2 @@\n+inserted\n keep\n'),
    ),
    undefined,
  )

  // No-newline marker without a preceding '-', '+', or ' ' line
  assert.equal(
    applyCanonicalReplacements(
      Buffer.from('old\n'),
      makePatch('@@ -1 +1 @@\n\\ No newline at end of file\n-old\n+new\n'),
    ),
    undefined,
  )

  // Unexpected hunk line prefix
  assert.equal(
    applyCanonicalReplacements(
      Buffer.from('old\n'),
      makePatch('@@ -1 +1 @@\n?unexpected\n'),
    ),
    undefined,
  )

  // Hunk line count mismatch
  assert.equal(
    applyCanonicalReplacements(
      Buffer.from('old\n'),
      makePatch('@@ -1,2 +1,1 @@\n-old\n+new\n'),
    ),
    undefined,
  )

  // Context-only hunk (zero replacement runs)
  assert.equal(
    applyCanonicalReplacements(
      Buffer.from('same\n'),
      makePatch('@@ -1,1 +1,1 @@\n same\n'),
    ),
    undefined,
  )

  // Missing target text
  assert.equal(
    applyCanonicalReplacements(
      Buffer.from('other\n'),
      makePatch('@@ -1 +1 @@\n-old\n+new\n'),
    ),
    undefined,
  )

  // Match starts mid-line instead of line boundary
  assert.equal(
    applyCanonicalReplacements(
      Buffer.from('prefix old\n'),
      makePatch('@@ -1 +1 @@\n-old\n+new\n'),
    ),
    undefined,
  )

  // Duplicate target text (not unique)
  assert.equal(
    applyCanonicalReplacements(
      Buffer.from('old\nold\n'),
      makePatch('@@ -1 +1 @@\n-old\n+new\n'),
    ),
    undefined,
  )

  // Unterminated run matching before EOF
  assert.equal(
    applyCanonicalReplacements(
      Buffer.from('old\nsuffix\n'),
      makePatch('@@ -1 +1 @@\n-old\n\\ No newline at end of file\n+new\n'),
    ),
    undefined,
  )
})
