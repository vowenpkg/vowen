import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SECTION_ORDER,
  TYPE_TO_SECTION,
  renderBullet,
  renderSectionMap,
  unreleasedRange,
} from '../../../../.vowen/scripts/changelog/render.mts'

test('TYPE_TO_SECTION and SECTION_ORDER have expected mappings', () => {
  assert.deepEqual(SECTION_ORDER, ['Added', 'Changed', 'Fixed'])
  assert.equal(TYPE_TO_SECTION.feat, 'Added')
  assert.equal(TYPE_TO_SECTION.fix, 'Fixed')
  assert.equal(TYPE_TO_SECTION.perf, 'Changed')
  assert.equal(TYPE_TO_SECTION.revert, 'Changed')
  assert.equal(Object.getPrototypeOf(TYPE_TO_SECTION), null)
})

test('renderBullet formats scopes, breaking changes, and markdown escaping', () => {
  assert.equal(
    renderBullet({
      breaking: false,
      description: 'add a<b & c> with `code`, *star*, _under_, \\slash',
      hash: '1',
      scope: undefined,
      type: 'feat',
    }),
    '- add a&lt;b &amp; c&gt; with \\`code\\`, \\*star\\*, \\_under\\_, \\\\slash',
  )

  assert.equal(
    renderBullet({
      breaking: true,
      description: 'drop old API & flags',
      hash: '2',
      scope: 'cli<v1>&core',
      type: 'feat',
    }),
    '- **`cli&lt;v1&gt;&amp;core`** — _drop old API &amp; flags_',
  )
})

test('unreleasedRange locates level-2 heading boundaries and ignores fenced code', () => {
  assert.equal(
    unreleasedRange(['# Changelog', '', '## 1.0.0'], '## [Unreleased]'),
    undefined,
  )

  const lines = [
    '# Changelog',
    '',
    '```md',
    '## [Unreleased]',
    '```',
    '',
    '## [unreleased]  ',
    '',
    '### Added',
    '',
    '- item',
    '',
    '## 1.0.0 - 2026-01-01',
    '- old',
  ]
  assert.deepEqual(unreleasedRange(lines, '## [Unreleased]'), {
    end: 12,
    start: 6,
  })

  const trailingLines = ['# Changelog', '', '## [Unreleased]', '', '- pending']
  assert.deepEqual(unreleasedRange(trailingLines, '## [Unreleased]'), {
    end: 5,
    start: 2,
  })
})

test('renderSectionMap orders standard sections first, skips empty ones, and appends custom sections', () => {
  const map = new Map<string, string[]>([
    ['Internal', ['- chore one']],
    ['Fixed', ['- fix one']],
    ['Changed', []],
    ['Added', ['- feat one', '- feat two']],
    ['Security', ['- sec one']],
  ])

  assert.equal(
    renderSectionMap('## 1.2.3 - 2026-01-01', map),
    [
      '## 1.2.3 - 2026-01-01',
      '### Added\n\n- feat one\n- feat two',
      '### Fixed\n\n- fix one',
      '### Internal\n\n- chore one',
      '### Security\n\n- sec one',
    ].join('\n\n'),
  )

  assert.equal(renderSectionMap('## Empty', new Map()), '## Empty')
})
