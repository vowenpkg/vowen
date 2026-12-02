import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  mergeAdvisoryFixesIntoIndex,
  parseDistIndex,
  parseReleaseSchedule,
} from '../../../../../scripts/update/node/security/advisories.mts'
import {
  BOT_ACTIONS,
  NODE_PIN_STATES,
} from '../../../../../scripts/update/node/security/state.mts'
import {
  applyWorkflowPinUpdates,
  evaluateNodeSecurity,
  scanNodePinsInText,
} from '../../../../../scripts/update/node/security/workflows.mts'

const DIST_JSON = JSON.stringify([
  {
    version: 'v27.0.0-alpha.0.4.0',
    date: '2026-12-17',
    lts: false,
    security: false,
  },
  { version: 'v26.15.1', date: '2026-12-17', lts: 'Lithium', security: true },
  { version: 'v24.22.1', date: '2026-12-09', lts: 'Krypton', security: true },
  { version: 'v18.20.8', date: '2025-03-27', lts: 'Hydrogen', security: true },
])

const SCHEDULE_JSON = JSON.stringify({
  v18: { end: '2025-04-30' },
  v24: { end: '2028-04-30' },
  v26: { end: '2028-04-30' },
})

test('scanNodePinsInText extracts scalar, matrix, env, and file-ref pins', () => {
  const yml = [
    'env:',
    '  NODE_VERSION: 26.12.0',
    'jobs:',
    '  test:',
    '    strategy:',
    '      matrix:',
    '        node-version: [18.20.4, "24.22.1", 24.x]',
    '    steps:',
    '      - uses: actions/setup-node@abc',
    '        with:',
    "          node-version: 'v26.12.0'",
    '      - uses: actions/setup-node@abc',
    '        with:',
    '          node-version-file: .node-version',
    '      - uses: actions/setup-node@abc',
    '        with:',
    '          node-version:',
    '            - 24.20.0',
  ].join('\n')
  const pins = scanNodePinsInText('.github/workflows/ci.yml', yml)
  assert.equal(pins.length, 7)
  assert.equal(pins[0]?.kind, 'workflow-env')
  assert.equal(pins[1]?.rawValue, '18.20.4')
  assert.equal(pins[3]?.isFloating, true)
  assert.equal(pins[4]?.hasVPrefix, true)
  assert.equal(pins[5]?.kind, 'version-file-ref')
  assert.equal(pins[6]?.kind, 'workflow-matrix-item')
})

test('evaluateNodeSecurity and applyWorkflowPinUpdates preserve formatting and stay within major', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'node-sec-wf-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(path.join(root, '.github/workflows'), { recursive: true })
  writeFileSync(path.join(root, '.node-version'), '26.12.0\n')
  writeFileSync(
    path.join(root, '.mise.toml'),
    [
      '[tools]',
      'node = "26.12.0" # mise pin',
      '[other]',
      'node = "99.0.0"',
    ].join('\n'),
  )
  writeFileSync(
    path.join(root, '.github/workflows/ci.yml'),
    [
      'env:',
      '  NODE_VERSION: 26.12.0 # pinned',
      'jobs:',
      '  matrix:',
      '    strategy:',
      '      matrix:',
      '        node-version: [18.20.4, 24.22.1, 24.x]',
    ].join('\n'),
  )

  const data = {
    index: mergeAdvisoryFixesIntoIndex(parseDistIndex(DIST_JSON), []),
    advisories: [],
    schedule: parseReleaseSchedule(SCHEDULE_JSON),
  }
  const report = evaluateNodeSecurity(root, data, '2026-12-17')
  assert.equal(report.botAction, BOT_ACTIONS.OPEN_PR)
  assert.equal(report.updateCount, 4)

  const changed = applyWorkflowPinUpdates(root, report.evaluations)
  assert.deepEqual(changed, [
    '.github/workflows/ci.yml',
    '.mise.toml',
    '.node-version',
  ])
  assert.equal(
    readFileSync(path.join(root, '.node-version'), 'utf8'),
    '26.15.1\n',
  )
  const updatedMise = readFileSync(path.join(root, '.mise.toml'), 'utf8')
  assert.match(updatedMise, /^node = "26\.15\.1" # mise pin$/m)
  assert.match(updatedMise, /^node = "99\.0\.0"$/m)
  const updatedYml = readFileSync(
    path.join(root, '.github/workflows/ci.yml'),
    'utf8',
  )
  assert.match(updatedYml, /NODE_VERSION: 26\.15\.1 # pinned/)
  assert.match(updatedYml, /\[18\.20\.8, 24\.22\.1, 24\.x\]/)
})

test('evaluateNodeSecurity sets reminder before release day and polls on release day', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'node-sec-rem-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(path.join(root, '.node-version'), '26.15.1\n')

  const data = {
    index: parseDistIndex(DIST_JSON),
    advisories: [
      {
        slug: 'dec-23-2026',
        title: 'Wednesday, December 23, 2026 Security Releases',
        link: 'https://nodejs.org/en/blog/vulnerability/dec-23-2026',
        pubDate: 'Wed, 16 Dec 2026 00:00:00 GMT',
        status: 'upcoming' as const,
        releaseDate: '2026-12-23',
        affectedMajors: [26],
        fixedVersions: [],
        cves: [],
        severity: 'high',
      },
    ],
    schedule: parseReleaseSchedule(SCHEDULE_JSON),
  }

  const weekBefore = evaluateNodeSecurity(root, data, '2026-12-17')
  assert.equal(weekBefore.botAction, BOT_ACTIONS.SET_REMINDER)
  assert.equal(
    weekBefore.evaluations[0]?.state,
    NODE_PIN_STATES.SCHEDULED_UPCOMING,
  )
  assert.equal(weekBefore.reminders[0]?.daysUntil, 6)

  const releaseDay = evaluateNodeSecurity(root, data, '2026-12-23')
  assert.equal(releaseDay.botAction, BOT_ACTIONS.POLL_RELEASE_DAY)
  assert.equal(
    releaseDay.evaluations[0]?.state,
    NODE_PIN_STATES.RELEASE_DAY_POLLING,
  )
  assert.equal(releaseDay.reminders[0]?.inPollingWindow, true)
})
