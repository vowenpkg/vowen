import assert from 'node:assert/strict'
import test from 'node:test'

import { ScriptExit } from '../../../../../../../.vowen/scripts/process/script-result.mts'
import {
  parseTrustedPublisherArgs,
  TRUSTED_PUBLISHER_USAGE,
} from '../../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/arguments.mts'
import { logger } from '../../../../../../../.vowen/scripts/registry/shared.mts'

function captureLogger(t: test.TestContext): {
  errors: string[]
  fails: string[]
} {
  const fails: string[] = []
  const errors: string[] = []
  t.mock.method(logger, 'fail', (msg: string) => {
    fails.push(msg)
  })
  t.mock.method(logger, 'error', (msg: string) => {
    errors.push(msg)
  })
  return { errors, fails }
}

function assertAborts(fn: () => unknown): void {
  assert.throws(
    fn,
    error => error instanceof ScriptExit && error.exitCode === 1,
  )
}

test('parseTrustedPublisherArgs parses read and apply modes with all valid flags', () => {
  const readArgs = parseTrustedPublisherArgs([
    'read',
    '@scope/pkg-a',
    'pkg-b',
    '--vowen-registry',
  ])
  assert.deepEqual(readArgs, {
    configId: undefined,
    drive: false,
    environment: undefined,
    manageDistTags: false,
    mode: 'read',
    packages: ['@scope/pkg-a', 'pkg-b'],
    repo: undefined,
    vowenRegistry: true,
    workflow: undefined,
  })

  const applyArgs = parseTrustedPublisherArgs([
    'apply',
    'pkg-a',
    '--drive',
    '--repo',
    'example-org/repo-name',
    '--workflow',
    'publish-npm.yaml',
    '--environment',
    'publish-npm',
  ])
  assert.deepEqual(applyArgs, {
    configId: undefined,
    drive: true,
    environment: 'publish-npm',
    manageDistTags: false,
    mode: 'apply',
    packages: ['pkg-a'],
    repo: 'example-org/repo-name',
    vowenRegistry: false,
    workflow: 'publish-npm.yaml',
  })
})

test('parseTrustedPublisherArgs parses permissions mode with and without --id', () => {
  const multi = parseTrustedPublisherArgs([
    'permissions',
    '--manage-dist-tags',
    'pkg-a',
    'pkg-b',
  ])
  assert.deepEqual(multi, {
    configId: undefined,
    drive: false,
    environment: undefined,
    manageDistTags: true,
    mode: 'permissions',
    packages: ['pkg-a', 'pkg-b'],
    repo: undefined,
    vowenRegistry: false,
    workflow: undefined,
  })

  const singleWithId = parseTrustedPublisherArgs([
    'permissions',
    'pkg-a',
    '--manage-dist-tags',
    '--id',
    'abc-123-DEF',
    '--drive',
  ])
  assert.deepEqual(singleWithId, {
    configId: 'abc-123-DEF',
    drive: true,
    environment: undefined,
    manageDistTags: true,
    mode: 'permissions',
    packages: ['pkg-a'],
    repo: undefined,
    vowenRegistry: false,
    workflow: undefined,
  })
})

test('parseTrustedPublisherArgs rejects missing or invalid mode', t => {
  const { fails } = captureLogger(t)
  assertAborts(() => parseTrustedPublisherArgs([]))
  assertAborts(() => parseTrustedPublisherArgs(['unknown-mode']))
  assert.deepEqual(fails, [TRUSTED_PUBLISHER_USAGE, TRUSTED_PUBLISHER_USAGE])
})

test('parseTrustedPublisherArgs rejects unknown flags', t => {
  const { errors, fails } = captureLogger(t)
  assertAborts(() => parseTrustedPublisherArgs(['read', '--bogus']))
  assertAborts(() => parseTrustedPublisherArgs(['apply', '-x']))
  assert.deepEqual(fails, ['Unknown flag: --bogus', 'Unknown flag: -x'])
  assert.deepEqual(errors, [TRUSTED_PUBLISHER_USAGE, TRUSTED_PUBLISHER_USAGE])
})

test('parseTrustedPublisherArgs rejects missing or invalid identifier option values', t => {
  const { fails } = captureLogger(t)
  assertAborts(() => parseTrustedPublisherArgs(['permissions', '--id']))
  assertAborts(() =>
    parseTrustedPublisherArgs(['permissions', '--id', 'bad_id!']),
  )
  assertAborts(() => parseTrustedPublisherArgs(['apply', '--repo']))
  assertAborts(() =>
    parseTrustedPublisherArgs(['apply', '--repo', 'missing-slash']),
  )
  assertAborts(() => parseTrustedPublisherArgs(['apply', '--workflow']))
  assertAborts(() =>
    parseTrustedPublisherArgs(['apply', '--workflow', 'not-yaml.txt']),
  )
  assertAborts(() => parseTrustedPublisherArgs(['apply', '--environment']))
  assertAborts(() =>
    parseTrustedPublisherArgs(['apply', '--environment', '-leading-dash']),
  )

  assert.equal(fails.length, 8)
  assert.match(fails[0]!, /Where: --id\./)
  assert.match(fails[2]!, /Where: --repo\./)
  assert.match(fails[4]!, /Where: --workflow\./)
  assert.match(fails[6]!, /Where: --environment\./)
})

test('parseTrustedPublisherArgs enforces permissions mode constraints', t => {
  const { fails } = captureLogger(t)

  assertAborts(() => parseTrustedPublisherArgs(['permissions', 'pkg-a']))
  assert.match(fails[0]!, /permissions requires --manage-dist-tags/)

  assertAborts(() =>
    parseTrustedPublisherArgs([
      'permissions',
      '--manage-dist-tags',
      'pkg-a',
      '--repo',
      'owner/name',
    ]),
  )
  assert.match(fails[1]!, /identity overrides are selectors only/)

  assertAborts(() =>
    parseTrustedPublisherArgs([
      'permissions',
      '--manage-dist-tags',
      '--id',
      'abc-123',
    ]),
  )
  assert.match(fails[2]!, /permissions requires --manage-dist-tags/)

  assertAborts(() =>
    parseTrustedPublisherArgs([
      'permissions',
      '--manage-dist-tags',
      '--id',
      'abc-123',
      'pkg-a',
      'pkg-b',
    ]),
  )
  assert.equal(fails[3], '--id requires exactly one explicit package.')
})

test('parseTrustedPublisherArgs rejects permissions-only flags in read/apply modes', t => {
  const { fails } = captureLogger(t)

  assertAborts(() =>
    parseTrustedPublisherArgs(['read', '--manage-dist-tags', 'pkg-a']),
  )
  assertAborts(() =>
    parseTrustedPublisherArgs(['apply', '--id', 'abc-123', 'pkg-a']),
  )
  assert.deepEqual(fails, [
    '--manage-dist-tags and --id are only valid with permissions mode.',
    '--manage-dist-tags and --id are only valid with permissions mode.',
  ])
})

test('parseTrustedPublisherArgs rejects incomplete target override tuples', t => {
  const { fails } = captureLogger(t)

  assertAborts(() =>
    parseTrustedPublisherArgs(['apply', 'pkg-a', '--repo', 'owner/name']),
  )
  assertAborts(() =>
    parseTrustedPublisherArgs([
      'read',
      'pkg-a',
      '--repo',
      'owner/name',
      '--workflow',
      'publish-npm.yml',
    ]),
  )
  assert.equal(fails.length, 2)
  assert.match(fails[0]!, /Trusted-publisher target is incomplete/)
  assert.match(fails[1]!, /Trusted-publisher target is incomplete/)
})
