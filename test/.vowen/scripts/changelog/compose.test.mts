import assert from 'node:assert/strict'
import test from 'node:test'

import {
  UNRELEASED_HEADING,
  changelogHeading,
  changelogSectionHasEntries,
  composeChangelogReleaseSection,
  composeChangelogSectionFromCommits,
  mergeChangelogUnreleased,
  parseChangelogSectionBullets,
  promoteChangelogUnreleasedSection,
  unionChangelogSections,
  withChangelogEntry,
} from '../../../../.vowen/scripts/changelog/compose.mts'

test('changelogHeading formats release links for stable versions only', () => {
  assert.equal(
    changelogHeading('1.2.3', '2026-03-01', 'https://github.com/org/repo'),
    '## [1.2.3](https://github.com/org/repo/releases/tag/v1.2.3) - 2026-03-01',
  )
  assert.equal(
    changelogHeading('1.2.3-rc.1', '2026-03-01', 'https://github.com/org/repo'),
    '## 1.2.3-rc.1 - 2026-03-01',
  )
  assert.equal(
    changelogHeading('1.2.3', '2026-03-01', undefined),
    '## 1.2.3 - 2026-03-01',
  )
})

test('composeChangelogSectionFromCommits groups commits, handles breaking and dev scopes', () => {
  const output = composeChangelogSectionFromCommits({
    commits: [
      {
        breaking: false,
        description: 'add feature',
        hash: '1',
        scope: 'cli',
        type: 'feat',
      },
      {
        breaking: false,
        description: 'second feature',
        hash: '2',
        scope: undefined,
        type: 'feat',
      },
      {
        breaking: false,
        description: 'ignored chore',
        hash: '3',
        scope: undefined,
        type: 'chore',
      },
      {
        breaking: true,
        description: 'breaking chore',
        hash: '4',
        scope: undefined,
        type: 'chore',
      },
      {
        breaking: false,
        description: 'update workflow',
        hash: '5',
        scope: 'ci',
        type: 'fix',
      },
    ],
    date: '2026-03-01',
    repoUrl: 'https://github.com/org/repo',
    version: '1.2.0',
  })

  assert.equal(
    output,
    [
      '## [1.2.0](https://github.com/org/repo/releases/tag/v1.2.0) - 2026-03-01',
      '### Added\n\n- **`cli`** — add feature\n- second feature',
      '### Changed\n\n- _breaking chore_',
      '### Internal\n\n- **`ci`** — update workflow',
    ].join('\n\n'),
  )

  const customHeading = composeChangelogSectionFromCommits({
    commits: [],
    date: '2026-03-01',
    heading: '## Custom',
    repoUrl: undefined,
    version: '1.2.0',
  })
  assert.equal(customHeading, '## Custom')
})

test('changelogSectionHasEntries, withChangelogEntry, and parseChangelogSectionBullets work as expected', () => {
  assert.equal(changelogSectionHasEntries('## [Unreleased]\n\nNothing'), false)
  assert.equal(changelogSectionHasEntries('```md\n- code\n```'), false)
  assert.equal(changelogSectionHasEntries('### Added\n\n- real entry'), true)

  assert.equal(
    withChangelogEntry('## 1.0.0 - 2026-01-01', 'manual note'),
    '## 1.0.0 - 2026-01-01\n\n### Changed\n\n- manual note',
  )

  const parsed = parseChangelogSectionBullets(
    '### Added\n\n- a\n- b\n\n### Fixed\n\n- c',
  )
  assert.deepEqual(
    [...parsed.entries()],
    [
      ['Added', ['- a', '- b']],
      ['Fixed', ['- c']],
    ],
  )
})

test('unionChangelogSections merges sections and deduplicates identical bullets', () => {
  const primary = '### Added\n\n- item 1\n- item 2\n\n### Fixed\n\n- bug 1'
  const secondary =
    '### Added\n\n- item 2\n- item 3\n\n### Security\n\n- patch 1'

  assert.equal(
    unionChangelogSections('## 1.0.0 - 2026-01-01', primary, secondary),
    [
      '## 1.0.0 - 2026-01-01',
      '### Added\n\n- item 1\n- item 2\n- item 3',
      '### Fixed\n\n- bug 1',
      '### Security\n\n- patch 1',
    ].join('\n\n'),
  )
})

test('mergeChangelogUnreleased inserts, appends, merges, or no-ops when empty', () => {
  const baseWithVersion = '# Changelog\n\n## 1.0.0 - 2026-01-01\n\n- init\n'
  assert.equal(
    mergeChangelogUnreleased(baseWithVersion, '### Added\n\nNo bullets'),
    baseWithVersion,
  )

  assert.equal(
    mergeChangelogUnreleased('# Changelog\n', '### Added\n\n- new item'),
    `# Changelog\n\n${UNRELEASED_HEADING}\n\n### Added\n\n- new item\n`,
  )

  assert.equal(
    mergeChangelogUnreleased(baseWithVersion, '### Added\n\n- new item'),
    `# Changelog\n\n${UNRELEASED_HEADING}\n\n### Added\n\n- new item\n\n## 1.0.0 - 2026-01-01\n\n- init\n`,
  )

  const withExistingUnreleased = [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    '### Added',
    '',
    '- existing item',
    '',
    '## 1.0.0 - 2026-01-01',
    '',
    '- init',
    '',
  ].join('\n')
  assert.equal(
    mergeChangelogUnreleased(
      withExistingUnreleased,
      '### Added\n\n- new item\n- existing item',
    ),
    [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '### Added',
      '',
      '- new item',
      '- existing item',
      '',
      '## 1.0.0 - 2026-01-01',
      '',
      '- init',
      '',
    ].join('\n'),
  )
})

test('promoteChangelogUnreleasedSection promotes non-empty unreleased section or returns undefined', () => {
  assert.equal(
    promoteChangelogUnreleasedSection(
      '# Changelog\n\n## 1.0.0 - 2026-01-01\n',
      '## 1.1.0',
    ),
    undefined,
  )

  assert.equal(
    promoteChangelogUnreleasedSection(
      '# Changelog\n\n## [Unreleased]\n\n_TBD_\n\n## 1.0.0 - 2026-01-01\n',
      '## 1.1.0',
    ),
    undefined,
  )

  const promoted = promoteChangelogUnreleasedSection(
    '# Changelog\n\n## [Unreleased]\n\n### Added\n\n- item\n\n## 1.0.0 - 2026-01-01\n',
    '## 1.1.0 - 2026-02-01',
  )
  assert.deepEqual(promoted, {
    changelog: '# Changelog\n\n## 1.0.0 - 2026-01-01\n',
    section: '## 1.1.0 - 2026-02-01\n\n### Added\n\n- item',
  })
})

test('composeChangelogReleaseSection handles fresh, existing dated/undated, and unreleased promotion', () => {
  const commit = {
    breaking: false,
    description: 'from commit',
    hash: 'abc',
    scope: undefined,
    type: 'feat',
  }

  const fresh = composeChangelogReleaseSection({
    changelog: '# Changelog\n\n## 1.0.0 - 2026-01-01\n',
    commits: [commit],
    date: '2026-03-01',
    repoUrl: 'https://github.com/org/repo',
    version: '1.1.0',
    versionHeading:
      '## [1.1.0](https://github.com/org/repo/releases/tag/v1.1.0) - 2026-03-01',
  })
  assert.equal(fresh.promotedUnreleased, false)
  assert.equal(fresh.baseChangelog, '# Changelog\n\n## 1.0.0 - 2026-01-01\n')
  assert.equal(
    fresh.section,
    '## [1.1.0](https://github.com/org/repo/releases/tag/v1.1.0) - 2026-03-01\n\n### Added\n\n- from commit',
  )

  const existingDated = composeChangelogReleaseSection({
    changelog: [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '### Fixed',
      '',
      '- unreleased fix',
      '',
      '## [1.1.0](https://github.com/org/repo/releases/tag/v1.1.0) - 2026-02-15',
      '',
      '### Added',
      '',
      '- hand written',
      '',
      '## 1.0.0 - 2026-01-01',
      '',
    ].join('\n'),
    commits: [commit],
    date: '2026-03-01',
    repoUrl: 'https://github.com/org/repo',
    version: '1.1.0',
    versionHeading:
      '## [1.1.0](https://github.com/org/repo/releases/tag/v1.1.0) - 2026-03-01',
  })
  assert.equal(existingDated.promotedUnreleased, true)
  assert.equal(
    existingDated.baseChangelog,
    '# Changelog\n\n## 1.0.0 - 2026-01-01\n',
  )
  assert.equal(
    existingDated.section,
    [
      '## [1.1.0](https://github.com/org/repo/releases/tag/v1.1.0) - 2026-02-15',
      '### Added\n\n- from commit\n- hand written',
      '### Fixed\n\n- unreleased fix',
    ].join('\n\n'),
  )

  const existingUndated = composeChangelogReleaseSection({
    changelog: '# Changelog\n\n## 1.1.0\n\n### Added\n\n- existing bullet\n',
    commits: [commit],
    date: '2026-03-01',
    repoUrl: undefined,
    version: '1.1.0',
    versionHeading: '## 1.1.0 - 2026-03-01',
  })
  assert.equal(existingUndated.promotedUnreleased, false)
  assert.equal(
    existingUndated.section,
    '## 1.1.0 - 2026-03-01\n\n### Added\n\n- from commit\n- existing bullet',
  )
})
