import assert from 'node:assert/strict'
import test from 'node:test'

import {
  VOWEN_CANONICAL_END_SENTINEL,
  VOWEN_CANONICAL_SPLICE_FILES,
  hasVowenCanonicalEndSentinel,
  isVowenCanonicalSpliceFile,
  spliceVowenCanonicalContent,
} from '../../../../.vowen/scripts/fs/vowen-canonical-splice.mts'

test('VOWEN_CANONICAL_END_SENTINEL and VOWEN_CANONICAL_SPLICE_FILES expose expected constants', () => {
  assert.equal(
    VOWEN_CANONICAL_END_SENTINEL,
    ['#vowen', 'canonical', 'end'].join('-'),
  )
  assert.deepEqual(VOWEN_CANONICAL_SPLICE_FILES, [
    '.config/oxlintrc.json',
    '.config/.prettierignore',
    '.npmrc',
  ])
})

test('isVowenCanonicalSpliceFile gates designated repo-relative paths across separators', () => {
  for (const relPath of VOWEN_CANONICAL_SPLICE_FILES) {
    assert.equal(isVowenCanonicalSpliceFile(relPath), true)
  }
  assert.equal(isVowenCanonicalSpliceFile('.config\\oxlintrc.json'), true)
  assert.equal(isVowenCanonicalSpliceFile('.config\\.prettierignore'), true)
  assert.equal(isVowenCanonicalSpliceFile('./.npmrc'), true)

  assert.equal(isVowenCanonicalSpliceFile('.config/other.json'), false)
  assert.equal(isVowenCanonicalSpliceFile('package.json'), false)
  assert.equal(isVowenCanonicalSpliceFile(''), false)
})

test('hasVowenCanonicalEndSentinel checks for the end sentinel token', () => {
  assert.equal(
    hasVowenCanonicalEndSentinel(
      `# header\n# ${VOWEN_CANONICAL_END_SENTINEL}\n`,
    ),
    true,
  )
  assert.equal(
    hasVowenCanonicalEndSentinel(`["${VOWEN_CANONICAL_END_SENTINEL}"]`),
    true,
  )
  assert.equal(hasVowenCanonicalEndSentinel('# no sentinel here\n'), false)
  assert.equal(hasVowenCanonicalEndSentinel('#vowen-canonical'), false)
  assert.equal(hasVowenCanonicalEndSentinel(''), false)
})

test('spliceVowenCanonicalContent falls back to whole source when either side lacks sentinel', () => {
  const withSentinel = `head\n# ${VOWEN_CANONICAL_END_SENTINEL}\ntail\n`
  const withoutSentinel = 'plain content without marker\n'

  assert.equal(
    spliceVowenCanonicalContent(withoutSentinel, withSentinel),
    withoutSentinel,
  )
  assert.equal(
    spliceVowenCanonicalContent(withSentinel, withoutSentinel),
    withSentinel,
  )
  assert.equal(
    spliceVowenCanonicalContent(withoutSentinel, withoutSentinel),
    withoutSentinel,
  )
})

test('spliceVowenCanonicalContent preserves target tail byte-for-byte after end sentinel', () => {
  const source = `# v2 head\n# ${VOWEN_CANONICAL_END_SENTINEL}\n# source default\n`
  const target = `# v1 head\n# ${VOWEN_CANONICAL_END_SENTINEL}\n# local override\nfoo=bar\n`

  assert.equal(
    spliceVowenCanonicalContent(source, target),
    `# v2 head\n# ${VOWEN_CANONICAL_END_SENTINEL}\n# local override\nfoo=bar\n`,
  )

  const emptyTargetTail = `# v1 head\n# ${VOWEN_CANONICAL_END_SENTINEL}`
  assert.equal(
    spliceVowenCanonicalContent(source, emptyTargetTail),
    `# v2 head\n# ${VOWEN_CANONICAL_END_SENTINEL}`,
  )
})

test('spliceVowenCanonicalContent includes closing quote in JSON sentinel boundary and splits on first sentinel', () => {
  const source = `{"ignorePatterns":["a","${VOWEN_CANONICAL_END_SENTINEL}","${VOWEN_CANONICAL_END_SENTINEL}"]}`
  const target = `{"ignorePatterns":["old","${VOWEN_CANONICAL_END_SENTINEL}","local/*","${VOWEN_CANONICAL_END_SENTINEL}"]}`

  assert.equal(
    spliceVowenCanonicalContent(source, target),
    `{"ignorePatterns":["a","${VOWEN_CANONICAL_END_SENTINEL}","local/*","${VOWEN_CANONICAL_END_SENTINEL}"]}`,
  )
})

test('spliceVowenCanonicalContent grafts source repo seed onto unseeded target tail', () => {
  const jsonSource = `{"ignorePatterns":["a","${VOWEN_CANONICAL_END_SENTINEL}","<repo>","</repo>"]}`
  const jsonTarget = `{"ignorePatterns":["old","${VOWEN_CANONICAL_END_SENTINEL}","dist/**"]}`

  assert.equal(
    spliceVowenCanonicalContent(jsonSource, jsonTarget),
    `{"ignorePatterns":["a","${VOWEN_CANONICAL_END_SENTINEL}","<repo>","</repo>","dist/**"]}`,
  )

  const lineSource = `registry=https://example.test/\n# ${VOWEN_CANONICAL_END_SENTINEL}\n# <repo>\n# </repo>\n`
  const lineTarget = `registry=https://old.test/\n# ${VOWEN_CANONICAL_END_SENTINEL}\n@scope:registry=https://local.test/\n`

  assert.equal(
    spliceVowenCanonicalContent(lineSource, lineTarget),
    `registry=https://example.test/\n# ${VOWEN_CANONICAL_END_SENTINEL}\n# <repo>\n# </repo>\n@scope:registry=https://local.test/\n`,
  )
})

test('spliceVowenCanonicalContent leaves target tail untouched when it already has a repo region', () => {
  const source = `head-new\n# ${VOWEN_CANONICAL_END_SENTINEL}\n# <repo>\n# </repo>\n`
  const target = `head-old\n# ${VOWEN_CANONICAL_END_SENTINEL}\n# <repo>\ncustom=1\n# </repo>\n`

  assert.equal(
    spliceVowenCanonicalContent(source, target),
    `head-new\n# ${VOWEN_CANONICAL_END_SENTINEL}\n# <repo>\ncustom=1\n# </repo>\n`,
  )
})

test('spliceVowenCanonicalContent yields empty seed when source tail has <repo> without </repo>', () => {
  const source = `head-new\n# ${VOWEN_CANONICAL_END_SENTINEL}\n# <repo>\n# unclosed\n`
  const target = `head-old\n# ${VOWEN_CANONICAL_END_SENTINEL}\nlocal=1\n`

  assert.equal(
    spliceVowenCanonicalContent(source, target),
    `head-new\n# ${VOWEN_CANONICAL_END_SENTINEL}\nlocal=1\n`,
  )
})
