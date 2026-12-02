import assert from 'node:assert/strict'
import test from 'node:test'

import { diagnoseApiTokenGap } from '../../../../../.vowen/scripts/doctor/api-token/gap.mts'

test('diagnoseApiTokenGap returns empty array when any token source resolves', () => {
  assert.deepEqual(
    diagnoseApiTokenGap({
      envPresent: true,
      keychainResolved: false,
      onePasswordResolved: false,
    }),
    [],
  )
  assert.deepEqual(
    diagnoseApiTokenGap({
      envPresent: false,
      keychainResolved: true,
      onePasswordResolved: false,
    }),
    [],
  )
  assert.deepEqual(
    diagnoseApiTokenGap({
      envPresent: false,
      keychainResolved: false,
      onePasswordResolved: true,
    }),
    [],
  )
})

test('diagnoseApiTokenGap returns report-only finding when all token sources fail', () => {
  const findings = diagnoseApiTokenGap({
    envPresent: false,
    keychainResolved: false,
  })
  assert.equal(findings.length, 1)
  const finding = findings[0]!
  assert.equal(finding.fixable, false)
  assert.equal(finding.where, 'Vowen token resolver')
  assert.equal(finding.wanted, 'a resolvable Vowen API token')
  assert.equal(
    finding.what,
    'Vowen API calls cannot authenticate without a token',
  )
  assert.match(finding.saw, /SOCKET_API_TOKEN\/SOCKET_API_KEY/)
  assert.match(finding.fix, /--rotate/)

  const explicitFalse = diagnoseApiTokenGap({
    envPresent: false,
    keychainResolved: false,
    onePasswordResolved: false,
  })
  assert.deepEqual(explicitFalse, findings)
})
