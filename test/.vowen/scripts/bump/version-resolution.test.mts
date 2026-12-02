import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  changelogReservationFloor,
  hintReleaseVerdict,
  isPreparedBumpRelease,
  isUnpublishedTaggedBumpRelease,
  loadReleaseVersionPolicy,
  npmCandidateReservationFloor,
  priorBumpReservation,
  releaseVersionLevel,
  reservedBumpVersion,
  resolveBumpVersion,
  unpublishedChangelogReservation,
} from '../../../../.vowen/scripts/bump/version-resolution.mts'
import type { BumpVersionConfig } from '../../../../.vowen/scripts/bump/version-resolution.mts'

function makeConfig(
  overrides: Partial<BumpVersionConfig> = {},
): BumpVersionConfig {
  return {
    anchorDescription: 'v1.2.0',
    base: '1.2.0',
    commits: [],
    manifestVersion: '1.2.0',
    placeholderVersion: undefined,
    releaseAs: undefined,
    versionPolicy: undefined,
    ...overrides,
  }
}

test('isPreparedBumpRelease checks releaseAs, hint, version advance, and changelog section', () => {
  const changelog = '# Changelog\n\n## 1.3.0\n\n- feat: something\n'
  assert.equal(
    isPreparedBumpRelease({
      base: '1.2.0',
      changelog,
      manifestVersion: '1.3.0',
      releaseAs: undefined,
    }),
    true,
  )
  assert.equal(
    isPreparedBumpRelease({
      base: '1.2.0',
      changelog,
      manifestVersion: '1.3.0',
      releaseAs: 'minor',
    }),
    false,
  )
  assert.equal(
    isPreparedBumpRelease({
      base: '1.2.0',
      changelog: '# Changelog\n\n## 1.3.0-prerelease\n',
      manifestVersion: '1.3.0-prerelease',
      releaseAs: undefined,
    }),
    false,
  )
  assert.equal(
    isPreparedBumpRelease({
      base: '1.3.0',
      changelog,
      manifestVersion: '1.3.0',
      releaseAs: undefined,
    }),
    false,
  )
  assert.equal(
    isPreparedBumpRelease({
      base: '1.2.0',
      changelog: '# Changelog\n\n## 1.2.0\n',
      manifestVersion: '1.3.0',
      releaseAs: undefined,
    }),
    false,
  )
})

test('isUnpublishedTaggedBumpRelease requires all tag, changelog, and unpublished conditions', () => {
  const baseInput = {
    anchorKind: 'tag',
    anchorVersion: '1.3.0',
    changelog: '# Changelog\n\n## 1.3.0\n',
    commitCount: 0,
    headSha: 'abc123',
    manifestVersion: '1.3.0',
    publishedTimeMap: { '1.2.0': '2026-01-01T00:00:00Z' },
    releaseAs: undefined,
    tagSha: 'abc123',
    writeOnly: true,
  }
  assert.equal(isUnpublishedTaggedBumpRelease(baseInput), true)
  assert.equal(
    isUnpublishedTaggedBumpRelease({ ...baseInput, writeOnly: false }),
    false,
  )
  assert.equal(
    isUnpublishedTaggedBumpRelease({ ...baseInput, releaseAs: 'patch' }),
    false,
  )
  assert.equal(
    isUnpublishedTaggedBumpRelease({ ...baseInput, anchorKind: 'commit' }),
    false,
  )
  assert.equal(
    isUnpublishedTaggedBumpRelease({ ...baseInput, anchorVersion: '1.2.0' }),
    false,
  )
  assert.equal(
    isUnpublishedTaggedBumpRelease({ ...baseInput, commitCount: 1 }),
    false,
  )
  assert.equal(
    isUnpublishedTaggedBumpRelease({ ...baseInput, headSha: 'def456' }),
    false,
  )
  assert.equal(
    isUnpublishedTaggedBumpRelease({
      ...baseInput,
      anchorVersion: '1.3.0-prerelease',
      changelog: '## 1.3.0-prerelease\n',
      manifestVersion: '1.3.0-prerelease',
    }),
    false,
  )
  assert.equal(
    isUnpublishedTaggedBumpRelease({
      ...baseInput,
      changelog: '## 1.2.0\n',
    }),
    false,
  )
  assert.equal(
    isUnpublishedTaggedBumpRelease({
      ...baseInput,
      publishedTimeMap: undefined,
    }),
    false,
  )
  assert.equal(
    isUnpublishedTaggedBumpRelease({
      ...baseInput,
      publishedTimeMap: { '1.3.0': '2026-01-02T00:00:00Z' },
    }),
    false,
  )
})

test('unpublishedChangelogReservation resolves candidate, hinted, and exact versions', () => {
  const changelog = '# Changelog\n\n## 1.3.0-beta.1\n\n## 1.3.0\n'
  assert.equal(
    unpublishedChangelogReservation({
      changelog,
      manifestVersion: '1.3.0-beta.1',
      publishedVersion: '1.2.0',
      releaseAs: undefined,
      reservedVersion: '1.3.0-beta.1',
      writeOnly: true,
    }),
    '1.3.0-beta.1',
  )
  assert.equal(
    unpublishedChangelogReservation({
      changelog,
      manifestVersion: '1.3.0-prerelease',
      publishedVersion: '1.2.0',
      releaseAs: undefined,
      reservedVersion: '1.3.0',
      writeOnly: true,
    }),
    '1.3.0',
  )
  assert.equal(
    unpublishedChangelogReservation({
      changelog,
      manifestVersion: '1.3.0',
      publishedVersion: '1.2.0',
      releaseAs: undefined,
      reservedVersion: '1.3.0',
      writeOnly: true,
    }),
    '1.3.0',
  )
  assert.equal(
    unpublishedChangelogReservation({
      changelog,
      manifestVersion: 'not-a-version',
      publishedVersion: '1.2.0',
      releaseAs: undefined,
      reservedVersion: '1.3.0',
      writeOnly: true,
    }),
    undefined,
  )
  assert.equal(
    unpublishedChangelogReservation({
      changelog,
      manifestVersion: '1.3.0',
      publishedVersion: '1.2.0',
      releaseAs: undefined,
      reservedVersion: '1.3.0',
      writeOnly: false,
    }),
    undefined,
  )
  assert.equal(
    unpublishedChangelogReservation({
      changelog,
      manifestVersion: '1.3.0',
      publishedVersion: '1.2.0',
      releaseAs: 'minor',
      reservedVersion: '1.3.0',
      writeOnly: true,
    }),
    undefined,
  )
  assert.equal(
    unpublishedChangelogReservation({
      changelog,
      manifestVersion: '1.3.0',
      publishedVersion: '1.2.0',
      releaseAs: undefined,
      reservedVersion: '1.4.0',
      writeOnly: true,
    }),
    undefined,
  )
  assert.equal(
    unpublishedChangelogReservation({
      changelog,
      manifestVersion: '1.3.0',
      publishedVersion: undefined,
      releaseAs: undefined,
      reservedVersion: '1.3.0',
      writeOnly: true,
    }),
    undefined,
  )
  assert.equal(
    unpublishedChangelogReservation({
      changelog,
      manifestVersion: '1.3.0',
      publishedVersion: '1.3.0',
      releaseAs: undefined,
      reservedVersion: '1.3.0',
      writeOnly: true,
    }),
    undefined,
  )
  assert.equal(
    unpublishedChangelogReservation({
      changelog: '## 1.2.0\n',
      manifestVersion: '1.3.0',
      publishedVersion: '1.2.0',
      releaseAs: undefined,
      reservedVersion: '1.3.0',
      writeOnly: true,
    }),
    undefined,
  )
})

test('reservedBumpVersion and floor helpers pick appropriate max section', () => {
  const changelog = [
    '# Changelog',
    '## 2.0.0-alpha.1',
    '## 1.4.0-rc.1',
    '## 1.3.0-beta.2',
    '## 1.2.0',
    '## 1.1.0',
  ].join('\n\n')

  assert.equal(
    reservedBumpVersion({
      changelog,
      manifestVersion: '1.2.0',
      writeOnly: false,
    }),
    undefined,
  )
  assert.equal(
    reservedBumpVersion({
      changelog,
      manifestVersion: '1.2.0',
      releaseAs: '1.4.0-rc.2',
      writeOnly: true,
    }),
    '1.4.0-rc.1',
  )
  assert.equal(
    reservedBumpVersion({
      changelog,
      manifestVersion: '1.4.0-rc.1',
      writeOnly: true,
    }),
    '1.4.0-rc.1',
  )
  assert.equal(
    reservedBumpVersion({
      changelog,
      manifestVersion: '1.2.0',
      writeOnly: true,
    }),
    '1.2.0',
  )

  assert.equal(
    npmCandidateReservationFloor(changelog, { beforeVersion: '1.4.0-rc.1' }),
    '1.3.0-beta.2',
  )
  assert.equal(npmCandidateReservationFloor('# Empty\n'), undefined)

  assert.equal(
    changelogReservationFloor(changelog, { beforeVersion: '1.2.0' }),
    '1.1.0',
  )
  assert.equal(changelogReservationFloor('# Empty\n'), undefined)

  assert.equal(priorBumpReservation(changelog, '2.0.0-prerelease'), '1.2.0')
  assert.equal(priorBumpReservation(changelog, '1.2.0'), '1.1.0')
})

test('hintReleaseVerdict validates hinted version against base', () => {
  assert.deepEqual(hintReleaseVerdict('1.3.0', '1.2.0'), { ok: true })
  const bad = hintReleaseVerdict('1.2.0', '1.2.0')
  assert.equal(bad.ok, false)
  if (!bad.ok) {
    assert.match(bad.reason, /not ahead of the last released version 1\.2\.0/)
  }
})

test('loadReleaseVersionPolicy reads release.versionPolicy from vowen.json in temp repo', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'version-resolution-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  assert.equal(loadReleaseVersionPolicy(dir), undefined)

  const configDir = path.join(dir, '.config', 'repo')
  mkdirSync(configDir, { recursive: true })
  const configPath = path.join(configDir, 'vowen.json')

  writeFileSync(configPath, JSON.stringify({}))
  assert.equal(loadReleaseVersionPolicy(dir), undefined)

  writeFileSync(configPath, JSON.stringify({ release: {} }))
  assert.equal(loadReleaseVersionPolicy(dir), undefined)

  writeFileSync(
    configPath,
    JSON.stringify({ release: { versionPolicy: 'semver' } }),
  )
  assert.equal(loadReleaseVersionPolicy(dir), 'semver')
})

test('releaseVersionLevel classifies major, minor, and patch transitions', () => {
  assert.equal(releaseVersionLevel('1.2.3', '2.0.0'), 'major')
  assert.equal(releaseVersionLevel('1.2.3', '1.3.0'), 'minor')
  assert.equal(releaseVersionLevel('1.2.3', '1.2.4'), 'patch')
})

test('resolveBumpVersion handles nightlyVersion branches', () => {
  const conflict = resolveBumpVersion(
    makeConfig({
      nightlyVersion: '1.2.1-nightly.20260101.1',
      releaseAs: 'patch',
    }),
  )
  assert.equal(conflict.kind, 'refuse')
  if (conflict.kind === 'refuse') {
    assert.match(conflict.message, /Nightly version conflicts/)
  }

  const invalidFormat = resolveBumpVersion(
    makeConfig({ nightlyVersion: '1.2.1-nightly.20260101.0' }),
  )
  assert.equal(invalidFormat.kind, 'refuse')
  if (invalidFormat.kind === 'refuse') {
    assert.match(invalidFormat.message, /Invalid nightly version/)
  }

  const notAhead = resolveBumpVersion(
    makeConfig({ base: '1.2.1', nightlyVersion: '1.2.1-nightly.20260101.1' }),
  )
  assert.equal(notAhead.kind, 'refuse')

  const majorWithoutHint = resolveBumpVersion(
    makeConfig({
      manifestVersion: '1.2.0',
      nightlyVersion: '2.0.0-nightly.20260101.1',
    }),
  )
  assert.equal(majorWithoutHint.kind, 'refuse')
  if (majorWithoutHint.kind === 'refuse') {
    assert.match(majorWithoutHint.message, /Major nightlies require/)
  }

  const majorWithHint = resolveBumpVersion(
    makeConfig({
      manifestVersion: '2.0.0-prerelease',
      nightlyVersion: '2.0.0-nightly.20260101.1',
    }),
  )
  assert.deepEqual(majorWithHint, {
    kind: 'resolved',
    level: 'major',
    levelLabel: undefined,
    logLines: [
      'Current release: 1.2.0.',
      'Nightly target: 2.0.0-nightly.20260101.1.',
    ],
    nextVersion: '2.0.0-nightly.20260101.1',
  })

  const patchNightly = resolveBumpVersion(
    makeConfig({ nightlyVersion: '1.2.1-nightly.20260101.2' }),
  )
  assert.deepEqual(patchNightly, {
    kind: 'resolved',
    level: 'patch',
    levelLabel: undefined,
    logLines: [
      'Current release: 1.2.0.',
      'Nightly target: 1.2.1-nightly.20260101.2.',
    ],
    nextVersion: '1.2.1-nightly.20260101.2',
  })
})

test('resolveBumpVersion handles --release-as npm candidates, exact versions, levels, and errors', () => {
  const hintConflict = resolveBumpVersion(
    makeConfig({
      manifestVersion: '2.0.0-prerelease',
      releaseAs: '1.3.0-beta.1',
    }),
  )
  assert.equal(hintConflict.kind, 'refuse')
  if (hintConflict.kind === 'refuse') {
    assert.match(hintConflict.message, /conflicts with committed/)
  }

  const candidateNotAhead = resolveBumpVersion(
    makeConfig({
      base: '1.3.0',
      releaseAs: '1.3.0-rc.1',
    }),
  )
  assert.equal(candidateNotAhead.kind, 'refuse')
  if (candidateNotAhead.kind === 'refuse') {
    assert.match(candidateNotAhead.message, /does not advance/)
  }

  const majorCandidateWithoutHint = resolveBumpVersion(
    makeConfig({
      releaseAs: '2.0.0-beta.1',
    }),
  )
  assert.equal(majorCandidateWithoutHint.kind, 'refuse')
  if (majorCandidateWithoutHint.kind === 'refuse') {
    assert.match(majorCandidateWithoutHint.message, /Major release candidates/)
  }

  const majorCandidateWithHint = resolveBumpVersion(
    makeConfig({
      manifestVersion: '2.0.0-prerelease',
      releaseAs: '2.0.0-rc.1',
    }),
  )
  assert.deepEqual(majorCandidateWithHint, {
    kind: 'resolved',
    level: 'major',
    levelLabel: undefined,
    logLines: [
      'Current release: 1.2.0.',
      '--release-as names the exact landing version 2.0.0-rc.1.',
    ],
    nextVersion: '2.0.0-rc.1',
  })

  const minorCandidate = resolveBumpVersion(
    makeConfig({
      releaseAs: '1.3.0-beta.1',
    }),
  )
  assert.equal(minorCandidate.kind, 'resolved')
  if (minorCandidate.kind === 'resolved') {
    assert.equal(minorCandidate.nextVersion, '1.3.0-beta.1')
    assert.equal(minorCandidate.level, 'minor')
  }

  const majorFlag = resolveBumpVersion(makeConfig({ releaseAs: 'major' }))
  assert.equal(majorFlag.kind, 'refuse')

  const minorFlag = resolveBumpVersion(makeConfig({ releaseAs: 'minor' }))
  assert.deepEqual(minorFlag, {
    kind: 'resolved',
    level: 'minor',
    levelLabel: undefined,
    logLines: ['Current release: 1.2.0.'],
    nextVersion: '1.3.0',
  })

  const patchFlag = resolveBumpVersion(makeConfig({ releaseAs: 'patch' }))
  assert.deepEqual(patchFlag, {
    kind: 'resolved',
    level: 'patch',
    levelLabel: undefined,
    logLines: ['Current release: 1.2.0.'],
    nextVersion: '1.2.1',
  })

  const exactNotAhead = resolveBumpVersion(makeConfig({ releaseAs: '1.2.0' }))
  assert.equal(exactNotAhead.kind, 'refuse')
  if (exactNotAhead.kind === 'refuse') {
    assert.match(exactNotAhead.message, /does not advance/)
  }

  const exactMajor = resolveBumpVersion(makeConfig({ releaseAs: '2.0.0' }))
  assert.equal(exactMajor.kind, 'refuse')
  if (exactMajor.kind === 'refuse') {
    assert.match(exactMajor.message, /advances the major release line/)
  }

  const exactValid = resolveBumpVersion(makeConfig({ releaseAs: '1.2.5' }))
  assert.deepEqual(exactValid, {
    kind: 'resolved',
    level: 'patch',
    levelLabel: undefined,
    logLines: [
      'Current release: 1.2.0.',
      '--release-as names the exact landing version 1.2.5.',
    ],
    nextVersion: '1.2.5',
  })

  const invalidReleaseAs = resolveBumpVersion(makeConfig({ releaseAs: 'foo' }))
  assert.equal(invalidReleaseAs.kind, 'refuse')
  if (invalidReleaseAs.kind === 'refuse') {
    assert.match(invalidReleaseAs.message, /--release-as must be/)
  }
})

test('resolveBumpVersion handles committed prerelease hints and placeholder defaults', () => {
  const nonPrereleaseMajorHint = resolveBumpVersion(
    makeConfig({ manifestVersion: '2.0.0-alpha.1' }),
  )
  assert.equal(nonPrereleaseMajorHint.kind, 'refuse')
  if (nonPrereleaseMajorHint.kind === 'refuse') {
    assert.match(nonPrereleaseMajorHint.message, /Major releases require/)
  }

  const staleHint = resolveBumpVersion(
    makeConfig({ base: '1.3.0', manifestVersion: '1.3.0-prerelease' }),
  )
  assert.equal(staleHint.kind, 'refuse')
  if (staleHint.kind === 'refuse') {
    assert.match(staleHint.message, /Version hint 1\.3\.0-prerelease/)
  }

  const validMajorHint = resolveBumpVersion(
    makeConfig({ manifestVersion: '2.0.0-prerelease' }),
  )
  assert.deepEqual(validMajorHint, {
    kind: 'resolved',
    level: 'major',
    levelLabel: undefined,
    logLines: [
      'Current release: 1.2.0.',
      'Version hint found: 2.0.0-prerelease → releasing as 2.0.0 (committed hint selects the release version).',
    ],
    nextVersion: '2.0.0',
  })

  const placeholderNotAhead = resolveBumpVersion(
    makeConfig({ placeholderVersion: '1.2.0' }),
  )
  assert.equal(placeholderNotAhead.kind, 'refuse')
  if (placeholderNotAhead.kind === 'refuse') {
    assert.match(placeholderNotAhead.message, /placeholder version/)
  }

  const placeholderMajor = resolveBumpVersion(
    makeConfig({ placeholderVersion: '2.0.0' }),
  )
  assert.equal(placeholderMajor.kind, 'refuse')
  if (placeholderMajor.kind === 'refuse') {
    assert.match(placeholderMajor.message, /Major releases require/)
  }

  const firstReleasePlaceholder = resolveBumpVersion(
    makeConfig({
      firstRelease: true,
      placeholderVersion: '0.1.0',
    }),
  )
  assert.deepEqual(firstReleasePlaceholder, {
    kind: 'resolved',
    level: 'minor',
    levelLabel: undefined,
    logLines: ['First release: no published base.'],
    nextVersion: '0.1.0',
  })

  const nonFirstPlaceholder = resolveBumpVersion(
    makeConfig({
      placeholderVersion: '1.5.0',
    }),
  )
  assert.deepEqual(nonFirstPlaceholder, {
    kind: 'resolved',
    level: 'minor',
    levelLabel: undefined,
    logLines: ['First release: no published base.'],
    nextVersion: '1.5.0',
  })

  const assistedPatch = resolveBumpVersion(
    makeConfig({
      assistedLevel: 'patch',
      placeholderVersion: '1.5.0',
    }),
  )
  assert.deepEqual(assistedPatch, {
    kind: 'resolved',
    level: 'patch',
    levelLabel: undefined,
    logLines: ['First release: no published base.'],
    nextVersion: '1.2.1',
  })

  const defaultMinor = resolveBumpVersion(makeConfig())
  assert.deepEqual(defaultMinor, {
    kind: 'resolved',
    level: 'minor',
    levelLabel: undefined,
    logLines: ['Current release: 1.2.0.'],
    nextVersion: '1.3.0',
  })
})
