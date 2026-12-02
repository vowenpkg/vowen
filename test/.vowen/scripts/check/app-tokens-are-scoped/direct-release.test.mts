import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  directReleaseTrustIsPositive,
  isDirectReleaseActionProducer,
} from '../../../../../.vowen/scripts/check/app-tokens-are-scoped/direct-release.mts'

import type { DirectReleaseProducerBindings } from '../../../../../.vowen/scripts/check/app-tokens-are-scoped/direct-release.mts'

function validBindings(
  overrides: Partial<DirectReleaseProducerBindings> = {},
): DirectReleaseProducerBindings {
  return {
    condition: "${{ steps.content-trust.outputs.trusted == 'true' }}",
    command: 'node "$GITHUB_ACTION_PATH/mint-app-installation-token.mjs"',
    actionPath:
      '${{ github.workspace }}/.github/actions/vowen/github-release-app-token',
    clientId:
      '${{ secrets.VOWEN_RELEASE_CLIENT_ID || vars.VOWEN_RELEASE_CLIENT_ID }}',
    privateKey: '${{ secrets.VOWEN_RELEASE_APP_PRIVATE_KEY }}',
    owner: '${{ github.repository_owner }}',
    permissions: '{"actions":"write","contents":"read"}',
    repositories: '${{ github.event.repository.name }}',
    environmentNames: [
      'APP_PRIVATE_KEY',
      'CLIENT_ID',
      'GITHUB_ACTION_PATH',
      'OWNER',
      'PERMISSIONS',
      'REPOSITORIES',
    ],
    ...overrides,
  }
}

describe('directReleaseTrustIsPositive', () => {
  it('accepts positive trust atoms, conjunctions, and parenthesized groups', () => {
    assert.equal(
      directReleaseTrustIsPositive(
        "${{ steps.content-trust.outputs.trusted == 'true' }}",
      ),
      true,
    )
    assert.equal(
      directReleaseTrustIsPositive(
        '${{ steps.content-trust.outputs.trusted == "true" }}',
      ),
      true,
    )
    assert.equal(
      directReleaseTrustIsPositive(
        "${{ github.event_name != 'pull_request' && steps.content-trust.outputs.trusted == 'true' }}",
      ),
      true,
    )
    assert.equal(
      directReleaseTrustIsPositive(
        "${{ (github.ref == 'refs/heads/main' && (steps.content-trust.outputs.trusted == 'true')) }}",
      ),
      true,
    )
    assert.equal(
      directReleaseTrustIsPositive(
        "${{ github.event.head_commit.message != 'it''s && || ! ()' && steps.content-trust.outputs.trusted == \"true\" }}",
      ),
      true,
    )
    assert.equal(
      directReleaseTrustIsPositive(
        '${{ github.actor != "bot && || ! ()" && (steps.content-trust.outputs.trusted == \'true\') }}',
      ),
      true,
    )
    assert.equal(
      directReleaseTrustIsPositive(
        "${{ (github.actor == 'a''b' && steps.content-trust.outputs.trusted == 'true') }}",
      ),
      true,
    )
  })

  it('rejects non-expressions, negation, disjunction, malformed syntax, and unrelated conditions', () => {
    assert.equal(directReleaseTrustIsPositive(undefined), false)
    assert.equal(directReleaseTrustIsPositive(123), false)
    assert.equal(
      directReleaseTrustIsPositive(
        "steps.content-trust.outputs.trusted == 'true'",
      ),
      false,
    )
    assert.equal(
      directReleaseTrustIsPositive(
        "${{ !inputs.skip && steps.content-trust.outputs.trusted == 'true' }}",
      ),
      false,
    )
    assert.equal(
      directReleaseTrustIsPositive(
        "${{ inputs.force || steps.content-trust.outputs.trusted == 'true' }}",
      ),
      false,
    )
    assert.equal(
      directReleaseTrustIsPositive(
        "${{ steps.content-trust.outputs.trusted == 'true') }}",
      ),
      false,
    )
    assert.equal(
      directReleaseTrustIsPositive(
        "${{ (steps.content-trust.outputs.trusted == 'true' }}",
      ),
      false,
    )
    assert.equal(
      directReleaseTrustIsPositive(
        "${{ 'unclosed && steps.content-trust.outputs.trusted == 'true' }}",
      ),
      false,
    )
    assert.equal(
      directReleaseTrustIsPositive(
        "${{ && steps.content-trust.outputs.trusted == 'true' }}",
      ),
      false,
    )
    assert.equal(
      directReleaseTrustIsPositive(
        "${{ (steps.content-trust.outputs.trusted) == ('true') }}",
      ),
      false,
    )
    assert.equal(
      directReleaseTrustIsPositive(
        "${{ steps.content-trust.outputs.trusted == 'false' }}",
      ),
      false,
    )
  })
})

describe('isDirectReleaseActionProducer', () => {
  it('accepts valid direct release producer bindings with both command styles and secret-only client id', () => {
    assert.equal(isDirectReleaseActionProducer(validBindings()), true)
    assert.equal(
      isDirectReleaseActionProducer(
        validBindings({
          command:
            '  \tnode\t"${GITHUB_ACTION_PATH}/mint-app-installation-token.mjs"  ',
          clientId: '${{ secrets.VOWEN_RELEASE_CLIENT_ID }}',
        }),
      ),
      true,
    )
  })

  it('rejects invalid command, actionPath, credentials, owner, repositories, permissions, or env names', () => {
    assert.equal(
      isDirectReleaseActionProducer(validBindings({ condition: 'true' })),
      false,
    )
    assert.equal(
      isDirectReleaseActionProducer(validBindings({ command: 42 })),
      false,
    )
    assert.equal(
      isDirectReleaseActionProducer(
        validBindings({ command: 'node mint-app-installation-token.mjs' }),
      ),
      false,
    )
    assert.equal(
      isDirectReleaseActionProducer(validBindings({ actionPath: undefined })),
      false,
    )
    assert.equal(
      isDirectReleaseActionProducer(
        validBindings({
          actionPath:
            '${{ github.workspace }}/.github/actions/vowen/github-release-app-token\n',
        }),
      ),
      false,
    )
    assert.equal(
      isDirectReleaseActionProducer(
        validBindings({ clientId: '${{ vars.VOWEN_RELEASE_CLIENT_ID }}' }),
      ),
      false,
    )
    assert.equal(
      isDirectReleaseActionProducer(
        validBindings({
          privateKey: '${{ vars.VOWEN_RELEASE_APP_PRIVATE_KEY }}',
        }),
      ),
      false,
    )
    assert.equal(
      isDirectReleaseActionProducer(validBindings({ owner: 'example-org' })),
      false,
    )
    assert.equal(
      isDirectReleaseActionProducer(
        validBindings({ repositories: '${{ github.repository }}' }),
      ),
      false,
    )
    assert.equal(
      isDirectReleaseActionProducer(validBindings({ permissions: undefined })),
      false,
    )
    assert.equal(
      isDirectReleaseActionProducer(
        validBindings({ permissions: '{bad json' }),
      ),
      false,
    )
    assert.equal(
      isDirectReleaseActionProducer(validBindings({ permissions: 'null' })),
      false,
    )
    assert.equal(
      isDirectReleaseActionProducer(validBindings({ permissions: '[]' })),
      false,
    )
    assert.equal(
      isDirectReleaseActionProducer(
        validBindings({ permissions: '{"actions":"write"}' }),
      ),
      false,
    )
    assert.equal(
      isDirectReleaseActionProducer(
        validBindings({
          permissions: '{"actions":"write","contents":"write"}',
        }),
      ),
      false,
    )
    assert.equal(
      isDirectReleaseActionProducer(
        validBindings({ environmentNames: ['APP_PRIVATE_KEY', 'CLIENT_ID'] }),
      ),
      false,
    )
    assert.equal(
      isDirectReleaseActionProducer(
        validBindings({
          environmentNames: [
            'APP_PRIVATE_KEY',
            'CLIENT_ID',
            'GITHUB_ACTION_PATH',
            'OWNER',
            'PERMISSIONS',
            'EXTRA',
          ],
        }),
      ),
      false,
    )
  })
})
