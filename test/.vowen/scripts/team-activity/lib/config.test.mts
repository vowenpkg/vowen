import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  loadConfig,
  withDefaults,
} from '../../../../../.vowen/scripts/team-activity/lib/config.mts'

test('withDefaults applies defaults over minimal required fields', () => {
  const config = withDefaults({
    name: 'vowen-team',
    org: 'vowen-org',
    selfLogin: 'alice',
  })

  assert.deepEqual(config, {
    authors: [],
    dupPairs: [],
    githubTeamSlug: undefined,
    includeIssues: true,
    labels: [],
    linear: undefined,
    name: 'vowen-team',
    org: 'vowen-org',
    repos: [],
    selfLogin: 'alice',
    skipBots: true,
    slack: undefined,
    staleAfterDays: undefined,
    watchedComments: [],
  })
})

test('withDefaults preserves explicit optional fields and normalizes linear/slack', () => {
  const defaultedNested = withDefaults({
    authors: ['bob'],
    dupPairs: [[10, 11]],
    githubTeamSlug: 'core',
    includeIssues: false,
    labels: ['triage'],
    linear: { team: 'ENG' },
    name: 'vowen-team',
    org: 'vowen-org',
    repos: ['vowen-org/app'],
    selfLogin: 'alice',
    skipBots: false,
    slack: { channel: '#reviews' },
    staleAfterDays: 14,
    watchedComments: [{ commentId: 99, pr: 42, repo: 'vowen-org/app' }],
  })

  assert.deepEqual(defaultedNested.linear, {
    deriveRoster: false,
    enrich: true,
    linearToGithub: {},
    team: 'ENG',
  })
  assert.deepEqual(defaultedNested.slack, {
    channel: '#reviews',
    notifyStyle: 'reaction',
    read: false,
  })
  assert.equal(defaultedNested.includeIssues, false)
  assert.equal(defaultedNested.skipBots, false)
  assert.equal(defaultedNested.githubTeamSlug, 'core')
  assert.equal(defaultedNested.staleAfterDays, 14)

  const overriddenNested = withDefaults({
    linear: {
      deriveRoster: true,
      enrich: false,
      linearToGithub: { 'lin-bob': 'bob' },
      team: 'ENG',
    },
    name: 'vowen-team',
    org: 'vowen-org',
    selfLogin: 'alice',
    slack: {
      channel: '#reviews',
      notifyStyle: 'reply',
      read: true,
    },
  })

  assert.deepEqual(overriddenNested.linear, {
    deriveRoster: true,
    enrich: false,
    linearToGithub: { 'lin-bob': 'bob' },
    team: 'ENG',
  })
  assert.deepEqual(overriddenNested.slack, {
    channel: '#reviews',
    notifyStyle: 'reply',
    read: true,
  })

  // Partial linear/slack without required subfields normalize to undefined.
  const incompleteNested = withDefaults({
    linear: { deriveRoster: true },
    name: 'vowen-team',
    org: 'vowen-org',
    selfLogin: 'alice',
    slack: { read: true },
  })
  assert.equal(incompleteNested.linear, undefined)
  assert.equal(incompleteNested.slack, undefined)
})

test('withDefaults throws loud error listing all missing required fields', () => {
  assert.throws(
    () => withDefaults({}),
    /missing required field\(s\): name, org, selfLogin/,
  )
  assert.throws(
    () => withDefaults({ name: 'watch', org: 'org' }),
    /missing required field\(s\): selfLogin/,
  )
})

test('loadConfig reads valid JSON file and rejects missing/malformed/non-object files', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'team-activity-config-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.throws(
    () => loadConfig(path.join(dir, 'missing.json')),
    /team-activity config unreadable/,
  )

  const invalidJsonPath = path.join(dir, 'invalid.json')
  writeFileSync(invalidJsonPath, '{not-json', 'utf8')
  assert.throws(
    () => loadConfig(invalidJsonPath),
    /team-activity config is not valid JSON/,
  )

  const nonObjectPath = path.join(dir, 'null.json')
  writeFileSync(nonObjectPath, 'null', 'utf8')
  assert.throws(
    () => loadConfig(nonObjectPath),
    /team-activity config must be a JSON object/,
  )

  const primitivePath = path.join(dir, 'string.json')
  writeFileSync(primitivePath, '"hello"', 'utf8')
  assert.throws(
    () => loadConfig(primitivePath),
    /team-activity config must be a JSON object/,
  )

  const validPath = path.join(dir, 'valid.json')
  writeFileSync(
    validPath,
    JSON.stringify({
      authors: ['alice', 'bob'],
      name: 'core-watch',
      org: 'vowen',
      selfLogin: 'alice',
    }),
    'utf8',
  )
  const loaded = loadConfig(validPath)
  assert.equal(loaded.name, 'core-watch')
  assert.equal(loaded.org, 'vowen')
  assert.equal(loaded.selfLogin, 'alice')
  assert.deepEqual(loaded.authors, ['alice', 'bob'])
})
