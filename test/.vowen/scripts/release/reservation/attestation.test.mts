import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isReservationSha,
  readReservationAttestation,
  reservationRecord,
} from '../../../../../.vowen/scripts/release/reservation/attestation.mts'

const COMMIT_SHA = 'a'.repeat(40)
const TARBALL_SHA512 = 'b'.repeat(128)
const REPO_URL = 'https://github.com/VowenDev/vowen-example'
const REF = 'refs/heads/main'
const INVOCATION = `${REPO_URL}/actions/runs/42/attempts/1`

function makeValidAttestation() {
  return {
    _type: 'https://in-toto.io/Statement/v1',
    predicateType: 'https://slsa.dev/provenance/v1',
    subject: [
      {
        name: 'vowen-example-1.0.0.tgz',
        digest: { sha512: TARBALL_SHA512 },
      },
    ],
    predicate: {
      buildDefinition: {
        buildType:
          'https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1',
        externalParameters: {
          workflow: {
            path: '.github/workflows/publish-npm.yml',
            repository: REPO_URL,
            ref: REF,
          },
        },
        internalParameters: {
          github: {
            event_name: 'workflow_dispatch',
          },
        },
        resolvedDependencies: [
          {
            uri: `git+${REPO_URL}@${REF}`,
            digest: { gitCommit: COMMIT_SHA },
          },
        ],
      },
      runDetails: {
        builder: {
          id: 'https://github.com/actions/runner/github-hosted',
        },
        metadata: {
          invocationId: INVOCATION,
        },
      },
    },
  }
}

test('reservationRecord returns plain objects and falls back to empty objects', () => {
  const obj = { ok: true }
  assert.equal(reservationRecord(obj), obj)
  assert.deepEqual(reservationRecord(null), {})
  assert.deepEqual(reservationRecord(undefined), {})
  assert.deepEqual(reservationRecord('text'), {})
  assert.deepEqual(reservationRecord(123), {})
  assert.deepEqual(reservationRecord([1, 2]), {})
})

test('isReservationSha accepts 40 lowercase hex chars and rejects everything else', () => {
  assert.equal(isReservationSha(COMMIT_SHA), true)
  assert.equal(
    isReservationSha('0123456789abcdef'.repeat(2) + '01234567'),
    true,
  )
  assert.equal(isReservationSha('A'.repeat(40)), false)
  assert.equal(isReservationSha('a'.repeat(39)), false)
  assert.equal(isReservationSha('a'.repeat(41)), false)
  assert.equal(isReservationSha('g'.repeat(40)), false)
  assert.equal(isReservationSha(123), false)
  assert.equal(isReservationSha(null), false)
})

test('readReservationAttestation parses a valid SLSA provenance statement', () => {
  const parsed = readReservationAttestation(makeValidAttestation())
  assert.deepEqual(parsed, {
    gitCommit: COMMIT_SHA,
    invocation: INVOCATION,
    ref: REF,
    repository: 'VowenDev/vowen-example',
    sha512: TARBALL_SHA512,
    subject: 'vowen-example-1.0.0.tgz',
  })
})

test('readReservationAttestation rejects invalid statement, predicate, dependency, subject, and invocation fields', () => {
  // Top-level statement & predicate shape checks
  const cases: Array<(doc: ReturnType<typeof makeValidAttestation>) => void> = [
    doc => {
      doc._type = 'https://in-toto.io/Statement/v0.1'
    },
    doc => {
      doc.predicateType = 'https://slsa.dev/provenance/v0.2'
    },
    doc => {
      doc.predicate.buildDefinition.buildType = 'https://example.com/other'
    },
    doc => {
      doc.predicate.buildDefinition.externalParameters.workflow.path =
        '.github/workflows/other.yml'
    },
    doc => {
      doc.predicate.buildDefinition.internalParameters.github.event_name =
        'push'
    },
    doc => {
      doc.predicate.runDetails.builder.id =
        'https://github.com/actions/runner/self-hosted'
    },
    doc => {
      ;(doc.predicate.buildDefinition as Record<string, unknown>)[
        'resolvedDependencies'
      ] = 'not-an-array'
    },
    doc => {
      doc.predicate.buildDefinition.resolvedDependencies = []
    },
    doc => {
      ;(doc as Record<string, unknown>)['subject'] = null
    },
    doc => {
      doc.subject = []
    },
    // Identity & repository checks
    doc => {
      ;(
        doc.predicate.buildDefinition.externalParameters.workflow as Record<
          string,
          unknown
        >
      )['repository'] = 42
    },
    doc => {
      doc.predicate.buildDefinition.externalParameters.workflow.repository =
        'https://gitlab.com/VowenDev/vowen-example'
    },
    doc => {
      ;(
        doc.predicate.buildDefinition.externalParameters.workflow as Record<
          string,
          unknown
        >
      )['ref'] = 42
    },
    doc => {
      doc.predicate.buildDefinition.externalParameters.workflow.ref =
        'refs/tags/v1.0.0'
    },
    doc => {
      doc.predicate.buildDefinition.resolvedDependencies[0]!.digest.gitCommit =
        'not-a-sha'
    },
    doc => {
      doc.predicate.buildDefinition.resolvedDependencies[0]!.uri =
        'git+https://github.com/other/repo@refs/heads/main'
    },
    doc => {
      ;(doc.subject[0] as Record<string, unknown>)['name'] = 123
    },
    doc => {
      ;(doc.subject[0]!.digest as Record<string, unknown>)['sha512'] = 123
    },
    doc => {
      doc.subject[0]!.digest.sha512 = 'f'.repeat(64)
    },
    doc => {
      ;(doc.predicate.runDetails.metadata as Record<string, unknown>)[
        'invocationId'
      ] = null
    },
    // Invocation checks
    doc => {
      doc.predicate.runDetails.metadata.invocationId =
        'https://github.com/other/repo/actions/runs/42/attempts/1'
    },
    doc => {
      doc.predicate.runDetails.metadata.invocationId = `${REPO_URL}/actions/runs/0/attempts/1`
    },
    doc => {
      doc.predicate.runDetails.metadata.invocationId = `${REPO_URL}/actions/runs/42/attempts/1/extra`
    },
    doc => {
      doc.predicate.runDetails.metadata.invocationId = `${REPO_URL}/actions/runs/99999999999999999999/attempts/1`
    },
    doc => {
      doc.predicate.runDetails.metadata.invocationId = `${REPO_URL}/actions/runs/42/attempts/99999999999999999999`
    },
  ]

  for (const mutate of cases) {
    const doc = makeValidAttestation()
    mutate(doc)
    assert.equal(readReservationAttestation(doc), undefined)
  }

  assert.equal(readReservationAttestation(null), undefined)
})
