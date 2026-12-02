import assert from 'node:assert/strict'
import test from 'node:test'

import {
  dropChangelogUnreleasedSections,
  extractChangelogVersionSection,
  hasChangelogVersionSection,
  insertChangelogVersionSection,
  listChangelogVersionSections,
  removeChangelogVersionSection,
} from '../../../../.vowen/scripts/changelog/sections.mts'

const SAMPLE_CHANGELOG = `# Changelog

## [Unreleased]

### Added

- pending item

## [1.2.0](https://github.com/org/repo/releases/tag/v1.2.0) - 2026-02-01

### Added

- feature b

## v1.1.0-rc.1

### Fixed

- prerelease fix

## 1.0.0 - 2026-01-01

### Added

- initial release
`

test('hasChangelogVersionSection matches exact versions across heading formats', () => {
  assert.equal(hasChangelogVersionSection(SAMPLE_CHANGELOG, '1.2.0'), true)
  assert.equal(hasChangelogVersionSection(SAMPLE_CHANGELOG, '1.1.0-rc.1'), true)
  assert.equal(hasChangelogVersionSection(SAMPLE_CHANGELOG, '1.0.0'), true)
  assert.equal(hasChangelogVersionSection(SAMPLE_CHANGELOG, '1.2'), false)
  assert.equal(hasChangelogVersionSection(SAMPLE_CHANGELOG, '1.2.1'), false)

  const fenced = '```md\n## 9.9.9 - 2026-01-01\n```\n'
  assert.equal(hasChangelogVersionSection(fenced, '9.9.9'), false)
})

test('listChangelogVersionSections returns semver versions from level-2 headings', () => {
  assert.deepEqual(listChangelogVersionSections(SAMPLE_CHANGELOG), [
    '1.2.0',
    '1.1.0-rc.1',
    '1.0.0',
  ])
})

test('removeChangelogVersionSection removes matching section or leaves unmatched intact', () => {
  assert.equal(
    removeChangelogVersionSection(SAMPLE_CHANGELOG, '9.9.9'),
    SAMPLE_CHANGELOG,
  )

  const removedMiddle = removeChangelogVersionSection(
    SAMPLE_CHANGELOG,
    '1.1.0-rc.1',
  )
  assert.equal(hasChangelogVersionSection(removedMiddle, '1.1.0-rc.1'), false)
  assert.equal(hasChangelogVersionSection(removedMiddle, '1.2.0'), true)
  assert.equal(hasChangelogVersionSection(removedMiddle, '1.0.0'), true)

  const removedEnd = removeChangelogVersionSection(SAMPLE_CHANGELOG, '1.0.0')
  assert.equal(hasChangelogVersionSection(removedEnd, '1.0.0'), false)
  assert.equal(hasChangelogVersionSection(removedEnd, '1.2.0'), true)
})

test('extractChangelogVersionSection extracts section, date, and remainder', () => {
  assert.equal(
    extractChangelogVersionSection(SAMPLE_CHANGELOG, '9.9.9'),
    undefined,
  )

  const dated = extractChangelogVersionSection(SAMPLE_CHANGELOG, '1.2.0')
  assert.ok(dated)
  assert.equal(dated.date, '2026-02-01')
  assert.match(dated.section, /### Added\n\n- feature b$/)
  assert.equal(hasChangelogVersionSection(dated.changelog, '1.2.0'), false)

  const undated = extractChangelogVersionSection(SAMPLE_CHANGELOG, '1.1.0-rc.1')
  assert.ok(undated)
  assert.equal(undated.date, undefined)
  assert.match(undated.section, /^## v1\.1\.0-rc\.1/)
})

test('dropChangelogUnreleasedSections drops sections matching predicate', () => {
  const result = dropChangelogUnreleasedSections(SAMPLE_CHANGELOG, v =>
    v.includes('-'),
  )
  assert.deepEqual(result.dropped, ['1.1.0-rc.1'])
  assert.equal(hasChangelogVersionSection(result.text, '1.1.0-rc.1'), false)
  assert.equal(hasChangelogVersionSection(result.text, '1.2.0'), true)

  const none = dropChangelogUnreleasedSections(SAMPLE_CHANGELOG, () => false)
  assert.deepEqual(none.dropped, [])
  assert.equal(none.text, SAMPLE_CHANGELOG)
})

test('insertChangelogVersionSection inserts before first heading, appends when none, or skips duplicates', () => {
  const dupSection = '## 1.2.0 - 2026-02-01\n\n### Added\n\n- dup'
  assert.equal(
    insertChangelogVersionSection(SAMPLE_CHANGELOG, dupSection),
    SAMPLE_CHANGELOG,
  )

  const noHeadings = '# Changelog\n\nIntro text.   '
  const newSection = '## 2.0.0 - 2026-03-01\n\n### Added\n\n- major'
  assert.equal(
    insertChangelogVersionSection(noHeadings, newSection),
    '# Changelog\n\nIntro text.\n\n## 2.0.0 - 2026-03-01\n\n### Added\n\n- major\n',
  )

  const withHeading = '# Changelog\n\n## 1.0.0 - 2026-01-01\n\n- init\n'
  assert.equal(
    insertChangelogVersionSection(withHeading, newSection),
    '# Changelog\n\n## 2.0.0 - 2026-03-01\n\n### Added\n\n- major\n\n## 1.0.0 - 2026-01-01\n\n- init\n',
  )

  const nonVersionBlock = '### Notes\n\n- unversioned note'
  assert.equal(
    insertChangelogVersionSection(withHeading, nonVersionBlock),
    '# Changelog\n\n### Notes\n\n- unversioned note\n\n## 1.0.0 - 2026-01-01\n\n- init\n',
  )
})
