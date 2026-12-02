import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  bumpSummaryLine,
  ensureReleaseSectionEntries,
  reclaimChangelogDrafts,
} from '../../../../.vowen/scripts/bump/release-section.mts'
import { UNRELEASED_HEADING } from '../../../../.vowen/scripts/changelog/compose.mts'
import { getDefaultLogger } from '../../../../.vowen/scripts/logger/default.mts'

const SAMPLE_CHANGELOG = [
  '# Changelog',
  '',
  '## [Unreleased]',
  '',
  '## [1.2.0](https://example.com/releases/tag/v1.2.0) - 2026-11-20',
  '',
  '### Added',
  '',
  '- draft feature',
  '',
  '## [1.1.0](https://example.com/releases/tag/v1.1.0) - 2026-11-01',
  '',
  '### Fixed',
  '',
  '- shipped fix',
  '',
].join('\n')

describe('reclaimChangelogDrafts', () => {
  it('returns changelog unchanged and logs nothing when no sections exceed base', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'bump-reclaim-noop-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const changelogPath = path.join(dir, 'CHANGELOG.md')
    writeFileSync(changelogPath, SAMPLE_CHANGELOG, 'utf8')

    const logger = getDefaultLogger()
    const logs: string[] = []
    t.mock.method(logger, 'log', (msg: string) => {
      logs.push(msg)
      return logger
    })

    const out = reclaimChangelogDrafts({
      base: '1.2.0',
      changelog: SAMPLE_CHANGELOG,
      changelogPath,
      writeMode: 'write',
    })

    assert.equal(out, SAMPLE_CHANGELOG)
    assert.deepEqual(logs, [])
  })

  it('drops draft sections above base in preview mode without writing to disk', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'bump-reclaim-preview-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const changelogPath = path.join(dir, 'CHANGELOG.md')
    writeFileSync(changelogPath, SAMPLE_CHANGELOG, 'utf8')

    const logger = getDefaultLogger()
    const logs: string[] = []
    t.mock.method(logger, 'log', (msg: string) => {
      logs.push(msg)
      return logger
    })

    const out = reclaimChangelogDrafts({
      base: '1.1.0',
      changelog: SAMPLE_CHANGELOG,
      changelogPath,
      writeMode: 'preview',
    })

    assert.doesNotMatch(out, /1\.2\.0/)
    assert.match(out, /1\.1\.0/)
    assert.equal(readFileSync(changelogPath, 'utf8'), SAMPLE_CHANGELOG)
    assert.equal(logs.length, 1)
    assert.match(logs[0]!, /Reclaiming 1 unreleased CHANGELOG draft section/)
    assert.match(logs[0]!, /1\.2\.0/)
  })

  it('writes reclaimed changelog in write mode even when the file is mirror-locked', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'bump-reclaim-write-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const changelogPath = path.join(dir, 'CHANGELOG.md')
    writeFileSync(changelogPath, SAMPLE_CHANGELOG, 'utf8')
    chmodSync(changelogPath, 0o444)
    t.after(() => {
      try {
        chmodSync(changelogPath, 0o644)
      } catch {
        // Ignore if already removed
      }
    })

    const logger = getDefaultLogger()
    const logs: string[] = []
    t.mock.method(logger, 'log', (msg: string) => {
      logs.push(msg)
      return logger
    })

    const out = reclaimChangelogDrafts({
      base: '1.1.0',
      changelog: SAMPLE_CHANGELOG,
      changelogPath,
      writeMode: 'write',
    })

    assert.doesNotMatch(out, /1\.2\.0/)
    assert.match(out, /1\.1\.0/)
    assert.equal(readFileSync(changelogPath, 'utf8'), out)
    assert.equal(statSync(changelogPath).mode & 0o777, 0o444)
    assert.equal(logs.length, 1)
  })
})

describe('ensureReleaseSectionEntries', () => {
  it('returns the section unchanged when it already has entries', () => {
    const section = '## 1.2.0 - 2026-11-28\n\n### Added\n\n- new command'
    assert.deepEqual(
      ensureReleaseSectionEntries({
        emptyChangelogEntry: undefined,
        nextVersion: '1.2.0',
        section,
      }),
      { kind: 'section', section },
    )
  })

  it('refuses an empty section when no fallback entry is supplied', () => {
    const emptySection = '## 1.2.0 - 2026-11-28'
    for (const emptyChangelogEntry of [undefined, '   ']) {
      const outcome = ensureReleaseSectionEntries({
        emptyChangelogEntry,
        nextVersion: '1.2.0',
        section: emptySection,
      })
      assert.equal(outcome.kind, 'refuse')
      if (outcome.kind === 'refuse') {
        assert.match(outcome.message, /1\.2\.0 has no user-visible entries/)
        assert.match(
          outcome.message,
          new RegExp(
            UNRELEASED_HEADING.replace('[', '\\[').replace(']', '\\]'),
          ),
        )
        assert.match(outcome.message, /--empty-changelog-entry/)
      }
    }
  })

  it('warns and injects the trimmed fallback entry when section has no entries', t => {
    const logger = getDefaultLogger()
    const warns: string[] = []
    t.mock.method(logger, 'warn', (msg: string) => {
      warns.push(msg)
      return logger
    })

    const outcome = ensureReleaseSectionEntries({
      emptyChangelogEntry: '  Internal tooling alignment  ',
      nextVersion: '1.2.0',
      section: '## 1.2.0 - 2026-11-28',
    })

    assert.deepEqual(outcome, {
      kind: 'section',
      section:
        '## 1.2.0 - 2026-11-28\n\n### Changed\n\n- Internal tooling alignment',
    })
    assert.equal(warns.length, 1)
    assert.match(warns[0]!, /Internal tooling alignment/)
  })
})

describe('bumpSummaryLine', () => {
  it('formats package name, release level, --release-as, and promoted unreleased flags', () => {
    assert.equal(
      bumpSummaryLine({
        anchorDescription: 'tag v1.1.0',
        commitCount: 4,
        currentVersion: '1.1.0',
        forcedByReleaseAs: true,
        level: 'patch',
        levelLabel: undefined,
        nextVersion: '1.1.1',
        packageName: '@vowen/cli',
        promotedUnreleased: true,
      }),
      '@vowen/cli: manifest version: 1.1.0; target version: 1.1.1 (release level: patch; selected via --release-as; 4 commit(s) since tag v1.1.0 + promoted [Unreleased])',
    )
  })

  it('uses fallback package label and custom levelLabel when provided', () => {
    assert.equal(
      bumpSummaryLine({
        anchorDescription: 'initial commit',
        commitCount: 1,
        currentVersion: '0.0.0',
        forcedByReleaseAs: false,
        level: undefined,
        levelLabel: 'first release',
        nextVersion: '0.1.0',
        packageName: undefined,
        promotedUnreleased: false,
      }),
      'package: manifest version: 0.0.0; target version: 0.1.0 (first release; 1 commit(s) since initial commit)',
    )
  })
})
