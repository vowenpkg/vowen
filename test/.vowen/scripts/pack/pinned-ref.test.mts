import assert from 'node:assert/strict'
import test from 'node:test'

import {
  FULL_SHA_LENGTH,
  MIN_CONTENT_HASH_LENGTH,
  buildBranchLabel,
  formatPinComment,
  isBranchDateLabel,
  isContentAddressedName,
  isDigitRun,
  isFullSha,
  isLowercaseHex,
  isTagLabel,
  parsePinnedLine,
} from '../../../../.vowen/scripts/pack/pinned-ref.mts'

const VALID_SHA = '0123456789abcdef0123456789abcdef01234567'
const SECOND_SHA = 'fedcba9876543210fedcba9876543210fedcba98'

test('exported constants match pin format bounds', () => {
  assert.equal(FULL_SHA_LENGTH, 40)
  assert.equal(MIN_CONTENT_HASH_LENGTH, 7)
})

test('isLowercaseHex validates non-empty lowercase hex strings', () => {
  assert.equal(isLowercaseHex('0123456789abcdef'), true)
  assert.equal(isLowercaseHex(''), false)
  assert.equal(isLowercaseHex('0123456789ABCDEF'), false)
  assert.equal(isLowercaseHex('abcg'), false)
  assert.equal(isLowercaseHex('/'), false)
  assert.equal(isLowercaseHex(':'), false)
  assert.equal(isLowercaseHex('`'), false)
})

test('isDigitRun validates non-empty decimal digit strings', () => {
  assert.equal(isDigitRun('0123456789'), true)
  assert.equal(isDigitRun(''), false)
  assert.equal(isDigitRun('/'), false)
  assert.equal(isDigitRun(':'), false)
  assert.equal(isDigitRun('12a'), false)
})

test('isFullSha accepts only 40-char lowercase hex strings', () => {
  assert.equal(isFullSha(VALID_SHA), true)
  assert.equal(isFullSha(VALID_SHA.slice(0, 39)), false)
  assert.equal(isFullSha(`${VALID_SHA}a`), false)
  assert.equal(isFullSha(VALID_SHA.toUpperCase()), false)
})

test('isContentAddressedName checks trailing hash segment', () => {
  assert.equal(isContentAddressedName('0123456'), true)
  assert.equal(isContentAddressedName('build-abcdef0'), true)
  assert.equal(isContentAddressedName('pack_0123456789abcdef'), true)
  assert.equal(isContentAddressedName('artifact.fedcba9'), true)
  assert.equal(isContentAddressedName('012345'), false)
  assert.equal(isContentAddressedName('build-123456'), false)
  assert.equal(isContentAddressedName('build-'), false)
  assert.equal(isContentAddressedName('build-123456Z'), false)
  assert.equal(isContentAddressedName(''), false)
})

test('isTagLabel accepts v-prefixed dot-separated digit runs', () => {
  assert.equal(isTagLabel('v1'), true)
  assert.equal(isTagLabel('v3.2.1'), true)
  assert.equal(isTagLabel(''), false)
  assert.equal(isTagLabel('3.2.1'), false)
  assert.equal(isTagLabel('v'), false)
  assert.equal(isTagLabel('v3.2.'), false)
  assert.equal(isTagLabel('v3..1'), false)
  assert.equal(isTagLabel('v3.2.a'), false)
})

test('isBranchDateLabel and buildBranchLabel handle branch-plus-date stamps', () => {
  const label = buildBranchLabel('main', '2026-08-07')
  assert.equal(label, 'main 2026-08-07')
  assert.equal(isBranchDateLabel(label), true)
  assert.equal(isBranchDateLabel('release/v1 2026-11-29'), true)
  assert.equal(isBranchDateLabel('main'), false)
  assert.equal(isBranchDateLabel('main 2026-08-07 extra'), false)
  assert.equal(isBranchDateLabel(' 2026-08-07'), false)
  assert.equal(isBranchDateLabel('main 2026-8-7'), false)
  assert.equal(isBranchDateLabel('main 2026/08/07'), false)
  assert.equal(isBranchDateLabel('main 2026-08-07x'), false)
})

test('formatPinComment formats hash and slash comment styles', () => {
  const pin = { label: 'v3.2.1', sha: VALID_SHA }
  assert.equal(formatPinComment(pin, 'hash'), `${VALID_SHA} # v3.2.1`)
  assert.equal(formatPinComment(pin, 'slash'), `${VALID_SHA} // v3.2.1`)
})

test('parsePinnedLine extracts sha and label across surfaces and formats', () => {
  assert.deepEqual(parsePinnedLine(`${VALID_SHA} # v3.2.1`), {
    label: 'v3.2.1',
    sha: VALID_SHA,
  })
  assert.deepEqual(parsePinnedLine(`${VALID_SHA} // main 2026-08-07  `), {
    label: 'main 2026-08-07',
    sha: VALID_SHA,
  })
  assert.deepEqual(parsePinnedLine(`  ref: ${VALID_SHA} # v1.0.0   `), {
    label: 'v1.0.0',
    sha: VALID_SHA,
  })
  assert.deepEqual(parsePinnedLine(`\t${SECOND_SHA} // v2.0.0`), {
    label: 'v2.0.0',
    sha: SECOND_SHA,
  })
  // Skips earlier marker with non-sha token and matches the subsequent valid pin.
  assert.deepEqual(parsePinnedLine(`note # prefix ${VALID_SHA} # v1.2.3`), {
    label: 'v1.2.3',
    sha: VALID_SHA,
  })
  assert.deepEqual(parsePinnedLine(`note # prefix ${SECOND_SHA} // v1.2.4`), {
    label: 'v1.2.4',
    sha: SECOND_SHA,
  })

  assert.equal(parsePinnedLine(''), undefined)
  assert.equal(parsePinnedLine(`${VALID_SHA} #   `), undefined)
  assert.equal(parsePinnedLine(`${VALID_SHA} //`), undefined)
  assert.equal(parsePinnedLine('shortsha # v1.0.0'), undefined)
  assert.equal(
    parsePinnedLine(`${VALID_SHA.toUpperCase()} # v1.0.0`),
    undefined,
  )
  assert.equal(parsePinnedLine(`${VALID_SHA} v1.0.0`), undefined)
})
