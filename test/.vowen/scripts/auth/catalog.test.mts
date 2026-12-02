import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CI_CREDENTIAL_DEFINITIONS,
  CLAUDE_KEYCHAIN_ACCOUNT,
  CLAUDE_KEYCHAIN_SERVICE,
  CREDENTIAL_DEFINITIONS,
  PROVIDER_CREDENTIAL_DEFINITIONS,
  SLACK_CREDENTIAL_DEFINITION,
  SOCKET_API_TOKEN_CREDENTIAL_DEFINITION,
  credentialDefinition,
  credentialDefinitionHasEnvironment,
  credentialDefinitionsForProvider,
} from '../../../../.vowen/scripts/auth/catalog.mts'

test('catalog exports constants and aggregates all credential definitions', () => {
  assert.equal(CLAUDE_KEYCHAIN_SERVICE, 'Claude Code-credentials')
  assert.equal(CLAUDE_KEYCHAIN_ACCOUNT, 'claudeAiOauth')

  assert.equal(
    CREDENTIAL_DEFINITIONS.length,
    PROVIDER_CREDENTIAL_DEFINITIONS.length +
      2 +
      CI_CREDENTIAL_DEFINITIONS.length,
  )
  assert.ok(CREDENTIAL_DEFINITIONS.includes(SLACK_CREDENTIAL_DEFINITION))
  assert.ok(
    CREDENTIAL_DEFINITIONS.includes(SOCKET_API_TOKEN_CREDENTIAL_DEFINITION),
  )

  const prKey = credentialDefinition('github-ci-vowen-pr-app-private-key')
  assert.equal(prKey?.identityGroup, 'github-pr-app')
  assert.deepEqual(prKey?.setupSubject, {
    account: 'socket-pr-bot',
    kind: 'application',
  })
  assert.equal(prKey?.onePassword, undefined)

  const releaseKey = credentialDefinition(
    'github-ci-vowen-release-app-private-key',
  )
  assert.equal(releaseKey?.identityGroup, 'github-release-app')
  assert.deepEqual(releaseKey?.onePassword?.fieldLabels, [
    'private key',
    'private_key',
    'private-key',
  ])

  const releaseClientId = credentialDefinition(
    'github-ci-vowen-release-client-id',
  )
  assert.deepEqual(releaseClientId?.onePassword?.fieldLabels, [
    'client id',
    'client_id',
    'client-id',
  ])

  const gpgKey = credentialDefinition('github-ci-bot-gpg-private-key')
  assert.equal(gpgKey?.identityGroup, undefined)
  assert.equal(gpgKey?.setupSubject, undefined)
  assert.deepEqual(gpgKey?.subjectKinds, ['application', 'service-account'])
})

test('credentialDefinition, credentialDefinitionsForProvider, and credentialDefinitionHasEnvironment filter definitions', () => {
  assert.equal(credentialDefinition('does-not-exist'), undefined)

  const anthropicApiKey = credentialDefinition('anthropic-api-key')
  assert.ok(anthropicApiKey)
  assert.equal(credentialDefinitionHasEnvironment(anthropicApiKey), true)

  const cratesToken = credentialDefinition('crates-api-token')
  assert.ok(cratesToken)
  assert.equal(credentialDefinitionHasEnvironment(cratesToken), false)

  const anthropicDefs = credentialDefinitionsForProvider('anthropic')
  assert.deepEqual(
    anthropicDefs.map(def => def.definitionId),
    ['anthropic-api-key', 'claude-oauth-token'],
  )
  assert.deepEqual(credentialDefinitionsForProvider('unknown-provider'), [])
})
