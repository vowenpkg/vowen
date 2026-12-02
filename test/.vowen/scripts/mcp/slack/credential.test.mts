import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { SLACK_CREDENTIAL_DEFINITION } from '../../../../../.vowen/scripts/auth/catalog.mts'
import type { CredentialResolution } from '../../../../../.vowen/scripts/auth/resolve.mts'
import {
  missingTokenMessage,
  readSlackUserToken,
  resolveSlackUserToken,
  SLACK_CREDENTIAL_DEFINITION_ID,
  SLACK_TOKEN_ENV_VAR,
} from '../../../../../.vowen/scripts/mcp/slack/credential.mts'

test('exports expected Slack credential constants and missingTokenMessage', () => {
  assert.equal(SLACK_CREDENTIAL_DEFINITION_ID, 'slack-user-token')
  assert.equal(SLACK_TOKEN_ENV_VAR, 'SLACK_USER_TOKEN')

  const message = missingTokenMessage()
  assert.match(message, /slack-user-token/)
  assert.match(message, /SLACK_USER_TOKEN/)
  assert.match(message, /pnpm run setup:credentials/)
})

test('resolveSlackUserToken forwards definitionId and options to custom resolver', async () => {
  const calls: Array<{ definitionId: string; options: unknown }> = []
  const expected: CredentialResolution = {
    definition: SLACK_CREDENTIAL_DEFINITION,
    source: 'environment',
    status: 'resolved',
    value: 'xoxp-test-token',
  }

  const result = await resolveSlackUserToken({
    env: { SLACK_USER_TOKEN: 'xoxp-test-token' },
    mode: 'background',
    resolve: async (definitionId, options) => {
      calls.push({ definitionId, options })
      return expected
    },
  })

  assert.deepEqual(result, expected)
  assert.deepEqual(calls, [
    {
      definitionId: 'slack-user-token',
      options: {
        env: { SLACK_USER_TOKEN: 'xoxp-test-token' },
        mode: 'background',
      },
    },
  ])
})

test('resolveSlackUserToken and readSlackUserToken default to resolveCatalogCredential cleanly', async () => {
  const unavailable = await resolveSlackUserToken({
    clear: () => {},
    env: {},
    mode: 'background',
    profile: async () => undefined,
  })
  assert.equal(unavailable.status, 'unavailable')
  assert.equal(unavailable.value, undefined)

  const token = await readSlackUserToken({
    clear: () => {},
    env: {},
    mode: 'background',
    profile: async () => undefined,
  })
  assert.equal(token, undefined)
})

test('readSlackUserToken returns resolved token value or undefined', async () => {
  const present = await readSlackUserToken({
    resolve: async () => ({
      definition: SLACK_CREDENTIAL_DEFINITION,
      source: 'fnox',
      status: 'resolved',
      value: 'xoxp-secret',
    }),
  })
  assert.equal(present, 'xoxp-secret')

  const absent = await readSlackUserToken({
    resolve: async () => ({
      definition: SLACK_CREDENTIAL_DEFINITION,
      reason: 'credential-absent',
      status: 'unavailable',
    }),
  })
  assert.equal(absent, undefined)
})

test('credential module throws when Slack credential definition lacks environment mapping', () => {
  const credentialUrl = pathToFileURL(
    '.vowen/scripts/mcp/slack/credential.mts',
  ).href
  const script = `
    import assert from 'node:assert/strict'
    import { registerHooks } from 'node:module'
    const hooks = registerHooks({
      load(url, context, nextLoad) {
        if (url === 'mock:slack-invalid-catalog') {
          return {
            format: 'module',
            shortCircuit: true,
            source: 'export function credentialDefinition() { return undefined }',
          }
        }
        return nextLoad(url, context)
      },
      resolve(specifier, context, nextResolve) {
        if (
          context.parentURL === ${JSON.stringify(credentialUrl)} &&
          specifier === '../../auth/catalog.mts'
        ) {
          return { shortCircuit: true, url: 'mock:slack-invalid-catalog' }
        }
        return nextResolve(specifier, context)
      },
    })
    try {
      await assert.rejects(
        () => import(${JSON.stringify(credentialUrl)}),
        /Slack credential definition is invalid\\./,
      )
    } finally {
      hooks.deregister()
    }
  `
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '--eval', script],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 0, result.stderr)
})
