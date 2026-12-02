import assert from 'node:assert/strict'
import test from 'node:test'

import {
  formatMissingMarkers,
  parseReleaseView,
  probeReleaseMarkers,
} from '../../../../../../.vowen/scripts/release/pipeline/release-runners/release-markers.mts'

test('formatMissingMarkers formats every combination of missing tag, draft, and absent release', () => {
  assert.equal(
    formatMissingMarkers({
      markers: { hasRelease: false, hasTag: false, isDraft: false },
      version: '1.2.3',
    }),
    'no v1.2.3 tag on origin and no published GitHub release for v1.2.3',
  )
  assert.equal(
    formatMissingMarkers({
      markers: { hasRelease: false, hasTag: false, isDraft: true },
      version: '1.2.3',
    }),
    'no v1.2.3 tag on origin and the GitHub release for v1.2.3 is still a DRAFT',
  )
  assert.equal(
    formatMissingMarkers({
      markers: { hasRelease: false, hasTag: true, isDraft: true },
      version: '1.2.3',
    }),
    'the GitHub release for v1.2.3 is still a DRAFT',
  )
  assert.equal(
    formatMissingMarkers({
      markers: { hasRelease: false, hasTag: true, isDraft: false },
      version: '1.2.3',
    }),
    'no published GitHub release for v1.2.3',
  )
  assert.equal(
    formatMissingMarkers({
      markers: { hasRelease: true, hasTag: true, isDraft: false },
      version: '1.2.3',
    }),
    '',
  )
})

test('parseReleaseView parses valid views and fails closed on invalid or incomplete output', () => {
  assert.equal(parseReleaseView('not-json'), undefined)
  assert.equal(parseReleaseView('null'), undefined)
  assert.equal(parseReleaseView('42'), undefined)
  assert.equal(parseReleaseView('"v1.0.0"'), undefined)
  assert.equal(parseReleaseView(JSON.stringify({ isDraft: false })), undefined)
  assert.equal(
    parseReleaseView(JSON.stringify({ isDraft: false, tagName: '' })),
    undefined,
  )
  assert.equal(
    parseReleaseView(JSON.stringify({ isDraft: false, tagName: 123 })),
    undefined,
  )
  assert.deepEqual(parseReleaseView(JSON.stringify({ tagName: 'v1.0.0' })), {
    isDraft: true,
    tagName: 'v1.0.0',
  })
  assert.deepEqual(
    parseReleaseView(JSON.stringify({ isDraft: 'false', tagName: 'v1.0.0' })),
    {
      isDraft: true,
      tagName: 'v1.0.0',
    },
  )
  assert.deepEqual(
    parseReleaseView(JSON.stringify({ isDraft: true, tagName: 'v1.0.0' })),
    {
      isDraft: true,
      tagName: 'v1.0.0',
    },
  )
  assert.deepEqual(
    parseReleaseView(JSON.stringify({ isDraft: false, tagName: 'v1.0.0' })),
    {
      isDraft: false,
      tagName: 'v1.0.0',
    },
  )
})

test('probeReleaseMarkers probes tag and release markers across success, draft, and failure states', async () => {
  const calls: Array<{ args: string[]; cmd: string; cwd: string }> = []

  const passed = await probeReleaseMarkers({
    cwd: '/tmp/repo',
    runCapture: async (cmd, args, cwd) => {
      calls.push({ args, cmd, cwd })
      if (cmd === 'git') {
        return { code: 0, stdout: 'abc123\trefs/tags/v2.0.0\n' }
      }
      return {
        code: 0,
        stdout: JSON.stringify({ isDraft: false, tagName: 'v2.0.0' }),
      }
    },
    version: '2.0.0',
  })
  assert.deepEqual(calls, [
    {
      args: ['ls-remote', '--tags', 'origin', 'refs/tags/v2.0.0'],
      cmd: 'git',
      cwd: '/tmp/repo',
    },
    {
      args: ['release', 'view', 'v2.0.0', '--json', 'tagName,isDraft'],
      cmd: 'gh',
      cwd: '/tmp/repo',
    },
  ])
  assert.deepEqual(passed, {
    detail:
      'tag v2.0.0 on origin + published GitHub release confirmed by read-back',
    hasRelease: true,
    hasTag: true,
    isDraft: false,
    ok: true,
  })

  const draftWithTag = await probeReleaseMarkers({
    cwd: '/tmp/repo',
    runCapture: async cmd => {
      if (cmd === 'git') {
        return { code: 0, stdout: 'abc123\trefs/tags/v2.0.0\n' }
      }
      return {
        code: 0,
        stdout: JSON.stringify({ isDraft: true, tagName: 'v2.0.0' }),
      }
    },
    version: '2.0.0',
  })
  assert.deepEqual(draftWithTag, {
    detail: 'read-back found the GitHub release for v2.0.0 is still a DRAFT',
    hasRelease: false,
    hasTag: true,
    isDraft: true,
    ok: false,
  })

  const missingBoth = await probeReleaseMarkers({
    cwd: '/tmp/repo',
    runCapture: async cmd => {
      if (cmd === 'git') {
        return { code: 1, stdout: 'refs/tags/v2.0.0' }
      }
      return {
        code: 1,
        stdout: JSON.stringify({ isDraft: false, tagName: 'v2.0.0' }),
      }
    },
    version: '2.0.0',
  })
  assert.deepEqual(missingBoth, {
    detail:
      'read-back found no v2.0.0 tag on origin and no published GitHub release for v2.0.0',
    hasRelease: false,
    hasTag: false,
    isDraft: false,
    ok: false,
  })

  const emptyTagAndBadJson = await probeReleaseMarkers({
    cwd: '/tmp/repo',
    runCapture: async cmd => {
      if (cmd === 'git') {
        return { code: 0, stdout: '' }
      }
      return { code: 0, stdout: '{invalid' }
    },
    version: '2.0.0',
  })
  assert.deepEqual(emptyTagAndBadJson, {
    detail:
      'read-back found no v2.0.0 tag on origin and no published GitHub release for v2.0.0',
    hasRelease: false,
    hasTag: false,
    isDraft: false,
    ok: false,
  })
})
