import assert from 'node:assert/strict'
import test from 'node:test'

import {
  parseAttestArgs,
  readFlag,
} from '../../../../.vowen/scripts/attest/cli-args.mts'

test('readFlag parses space-separated and equals-separated flags', () => {
  assert.equal(
    readFlag(['--subject-path', 'dist/app.tgz'], '--subject-path'),
    'dist/app.tgz',
  )
  assert.equal(
    readFlag(['--subject-path=dist/app.tgz'], '--subject-path'),
    'dist/app.tgz',
  )
  assert.equal(readFlag(['--other', '1'], '--subject-path'), undefined)
})

test('readFlag ignores missing, flag-followed, and empty values', () => {
  assert.equal(readFlag(['--subject-path'], '--subject-path'), undefined)
  assert.equal(
    readFlag(['--subject-path', '--subject-name', 'foo'], '--subject-path'),
    undefined,
  )
  assert.equal(readFlag(['--subject-path='], '--subject-path'), undefined)
})

test('parseAttestArgs parses each mutually exclusive selector', () => {
  assert.deepEqual(parseAttestArgs(['--subject-path', 'dist/a.tgz']), {
    selector: 'path',
    subjectChecksums: undefined,
    subjectDigest: undefined,
    subjectName: undefined,
    subjectPath: 'dist/a.tgz',
  })

  assert.deepEqual(
    parseAttestArgs(['--subject-digest=sha256:abc', '--subject-name', 'a.tgz']),
    {
      selector: 'digest',
      subjectChecksums: undefined,
      subjectDigest: 'sha256:abc',
      subjectName: 'a.tgz',
      subjectPath: undefined,
    },
  )

  assert.deepEqual(parseAttestArgs(['--subject-checksums', 'SHA256SUMS']), {
    selector: 'checksums',
    subjectChecksums: 'SHA256SUMS',
    subjectDigest: undefined,
    subjectName: undefined,
    subjectPath: undefined,
  })
})

test('parseAttestArgs rejects missing, ambiguous, and nameless digest args', () => {
  assert.throws(() => parseAttestArgs([]), {
    message: /Nothing to attest/,
  })

  assert.throws(
    () =>
      parseAttestArgs([
        '--subject-path',
        'a.tgz',
        '--subject-digest',
        'sha256:abc',
        '--subject-checksums',
        'sums.txt',
      ]),
    {
      message: /Ambiguous subject: path, digest, checksums/,
    },
  )

  assert.throws(() => parseAttestArgs(['--subject-digest', 'sha256:abc']), {
    message: /--subject-digest also needs --subject-name/,
  })

  assert.throws(
    () =>
      parseAttestArgs(['--subject-digest', 'sha256:abc', '--subject-name=']),
    {
      message: /--subject-digest also needs --subject-name/,
    },
  )
})
