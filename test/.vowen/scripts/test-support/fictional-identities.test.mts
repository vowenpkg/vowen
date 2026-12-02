import assert from 'node:assert/strict'
import test from 'node:test'

import {
  FICTIONAL_EMAILS,
  FICTIONAL_EMAIL_DOMAINS,
  FICTIONAL_LOGINS,
  FICTIONAL_PERSON_NAMES,
  IDENTITY_ALLOW_FILE,
  IDENTITY_ALLOW_LINE,
  IDENTITY_FIX,
  MIN_IDENTITY_LENGTH,
  PLACEHOLDER_FIXTURE_DOMAIN,
  PLACEHOLDER_HOME_DIR,
  PLACEHOLDER_REAL_EMAIL,
  PLACEHOLDER_REAL_LOGIN,
  PLACEHOLDER_REAL_NAME,
  identityCandidates,
  scanRealIdentities,
} from '../../../../.vowen/scripts/test-support/fictional-identities.mts'

test('exported fictional identity constants and derived emails are consistent', () => {
  assert.ok(FICTIONAL_LOGINS.includes('octocat'))
  assert.ok(FICTIONAL_PERSON_NAMES.includes('John Doe'))
  assert.ok(FICTIONAL_EMAIL_DOMAINS.includes('example.com'))
  assert.equal(
    FICTIONAL_EMAILS.length,
    FICTIONAL_PERSON_NAMES.length * FICTIONAL_EMAIL_DOMAINS.length,
  )
  assert.ok(FICTIONAL_EMAILS.includes('john.doe@example.com'))
  assert.equal(PLACEHOLDER_REAL_NAME, 'Realname Person')
  assert.equal(
    PLACEHOLDER_REAL_EMAIL,
    `${PLACEHOLDER_REAL_LOGIN}@${PLACEHOLDER_FIXTURE_DOMAIN}`,
  )
  assert.equal(PLACEHOLDER_HOME_DIR, '/Users/example-user')
  assert.equal(MIN_IDENTITY_LENGTH, 4)
  assert.ok(IDENTITY_FIX.includes(IDENTITY_ALLOW_LINE))
})

test('identityCandidates normalizes, strips domains and tags, filters short/fictional, and dedupes', () => {
  const candidates = identityCandidates([
    undefined,
    '   ',
    'dev',
    'octocat',
    'Example-User@example.com',
    '  SampleDev  ',
    'sampledev+ci@example.org',
    'Another.Dev@example.net',
  ])

  assert.deepEqual(candidates, ['sampledev', 'another.dev'])
})

test('scanRealIdentities detects word-boundary matches, escapes regex characters, and honors allow markers', () => {
  assert.deepEqual(scanRealIdentities('sampledev', []), [])

  const fileAllowed = [
    `// ${IDENTITY_ALLOW_FILE}`,
    'const owner = "sampledev"',
  ].join('\n')
  assert.deepEqual(scanRealIdentities(fileAllowed, ['sampledev']), [])

  const content = [
    'const login = "SampleDev"',
    'const email = "sampledev@example.com"',
    'const both = "sampledev and dev.name+1"',
    'const compound = "mysampledev or sampledev-bot"',
    `const allowed = "sampledev" // ${IDENTITY_ALLOW_LINE}`,
  ].join('\n')

  const findings = scanRealIdentities(content, ['sampledev', 'dev.name+1'])
  assert.deepEqual(findings, [
    {
      identity: 'sampledev',
      lineNumber: 1,
      line: 'const login = "SampleDev"',
    },
    {
      identity: 'sampledev',
      lineNumber: 2,
      line: 'const email = "sampledev@example.com"',
    },
    {
      identity: 'sampledev',
      lineNumber: 3,
      line: 'const both = "sampledev and dev.name+1"',
    },
  ])

  const specialFindings = scanRealIdentities('  owner: dev.name[1]  ', [
    'dev.name[1]',
  ])
  assert.deepEqual(specialFindings, [
    {
      identity: 'dev.name[1]',
      lineNumber: 1,
      line: 'owner: dev.name[1]',
    },
  ])
})
