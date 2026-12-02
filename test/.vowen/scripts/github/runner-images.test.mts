import assert from 'node:assert/strict'
import test from 'node:test'

import {
  RUNNER_IMAGE_POLICY,
  hostedRunnerLabel,
  parseAdvertisedRunnerImages,
  parseRunnerImageReleases,
  planRunnerImagePolicy,
  type RunnerImagePolicy,
  type RunnerImageRelease,
  type RunnerImageRoleName,
} from '../../../../.vowen/scripts/github/runner-images.mts'

const SAMPLE_README = [
  '| Image | Architecture | YAML Label |',
  '| --- | --- | --- |',
  '| ![Ubuntu 24.04](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Factions%2Frunner-images%2Fmain%2Fimages%2Fubuntu%2Fubuntu24-Readme.json&raw%2Fubuntu24.json) | x64 | `ubuntu-24.04`, `ubuntu-latest` |',
  '| ![Ubuntu 26.04](https://img.shields.io/endpoint?url=raw%2Fubuntu26.json) | x64 | `ubuntu-26.04` |',
  '| ![Ubuntu 26.04 Beta](https://img.shields.io/endpoint?url=raw%2Fubuntu26-beta.json) | x64 | `ubuntu-26.04-beta` |',
  '| ![macOS 15](https://img.shields.io/endpoint?url=raw%2Fmacos-15-arm64.json) | arm64 | `macos-15`, `macos-15-large` |',
  '| ![macOS 26](https://img.shields.io/endpoint?url=raw%2Fmacos-26-arm64.json) | arm64 | `macos-26` |',
  '| ![macOS 14 Preview](https://img.shields.io/endpoint?url=raw%2Fmacos-14.json) | arm64 | `macos-14` |',
  '| ![macOS 13 Deprecated](https://img.shields.io/endpoint?url=raw%2Fmacos-13.json) | x64 | `macos-13` |',
  '| ![Windows 2025](https://img.shields.io/endpoint?url=raw%2Fwin25-vs2026.json) | x64 | `windows-2025`, `windows-latest` |',
  '| ![Ignored](https://img.shields.io/endpoint?url=raw%2Fother.json) | x86 | `ubuntu-22.04` |',
  '| ![Empty Labels](https://img.shields.io/endpoint?url=raw%2Fempty.json) | x64',
].join('\r\n')

test('hostedRunnerLabel returns configured labels and throws on unknown roles', () => {
  assert.equal(
    hostedRunnerLabel('linux-x64'),
    RUNNER_IMAGE_POLICY.roles['linux-x64']!.label,
  )
  assert.equal(
    hostedRunnerLabel('macos-arm64'),
    RUNNER_IMAGE_POLICY.roles['macos-arm64']!.label,
  )
  assert.equal(
    hostedRunnerLabel('windows-x64'),
    RUNNER_IMAGE_POLICY.roles['windows-x64']!.label,
  )
  assert.throws(
    () => hostedRunnerLabel('linux-arm64' as RunnerImageRoleName),
    /Unknown hosted runner role: linux-arm64/u,
  )
})

test('parseAdvertisedRunnerImages extracts stable arm64 and x64 labels and skips non-stable rows', () => {
  const images = parseAdvertisedRunnerImages(SAMPLE_README)
  assert.deepEqual(images, [
    {
      architecture: 'x64',
      channel: 'ubuntu24',
      label: 'ubuntu-24.04',
      os: 'ubuntu',
      variant: '',
      version: 24.04,
    },
    {
      architecture: 'x64',
      channel: 'ubuntu26',
      label: 'ubuntu-26.04',
      os: 'ubuntu',
      variant: '',
      version: 26.04,
    },
    {
      architecture: 'arm64',
      channel: 'macos-15-arm64',
      label: 'macos-15',
      os: 'macos',
      variant: '',
      version: 15,
    },
    {
      architecture: 'arm64',
      channel: 'macos-15-arm64',
      label: 'macos-15-large',
      os: 'macos',
      variant: '-large',
      version: 15,
    },
    {
      architecture: 'arm64',
      channel: 'macos-26-arm64',
      label: 'macos-26',
      os: 'macos',
      variant: '',
      version: 26,
    },
    {
      architecture: 'x64',
      channel: 'win25-vs2026',
      label: 'windows-2025',
      os: 'windows',
      variant: '',
      version: 2025,
    },
  ])
})

test('parseAdvertisedRunnerImages rejects missing channels and empty tables', () => {
  assert.throws(
    () =>
      parseAdvertisedRunnerImages(
        '| ![No Channel](https://example.com) | x64 | `ubuntu-24.04` |',
      ),
    /Runner metadata is incomplete/u,
  )
  assert.throws(
    () =>
      parseAdvertisedRunnerImages('# No table here\n| col1 | x86 | `foo` |'),
    /Runner metadata is empty/u,
  )
})

test('parseRunnerImageReleases validates release arrays and entries', () => {
  const valid: RunnerImageRelease[] = [
    {
      draft: false,
      prerelease: false,
      published_at: '2026-10-01T00:00:00Z',
      tag_name: 'ubuntu26/20261001.1',
    },
  ]
  assert.deepEqual(parseRunnerImageReleases(valid), valid)

  assert.throws(
    () => parseRunnerImageReleases({ not: 'an-array' }),
    /Saw a non-array/u,
  )

  for (const badEntry of [
    null,
    'string',
    {
      draft: false,
      prerelease: false,
      published_at: '2026-10-01T00:00:00Z',
      tag_name: 123,
    },
    {
      draft: false,
      prerelease: false,
      published_at: 123,
      tag_name: 'ubuntu26/1',
    },
    {
      draft: 'no',
      prerelease: false,
      published_at: '2026-10-01T00:00:00Z',
      tag_name: 'ubuntu26/1',
    },
    {
      draft: false,
      prerelease: 'no',
      published_at: '2026-10-01T00:00:00Z',
      tag_name: 'ubuntu26/1',
    },
    {
      draft: false,
      prerelease: false,
      published_at: 'not-a-date',
      tag_name: 'ubuntu26/1',
    },
  ]) {
    assert.throws(
      () => parseRunnerImageReleases([badEntry]),
      /Saw an incomplete record/u,
    )
  }
})

function basePolicy(): RunnerImagePolicy {
  return {
    locations: [],
    roles: {
      'linux-x64': {
        aliases: ['ubuntu-latest'],
        architecture: 'x64',
        channel: 'ubuntu24',
        label: 'ubuntu-24.04',
        os: 'ubuntu',
        previousLabels: ['ubuntu-22.04'],
        publishedAt: '2026-09-01T00:00:00Z',
        release: 'ubuntu24/20260901.1',
        variant: '',
      },
      'macos-arm64': {
        aliases: ['macos-latest'],
        architecture: 'arm64',
        channel: 'macos-15-arm64',
        label: 'macos-15',
        os: 'macos',
        publishedAt: '2026-09-01T00:00:00Z',
        release: 'macos-15-arm64/20260901.1',
        variant: '',
      },
      'windows-x64': {
        aliases: ['windows-latest'],
        architecture: 'x64',
        channel: 'win25-vs2026',
        label: 'windows-2025',
        os: 'windows',
        publishedAt: '2026-09-01T00:00:00Z',
        release: 'win25-vs2026/20260901.1',
        variant: '',
      },
    },
    schemaVersion: 1,
  }
}

test('planRunnerImagePolicy upgrades soaked roles, selects newest soaked release, and falls back when newer image is unsoaked', () => {
  const inputPolicy = basePolicy()
  const now = Date.parse('2026-10-20T00:00:00Z')
  const releases: RunnerImageRelease[] = [
    // Draft and prerelease should be ignored.
    {
      draft: true,
      prerelease: false,
      published_at: '2026-10-01T00:00:00Z',
      tag_name: 'ubuntu26/20261001.1',
    },
    {
      draft: false,
      prerelease: true,
      published_at: '2026-10-02T00:00:00Z',
      tag_name: 'ubuntu26/20261002.1',
    },
    // Valid soaked ubuntu26 releases; newer one should win.
    {
      draft: false,
      prerelease: false,
      published_at: '2026-10-05T00:00:00Z',
      tag_name: 'ubuntu26/20261005.1',
    },
    {
      draft: false,
      prerelease: false,
      published_at: '2026-10-10T00:00:00Z',
      tag_name: 'ubuntu26/20261010.2',
    },
    // macos-26-arm64 is too fresh (< 7 days), so fallback to macos-15-arm64.
    {
      draft: false,
      prerelease: false,
      published_at: '2026-10-18T00:00:00Z',
      tag_name: 'macos-26-arm64/20261018.1',
    },
    {
      draft: false,
      prerelease: false,
      published_at: '2026-10-09T00:00:00Z',
      tag_name: 'macos-15-arm64/20261009.1',
    },
    // windows-2025 unchanged label, updated release.
    {
      draft: false,
      prerelease: false,
      published_at: '2026-10-11T00:00:00Z',
      tag_name: 'win25-vs2026/20261011.3',
    },
  ]

  const { policy, skipped } = planRunnerImagePolicy({
    now,
    policy: inputPolicy,
    readme: SAMPLE_README,
    releases,
    soakDays: 7,
  })

  assert.deepEqual(skipped, [])
  // Input policy is not mutated.
  assert.equal(inputPolicy.roles['linux-x64']!.label, 'ubuntu-24.04')

  assert.equal(policy.roles['linux-x64']!.label, 'ubuntu-26.04')
  assert.equal(policy.roles['linux-x64']!.channel, 'ubuntu26')
  assert.equal(policy.roles['linux-x64']!.release, 'ubuntu26/20261010.2')
  assert.deepEqual(policy.roles['linux-x64']!.previousLabels, [
    'ubuntu-22.04',
    'ubuntu-24.04',
  ])

  assert.equal(policy.roles['macos-arm64']!.label, 'macos-15')
  assert.equal(
    policy.roles['macos-arm64']!.release,
    'macos-15-arm64/20261009.1',
  )
  assert.equal(policy.roles['macos-arm64']!.previousLabels, undefined)

  assert.equal(policy.roles['windows-x64']!.label, 'windows-2025')
  assert.equal(policy.roles['windows-x64']!.release, 'win25-vs2026/20261011.3')

  // Also cover upgrade when previousLabels was initially undefined.
  const armUpgradePolicy: RunnerImagePolicy = {
    locations: [],
    roles: {
      'macos-arm64': {
        aliases: ['macos-latest'],
        architecture: 'arm64',
        channel: 'macos-15-arm64',
        label: 'macos-15',
        os: 'macos',
        publishedAt: '2026-09-01T00:00:00Z',
        release: 'macos-15-arm64/20260901.1',
        variant: '',
      },
    },
    schemaVersion: 1,
  }
  const armUpgraded = planRunnerImagePolicy({
    now: Date.parse('2026-10-30T00:00:00Z'),
    policy: armUpgradePolicy,
    readme: SAMPLE_README,
    releases,
    soakDays: 7,
  })
  assert.equal(armUpgraded.policy.roles['macos-arm64']!.label, 'macos-26')
  assert.deepEqual(armUpgraded.policy.roles['macos-arm64']!.previousLabels, [
    'macos-15',
  ])
})

test('planRunnerImagePolicy skips unverified arm64 roles and throws on invalid identities or unverified non-arm64 roles', () => {
  const now = Date.parse('2026-10-20T00:00:00Z')
  const armOnly: RunnerImagePolicy = {
    locations: [],
    roles: {
      'macos-arm64': {
        aliases: [],
        architecture: 'arm64',
        channel: 'macos-15-arm64',
        label: 'macos-15',
        os: 'macos',
        publishedAt: '2026-09-01T00:00:00Z',
        release: 'macos-15-arm64/20260901.1',
        variant: '',
      },
    },
    schemaVersion: 1,
  }
  const skippedResult = planRunnerImagePolicy({
    now,
    policy: armOnly,
    readme: SAMPLE_README,
    releases: [],
    soakDays: 7,
  })
  assert.deepEqual(skippedResult.skipped, [
    'macos-arm64: no independently verified soaked ARM release; preserving macos-15',
  ])
  assert.equal(skippedResult.policy.roles['macos-arm64']!.label, 'macos-15')

  assert.throws(
    () =>
      planRunnerImagePolicy({
        now,
        policy: basePolicy(),
        readme: SAMPLE_README,
        releases: [],
        soakDays: 7,
      }),
    /Runner pin cannot be verified/u,
  )

  for (const badLabel of ['invalid-label', 'macos-15', 'ubuntu-24.04-gpu']) {
    const badPolicy = basePolicy()
    badPolicy.roles['linux-x64']!.label = badLabel
    assert.throws(
      () =>
        planRunnerImagePolicy({
          now,
          policy: badPolicy,
          readme: SAMPLE_README,
          releases: [],
          soakDays: 7,
        }),
      /Runner pin has an invalid identity/u,
    )
  }
})
