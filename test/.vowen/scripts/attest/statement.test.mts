import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildIntotoStatement,
  INTOTO_PAYLOAD_TYPE,
  INTOTO_STATEMENT_V1_TYPE,
} from '../../../../.vowen/scripts/attest/statement.mts'
import type { Predicate } from '../../../../.vowen/scripts/attest/provenance.mts'
import type { Subject } from '../../../../.vowen/scripts/attest/subject.mts'

test('buildIntotoStatement wraps subjects and predicate in in-toto v1 shape', () => {
  const subjects: Subject[] = [
    { digest: { sha256: 'a'.repeat(64) }, name: 'pkg.tgz' },
  ]
  const predicate: Predicate = {
    params: { buildDefinition: { buildType: 'test' } },
    type: 'https://slsa.dev/provenance/v1',
  }

  const statement = buildIntotoStatement(subjects, predicate)

  assert.equal(INTOTO_PAYLOAD_TYPE, 'application/vnd.in-toto+json')
  assert.deepEqual(statement, {
    _type: INTOTO_STATEMENT_V1_TYPE,
    predicate: predicate.params,
    predicateType: predicate.type,
    subject: subjects,
  })
  assert.notEqual(statement.subject, subjects)
})
