import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  canonicalHunksAreValid,
  selectCanonicalPatch,
} from '../../../../../../../template/base/universal/.git-hooks/_shared/canonical/patch.mts'

const SAMPLE_HEADER = [
  'diff --git a/template/base/universal/foo.txt b/template/base/universal/foo.txt',
  'index 1111111..2222222 100644',
  '--- a/template/base/universal/foo.txt',
  '+++ b/template/base/universal/foo.txt',
].join('\n')

const HUNK_ZERO = ['@@ -1,2 +1,2 @@', '-alpha', '+ALPHA', ' beta'].join('\n')
const HUNK_ONE = ['@@ -10,2 +10,2 @@', ' gamma', '-delta', '+DELTA'].join('\n')
const SAMPLE_PATCH = `${SAMPLE_HEADER}\n${HUNK_ZERO}\n${HUNK_ONE}\n`
const SOURCE_PATH = 'template/base/universal/foo.txt'

test('canonicalHunksAreValid validates strictly increasing non-negative safe integers up to 128', () => {
  assert.equal(canonicalHunksAreValid(null), false)
  assert.equal(canonicalHunksAreValid(undefined), false)
  assert.equal(canonicalHunksAreValid('0'), false)
  assert.equal(canonicalHunksAreValid({ 0: 0 }), false)
  assert.equal(canonicalHunksAreValid([]), false)
  assert.equal(canonicalHunksAreValid([-1]), false)
  assert.equal(canonicalHunksAreValid([0.5]), false)
  assert.equal(canonicalHunksAreValid([Number.NaN]), false)
  assert.equal(canonicalHunksAreValid([Number.POSITIVE_INFINITY]), false)
  assert.equal(canonicalHunksAreValid([0, 0]), false)
  assert.equal(canonicalHunksAreValid([2, 1]), false)
  assert.equal(
    canonicalHunksAreValid(Array.from({ length: 129 }, (_, index) => index)),
    false,
  )

  assert.equal(canonicalHunksAreValid([0]), true)
  assert.equal(canonicalHunksAreValid([0, 2, 5]), true)
  assert.equal(
    canonicalHunksAreValid(Array.from({ length: 128 }, (_, index) => index)),
    true,
  )
})

test('selectCanonicalPatch selects all or specific valid hunks', () => {
  const all = selectCanonicalPatch(SAMPLE_PATCH, SOURCE_PATH)
  assert.ok(all)
  assert.equal(Buffer.from(all).toString('utf8'), SAMPLE_PATCH)

  const secondOnly = selectCanonicalPatch(SAMPLE_PATCH, SOURCE_PATH, [1])
  assert.ok(secondOnly)
  assert.equal(
    Buffer.from(secondOnly).toString('utf8'),
    `${SAMPLE_HEADER}\n${HUNK_ONE}\n`,
  )

  const both = selectCanonicalPatch(SAMPLE_PATCH, SOURCE_PATH, [0, 1])
  assert.ok(both)
  assert.equal(Buffer.from(both).toString('utf8'), SAMPLE_PATCH)
})

test('selectCanonicalPatch rejects malformed, multi-file, mode-changing, or out-of-range patches', () => {
  assert.equal(selectCanonicalPatch(SAMPLE_PATCH, 'other/path.txt'), undefined)
  assert.equal(
    selectCanonicalPatch(
      `${SAMPLE_PATCH}diff --git a/other b/other\n--- a/other\n+++ b/other\n@@ -1 +1 @@\n-a\n+b\n`,
      SOURCE_PATH,
    ),
    undefined,
  )

  for (const disallowed of [
    'Binary files a/x and b/x differ',
    'GIT binary patch',
    'copy from a/x',
    'deleted file mode 100644',
    'new file mode 100644',
    'new mode 100755',
    'old mode 100644',
    'rename from a/x',
  ]) {
    const withDisallowed = `${SAMPLE_HEADER.replace('index 1111111..2222222 100644', disallowed)}\n${HUNK_ZERO}\n`
    assert.equal(selectCanonicalPatch(withDisallowed, SOURCE_PATH), undefined)
  }

  const missingFileMarkers = [
    `diff --git a/${SOURCE_PATH} b/${SOURCE_PATH}`,
    'index 1111111..2222222 100644',
    HUNK_ZERO,
  ].join('\n')
  assert.equal(selectCanonicalPatch(missingFileMarkers, SOURCE_PATH), undefined)

  assert.equal(
    selectCanonicalPatch(`${SAMPLE_HEADER}\n`, SOURCE_PATH),
    undefined,
  )
  assert.equal(selectCanonicalPatch(SAMPLE_PATCH, SOURCE_PATH, []), undefined)
  assert.equal(
    selectCanonicalPatch(SAMPLE_PATCH, SOURCE_PATH, [1, 0]),
    undefined,
  )
  assert.equal(selectCanonicalPatch(SAMPLE_PATCH, SOURCE_PATH, [2]), undefined)
})
