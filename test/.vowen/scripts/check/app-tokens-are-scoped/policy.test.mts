import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseDocument } from 'yaml'

import {
  BOT_ACTION_NAME_RE,
  CANONICAL_MINTER_COMMAND,
  MINTER_FILE_RE,
  PERMISSIONS_ENV_RE,
  actionSpec,
  callerCredentialsMatch,
  fileActionSpec,
  hasCanonicalMinterDefinition,
  hasExactMinterEnvironment,
  hasExcessiveTokenScope,
  hasPermissionOverride,
  isBlankPermissionScope,
  repositoryScopeError,
} from '../../../../../.vowen/scripts/check/app-tokens-are-scoped/policy.mts'

import type { YAMLMap } from 'yaml'

function parseYamlMap(source: string): YAMLMap {
  return parseDocument(source).contents as YAMLMap
}

describe('app-tokens-are-scoped policy', () => {
  it('exposes canonical constants and regex patterns', () => {
    assert.equal(
      CANONICAL_MINTER_COMMAND,
      'node "${GITHUB_ACTION_PATH}/mint-app-installation-token.mjs"',
    )
    assert.equal(MINTER_FILE_RE.test('mint-app-installation-token.mjs'), true)
    assert.equal(MINTER_FILE_RE.test('mint-app-installation-token.mts'), true)
    assert.equal(MINTER_FILE_RE.test('other-script.mjs'), false)
    assert.equal(
      PERMISSIONS_ENV_RE.exec('  PERMISSIONS: {"contents":"read"}  ')?.groups
        ?.scope,
      '{"contents":"read"}',
    )
    assert.equal(
      BOT_ACTION_NAME_RE.test('./.github/actions/vowen/github-pr-app-token'),
      true,
    )
    assert.equal(
      BOT_ACTION_NAME_RE.test('./.github/actions/vowen/other-action'),
      false,
    )
  })

  it('resolves action specs from uses strings and file paths', () => {
    const prSpec = actionSpec('./.github/actions/vowen/github-pr-app-token')
    assert.equal(prSpec?.role, 'pr')
    assert.equal(prSpec?.clientId, 'VOWEN_PR_CLIENT_ID')
    assert.equal(prSpec?.privateKey, 'VOWEN_PR_APP_PRIVATE_KEY')

    const templateShorthandSpec = actionSpec(
      '$/.github/actions/vowen/github-release-app-token',
    )
    assert.equal(templateShorthandSpec?.role, 'release')

    assert.equal(actionSpec('./.github/actions/vowen/unknown'), undefined)

    assert.equal(
      fileActionSpec('.github/actions/vowen/github-issue-app-token/action.yml')
        ?.role,
      'issue',
    )
    assert.equal(
      fileActionSpec(
        'template\\base\\universal\\.github\\actions\\vowen\\github-payload-app-token\\action.yml',
      )?.role,
      'payload',
    )
    assert.equal(
      fileActionSpec('.github/actions/vowen/other/action.yml'),
      undefined,
    )
  })

  it('detects permission override inputs on action YAML maps', () => {
    assert.equal(
      hasPermissionOverride(
        parseYamlMap(`
owner:
  required: false
permission:
  default: read
`),
      ),
      true,
    )
    assert.equal(hasPermissionOverride(parseYamlMap('permissions: {}')), true)
    assert.equal(
      hasPermissionOverride(parseYamlMap('permission-contents: write')),
      true,
    )
    assert.equal(
      hasPermissionOverride(parseYamlMap('permission_issues: write')),
      true,
    )
    assert.equal(
      hasPermissionOverride(
        parseYamlMap(`
123: true
[a, b]: false
repositories: vowen
`),
      ),
      false,
    )
  })

  it('validates repository scope values', () => {
    assert.equal(repositoryScopeError('vowen'), undefined)
    assert.equal(
      repositoryScopeError(undefined),
      'Bot token callers must pass a non-blank repository scope.',
    )
    assert.equal(
      repositoryScopeError(123),
      'Bot token callers must pass a non-blank repository scope.',
    )
    assert.equal(
      repositoryScopeError('   '),
      'Bot token callers must pass a non-blank repository scope.',
    )
  })

  it('verifies approved caller credentials and payload forwarders', () => {
    const prSpec = actionSpec('./.github/actions/vowen/github-pr-app-token')
    const payloadSpec = actionSpec(
      './.github/actions/vowen/github-payload-app-token',
    )
    assert.ok(prSpec)
    assert.ok(payloadSpec)

    assert.equal(
      callerCredentialsMatch(
        prSpec,
        '.github/workflows/pr.yml',
        '${{ secrets.VOWEN_PR_CLIENT_ID }}',
        '${{ secrets.VOWEN_PR_APP_PRIVATE_KEY }}',
      ),
      true,
    )
    assert.equal(
      callerCredentialsMatch(
        prSpec,
        '.github/workflows/pr.yml',
        '${{ secrets.VOWEN_PR_CLIENT_ID || vars.VOWEN_PR_CLIENT_ID }}',
        '${{ secrets.VOWEN_PR_APP_PRIVATE_KEY }}',
      ),
      true,
    )
    assert.equal(
      callerCredentialsMatch(
        prSpec,
        '.github/workflows/pr.yml',
        "${{ inputs.checkout-ref == '' && github.ref == format('refs/heads/{0}', github.event.repository.default_branch) && (secrets.VOWEN_PR_CLIENT_ID || vars.VOWEN_PR_CLIENT_ID) || '' }}",
        "${{ inputs.checkout-ref == '' && github.ref == format('refs/heads/{0}', github.event.repository.default_branch) && secrets.VOWEN_PR_APP_PRIVATE_KEY || '' }}",
      ),
      true,
    )
    assert.equal(
      callerCredentialsMatch(
        prSpec,
        '.github/workflows/pr.yml',
        '${{ vars.VOWEN_PR_CLIENT_ID }}',
        '${{ secrets.VOWEN_PR_APP_PRIVATE_KEY }}',
      ),
      false,
    )
    assert.equal(
      callerCredentialsMatch(
        prSpec,
        '.github/actions/vowen/checkout/action.yml',
        '${{ inputs.payload-token-client-id }}',
        '${{ inputs.payload-token-private-key }}',
      ),
      false,
    )

    assert.equal(
      callerCredentialsMatch(
        payloadSpec,
        '.github/actions/vowen/checkout/action.yml',
        '${{ inputs.payload-token-client-id }}',
        '${{ inputs.payload-token-private-key }}',
      ),
      true,
    )
    assert.equal(
      callerCredentialsMatch(
        payloadSpec,
        'template\\base\\universal\\.github\\actions\\vowen\\setup-and-install\\action.yml',
        '${{ inputs.payload-token-client-id }}',
        '${{ inputs.payload-token-private-key }}',
      ),
      true,
    )
    assert.equal(
      callerCredentialsMatch(
        payloadSpec,
        '.github/actions/vowen/other/action.yml',
        '${{ inputs.payload-token-client-id }}',
        '${{ inputs.payload-token-private-key }}',
      ),
      false,
    )
  })

  it('enforces per-role token permission scopes', () => {
    assert.equal(hasExcessiveTokenScope(123, 'payload'), true)
    assert.equal(hasExcessiveTokenScope('{bad json', 'payload'), true)
    assert.equal(hasExcessiveTokenScope('null', 'payload'), true)
    assert.equal(hasExcessiveTokenScope('["contents"]', 'payload'), true)
    assert.equal(hasExcessiveTokenScope('{"contents":"read"}', undefined), true)

    assert.equal(
      hasExcessiveTokenScope('{"contents":"write"}', 'ci-fix-release'),
      false,
    )
    assert.equal(
      hasExcessiveTokenScope('{"contents":"write"}', 'maintenance-release'),
      false,
    )
    assert.equal(
      hasExcessiveTokenScope('{"contents":"read"}', 'ci-fix-release'),
      true,
    )

    assert.equal(
      hasExcessiveTokenScope(
        '{"contents":"write","issues":"write","pull_requests":"write"}',
        'pr-branch',
      ),
      false,
    )
    assert.equal(
      hasExcessiveTokenScope(
        '{"contents":"write","issues":"write","pull_requests":"write","actions":"read"}',
        'pr-branch',
      ),
      true,
    )

    assert.equal(
      hasExcessiveTokenScope('{"contents":"write"}', 'release'),
      false,
    )
    assert.equal(hasExcessiveTokenScope('{"contents":"read"}', 'release'), true)

    assert.equal(
      hasExcessiveTokenScope(
        '{"administration":"read","contents":"write"}',
        'release-ledger',
      ),
      false,
    )
    assert.equal(
      hasExcessiveTokenScope(
        '{"administration":"write","contents":"write"}',
        'release-ledger',
      ),
      true,
    )

    assert.equal(
      hasExcessiveTokenScope(
        '{"administration":"read","contents":"read"}',
        'release-ledger-read',
      ),
      false,
    )
    assert.equal(
      hasExcessiveTokenScope(
        '{"administration":"read","contents":"write"}',
        'release-ledger-read',
      ),
      true,
    )

    assert.equal(hasExcessiveTokenScope('{"issues":"write"}', 'issue'), false)
    assert.equal(hasExcessiveTokenScope('{"issues":"read"}', 'issue'), true)

    assert.equal(
      hasExcessiveTokenScope(
        '{"contents":"read","issues":"write","pull_requests":"write"}',
        'pr',
      ),
      false,
    )
    assert.equal(hasExcessiveTokenScope('{"contents":"read"}', 'pr'), true)

    assert.equal(
      hasExcessiveTokenScope('{"contents":"read"}', 'payload'),
      false,
    )
    assert.equal(
      hasExcessiveTokenScope('{"contents":"write"}', 'payload'),
      true,
    )
  })

  it('validates canonical minter definitions and environments', () => {
    const validAction = parseYamlMap(`
runs:
  using: composite
  steps:
    - id: app-token
      shell: bash
      run: ${CANONICAL_MINTER_COMMAND}
      env:
        APP_PRIVATE_KEY: \${{ inputs.private-key }}
        CLIENT_ID: \${{ inputs.client-id }}
        GITHUB_ACTION_PATH: \${{ github.action_path }}
        OWNER: \${{ inputs.owner || github.repository_owner }}
        PERMISSIONS: '{"contents":"read"}'
        REPOSITORIES: \${{ inputs.repositories }}
`)
    assert.equal(hasCanonicalMinterDefinition(validAction), true)

    const env = (validAction.getIn(['runs', 'steps', 0, 'env'], true) ??
      null) as unknown
    assert.equal(hasExactMinterEnvironment(env), true)

    assert.equal(
      hasCanonicalMinterDefinition(parseYamlMap('name: test')),
      false,
    )
    assert.equal(
      hasCanonicalMinterDefinition(
        parseYamlMap(`
runs:
  steps:
    - id: one
    - id: two
`),
      ),
      false,
    )
    assert.equal(
      hasCanonicalMinterDefinition(
        parseYamlMap(`
runs:
  steps:
    - scalar-step
`),
      ),
      false,
    )
    assert.equal(
      hasCanonicalMinterDefinition(
        parseYamlMap(`
runs:
  steps:
    - uses: actions/checkout@v4
`),
      ),
      false,
    )
    assert.equal(
      hasCanonicalMinterDefinition(
        parseYamlMap(`
runs:
  steps:
    - id: app-token
      shell: sh
      run: ${CANONICAL_MINTER_COMMAND}
      env: {}
`),
      ),
      false,
    )
    assert.equal(
      hasCanonicalMinterDefinition(
        parseYamlMap(`
runs:
  steps:
    - id: app-token
      shell: bash
      run:
        nested: map
      env: {}
`),
      ),
      false,
    )

    assert.equal(hasExactMinterEnvironment('not-a-map'), false)
    assert.equal(
      hasExactMinterEnvironment(
        parseYamlMap(`
[a]: 1
CLIENT_ID: x
GITHUB_ACTION_PATH: \${{ github.action_path }}
OWNER: \${{ inputs.owner || github.repository_owner }}
PERMISSIONS: '{}'
REPOSITORIES: vowen
`),
      ),
      false,
    )
    assert.equal(
      hasExactMinterEnvironment(
        parseYamlMap(`
APP_PRIVATE_KEY: x
CLIENT_ID: x
GITHUB_ACTION_PATH: wrong
OWNER: \${{ inputs.owner || github.repository_owner }}
PERMISSIONS: '{}'
REPOSITORIES: vowen
`),
      ),
      false,
    )
  })

  it('identifies blank and non-blank permission scopes', () => {
    assert.equal(isBlankPermissionScope(''), true)
    assert.equal(isBlankPermissionScope('   '), true)
    assert.equal(isBlankPermissionScope('""'), true)
    assert.equal(isBlankPermissionScope("'{}'"), true)
    assert.equal(isBlankPermissionScope('{}'), true)
    assert.equal(isBlankPermissionScope('\'{"contents":"read"}\''), false)
  })
})
