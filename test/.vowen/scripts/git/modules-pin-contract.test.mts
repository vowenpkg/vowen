import assert from 'node:assert/strict'
import test from 'node:test'

import {
  describePinContract,
  entriesMissingPinLabel,
  entrySatisfiesPinContract,
  parseGitmodulesEntries,
  PIN_ANNOTATION_PREFIXES,
  PIN_CONTRACT,
  PIN_LABEL_RE,
} from '../../../../.vowen/scripts/git/modules-pin-contract.mts'

const SAMPLE_SHA =
  '55978d14606877dcb1ffd9d2b789fde4fac5355709eec9913e870b65d94f1f33'

test('PIN_LABEL_RE matches valid slug-v<version> labels including dotted slugs', () => {
  assert.equal(PIN_LABEL_RE.test('# yoga-v3.2.1'), true)
  assert.equal(PIN_LABEL_RE.test('# llama.cpp-v26.7.0'), true)
  assert.equal(
    PIN_LABEL_RE.test(`# node-v26.7.0 (2026-08-05) sha256:${SAMPLE_SHA}`),
    true,
  )
  assert.equal(PIN_LABEL_RE.test('# a-v1'), true)
  assert.equal(PIN_LABEL_RE.test('# yoga-3.2.1'), false)
  assert.equal(PIN_LABEL_RE.test('# -v1.0.0'), false)
  assert.equal(PIN_LABEL_RE.test('# foo-v'), false)
  assert.equal(PIN_LABEL_RE.test('# no-release-tag: snapshot'), false)
})

test('PIN_ANNOTATION_PREFIXES and PIN_CONTRACT expose expected contract metadata', () => {
  assert.deepEqual(PIN_ANNOTATION_PREFIXES, [
    'no-release-tag:',
    'full-checkout:',
  ])
  assert.equal(PIN_CONTRACT.length, 3)
  assert.equal(PIN_CONTRACT.filter(rule => rule.required).length, 1)
  assert.equal(PIN_CONTRACT[2]?.required, true)
})

test('parseGitmodulesEntries captures contiguous comments above each submodule across LF and CRLF', () => {
  const text = [
    '# unrelated top comment',
    '',
    '# no-release-tag: upstream publishes no tags',
    '# yoga-v3.2.1',
    `# yoga-v3.2.1 (2026-08-05) sha256:${SAMPLE_SHA}`,
    '[submodule "deps/yoga"]',
    '\tpath = deps/yoga',
    '',
    '  [submodule "deps/llama.cpp"]  ',
    '\tpath = deps/llama.cpp',
    '',
    '# bare-only-v1.0.0',
    '[submodule "deps/bare"]',
    '\tpath = deps/bare',
  ].join('\r\n')

  const entries = parseGitmodulesEntries(text)
  assert.equal(entries.length, 3)
  assert.deepEqual(entries[0], {
    name: 'deps/yoga',
    line: 6,
    commentsAbove: [
      '# no-release-tag: upstream publishes no tags',
      '# yoga-v3.2.1',
      `# yoga-v3.2.1 (2026-08-05) sha256:${SAMPLE_SHA}`,
    ],
  })
  assert.deepEqual(entries[1], {
    name: 'deps/llama.cpp',
    line: 9,
    commentsAbove: [],
  })
  assert.deepEqual(entries[2], {
    name: 'deps/bare',
    line: 13,
    commentsAbove: ['# bare-only-v1.0.0'],
  })
})

test('parseGitmodulesEntries handles entry on first line and empty input', () => {
  assert.deepEqual(parseGitmodulesEntries(''), [])
  assert.deepEqual(
    parseGitmodulesEntries('[submodule "first"]\npath = first'),
    [
      {
        name: 'first',
        line: 1,
        commentsAbove: [],
      },
    ],
  )
})

test('entrySatisfiesPinContract checks only the nearest comment line', () => {
  assert.equal(
    entrySatisfiesPinContract({
      name: 'none',
      line: 1,
      commentsAbove: [],
    }),
    false,
  )
  assert.equal(
    entrySatisfiesPinContract({
      name: 'wrong-nearest',
      line: 3,
      commentsAbove: ['# yoga-v3.2.1', '# full-checkout: needed'],
    }),
    false,
  )
  assert.equal(
    entrySatisfiesPinContract({
      name: 'valid-trimmed',
      line: 3,
      commentsAbove: ['# full-checkout: needed', '# llama.cpp-v26.7.0   '],
    }),
    true,
  )
})

test('entriesMissingPinLabel returns only entries violating the contract', () => {
  const text = [
    `# node-v26.7.0 (2026-08-05) sha256:${SAMPLE_SHA}`,
    '[submodule "deps/node"]',
    '\tpath = deps/node',
    '',
    '# missing-prefix-1.0.0',
    '[submodule "deps/bad"]',
    '\tpath = deps/bad',
    '',
    '[submodule "deps/uncommented"]',
    '\tpath = deps/uncommented',
  ].join('\n')

  const missing = entriesMissingPinLabel(text)
  assert.deepEqual(
    missing.map(e => e.name),
    ['deps/bad', 'deps/uncommented'],
  )
})

test('describePinContract formats all rules, regex, and annotation prefixes', () => {
  const prose = describePinContract()
  assert.match(prose, /^The \.gitmodules pin-comment contract/)
  assert.match(prose, /OPTIONAL {2}Any number of annotation lines/)
  assert.match(prose, /REQUIRED {2}The line IMMEDIATELY above/)
  assert.match(prose, /Why: /)
  assert.match(prose, /e\.g\. # yoga-v3\.2\.1/)
  assert.match(prose, /Required shape: \/\^#/)
  assert.match(
    prose,
    /Annotation prefixes: no-release-tag:, full-checkout: \(each optional\)/,
  )
})
