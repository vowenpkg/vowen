import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isActionsCommitDigest,
  isSelfActionReference,
  parseActionReference,
  parseActionsLockKey,
} from '../../../../../.vowen/scripts/workflow/actions-lock/refs.mts'

test('parseActionReference rejects non-strings, empty strings, and untrimmed strings', () => {
  for (const raw of [
    '',
    ' ',
    ' actions/checkout@v4',
    'actions/checkout@v4 ',
    null as unknown as string,
    undefined as unknown as string,
  ]) {
    assert.deepEqual(parseActionReference(raw), {
      raw,
      kind: 'invalid',
      reason: 'reference must be a non-empty trimmed string',
    })
  }
})

test('parseActionReference parses expressions, local actions, and docker references', () => {
  assert.deepEqual(parseActionReference('${{ inputs.action }}'), {
    raw: '${{ inputs.action }}',
    kind: 'expression',
  })
  assert.deepEqual(parseActionReference('./.github/actions/build'), {
    raw: './.github/actions/build',
    kind: 'local',
    subpath: './.github/actions/build',
  })
  assert.deepEqual(parseActionReference('../shared/action'), {
    raw: '../shared/action',
    kind: 'local',
    subpath: '../shared/action',
  })
  assert.deepEqual(parseActionReference('docker://alpine:3.20'), {
    raw: 'docker://alpine:3.20',
    kind: 'docker',
  })
})

test('parseActionReference validates local reusable workflows', () => {
  assert.deepEqual(parseActionReference('./.github/workflows/ci.yml'), {
    raw: './.github/workflows/ci.yml',
    kind: 'local-reusable-workflow',
    subpath: '.github/workflows/ci.yml',
  })
  assert.deepEqual(
    parseActionReference('./.github/workflows/nested/release.yaml'),
    {
      raw: './.github/workflows/nested/release.yaml',
      kind: 'local-reusable-workflow',
      subpath: '.github/workflows/nested/release.yaml',
    },
  )

  for (const raw of [
    './.github/workflows/ci.yml@main',
    './.github/workflows/ci yml.yml',
    './.github/workflows/ci\\sub.yml',
    './.github/workflows/ci.yml?x=1',
    './.github/workflows/ci.yml#frag',
    './.github/workflows/ci\u0001.yml',
    './.github/workflows/../workflows/ci.yml',
    './.github/workflows/../../outside.yml',
    './.github/workflows//ci.yml',
    './.github/workflows/ci.txt',
  ]) {
    assert.deepEqual(parseActionReference(raw), {
      raw,
      kind: 'invalid',
      reason:
        'local reusable workflow reference must be a safe workflow YAML path',
    })
  }
})

test('parseActionReference validates same-repository ($/) references', () => {
  assert.deepEqual(parseActionReference('$/actions/build'), {
    raw: '$/actions/build',
    kind: 'same-repository',
    subpath: 'actions/build',
  })
  assert.deepEqual(parseActionReference('$/.github/workflows/deploy.yaml'), {
    raw: '$/.github/workflows/deploy.yaml',
    kind: 'same-repository',
    subpath: '.github/workflows/deploy.yaml',
  })

  for (const raw of [
    '$/',
    '$/actions/build@v1',
    '$/actions/my build',
    '$/actions\\build',
    '$/actions/build?x=1',
    '$/actions/build#hash',
    '$/actions/\u0007build',
    '$//actions/build',
    '$/..',
    '$/.',
    '$/actions/../..',
  ]) {
    assert.deepEqual(parseActionReference(raw), {
      raw,
      kind: 'invalid',
      reason:
        'same-repository reference must name a path and must not have a ref',
    })
  }
})

test('parseActionReference validates external actions and reusable workflows', () => {
  assert.deepEqual(parseActionReference('Actions/Checkout@v4'), {
    raw: 'Actions/Checkout@v4',
    kind: 'external-action',
    key: 'actions/checkout@v4',
    owner: 'Actions',
    repository: 'Checkout',
    subpath: '',
    ref: 'v4',
  })

  assert.deepEqual(parseActionReference('actions/cache/restore@v4'), {
    raw: 'actions/cache/restore@v4',
    kind: 'external-action',
    key: 'actions/cache@v4',
    owner: 'actions',
    repository: 'cache',
    subpath: 'restore',
    ref: 'v4',
  })

  assert.deepEqual(
    parseActionReference('org/repo/.github/workflows/ci.yml@v1.2.3'),
    {
      raw: 'org/repo/.github/workflows/ci.yml@v1.2.3',
      kind: 'reusable-workflow',
      key: 'org/repo@v1.2.3',
      owner: 'org',
      repository: 'repo',
      subpath: '.github/workflows/ci.yml',
      ref: 'v1.2.3',
    },
  )

  for (const raw of ['actions/checkout', '@v4', 'actions/checkout@']) {
    assert.deepEqual(parseActionReference(raw), {
      raw,
      kind: 'invalid',
      reason: 'external reference must include a non-empty @ref',
    })
  }

  for (const raw of [
    'actions/checkout@v1@v2',
    'actions/check out@v4',
    'actions\\checkout@v4',
    'actions/checkout?a=1@v4',
    'actions/checkout#h@v4',
    'actions/check\u0000out@v4',
    'actions/checkout@v4 ',
    'actions/checkout@v 4',
    'actions/checkout@v4?x=1',
    'actions/checkout@v4#frag',
    'actions/checkout@v4\\x',
    'actions/checkout@v4\u001f',
  ]) {
    const parsed = parseActionReference(raw)
    assert.equal(parsed.kind, 'invalid')
  }

  for (const raw of [
    'actions@v4',
    'act!ons/checkout@v4',
    'actions/check$out@v4',
    '/actions/checkout@v4',
    '//actions/checkout@v4',
    'actions/../../other@v4',
    'actions/../..@v4',
  ]) {
    assert.deepEqual(parseActionReference(raw), {
      raw,
      kind: 'invalid',
      reason: 'external reference must start with OWNER/REPOSITORY',
    })
  }
})

test('isSelfActionReference detects same-repository references', () => {
  assert.equal(isSelfActionReference('$/actions/build'), true)
  assert.equal(isSelfActionReference('./actions/build'), false)
  assert.equal(isSelfActionReference('actions/checkout@v4'), false)
  assert.equal(isSelfActionReference('$/'), false)
})

test('parseActionsLockKey requires OWNER/REPOSITORY@REF without subpath', () => {
  assert.deepEqual(parseActionsLockKey('Actions/Checkout@v4'), {
    raw: 'Actions/Checkout@v4',
    kind: 'external-action',
    key: 'actions/checkout@v4',
    owner: 'Actions',
    repository: 'Checkout',
    subpath: '',
    ref: 'v4',
  })

  for (const key of [
    'actions/checkout/sub@v4',
    'org/repo/.github/workflows/ci.yml@v1',
    '$/actions/build',
    './actions/build',
    'not-a-key',
  ]) {
    assert.deepEqual(parseActionsLockKey(key), {
      raw: key,
      kind: 'invalid',
      reason: 'dependency key must be OWNER/REPOSITORY@REF without a subpath',
    })
  }
})

test('isActionsCommitDigest validates sha1 and sha256 digests', () => {
  assert.equal(isActionsCommitDigest(`sha1-${'a0'.repeat(20)}`), true)
  assert.equal(isActionsCommitDigest(`sha1-${'A9'.repeat(20)}`), true)
  assert.equal(isActionsCommitDigest(`sha256-${'f0'.repeat(32)}`), true)

  assert.equal(isActionsCommitDigest(`sha1-${'a'.repeat(39)}`), false)
  assert.equal(isActionsCommitDigest(`sha1-${'a'.repeat(41)}`), false)
  assert.equal(isActionsCommitDigest(`sha256-${'a'.repeat(63)}`), false)
  assert.equal(isActionsCommitDigest(`sha256-${'a'.repeat(65)}`), false)
  assert.equal(isActionsCommitDigest(`sha512-${'a'.repeat(64)}`), false)
  assert.equal(isActionsCommitDigest('v4'), false)
  assert.equal(isActionsCommitDigest(`sha1-${'g'.repeat(40)}`), false)
})
