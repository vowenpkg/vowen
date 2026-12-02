import assert from 'node:assert/strict'
import test from 'node:test'

import {
  allowsAction,
  classifyAccessPage,
  extractAllowedActions,
  parseOidcConnection,
  parseTrustedPublisherForm,
  parseTrustedPublisherReadResult,
} from '../../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/parse.mts'

function makeOidcConnectionPayload(
  connections: unknown[],
  extraContext: Record<string, unknown> = {},
): string {
  return `<script>window.__context__=${JSON.stringify({
    context: {
      oidcConnections: connections,
      ...extraContext,
    },
  })}</script>`
}

test('classifyAccessPage distinguishes challenge, auth, step-up, configured, unconfigured, and error', () => {
  assert.equal(
    classifyAccessPage({
      body: '<html><title>Just a moment...</title></html>',
      status: 200,
    }),
    'challenge',
  )
  assert.equal(classifyAccessPage({ status: 401 }), 'auth')
  assert.equal(classifyAccessPage({ status: 403 }), 'auth')
  assert.equal(
    classifyAccessPage({
      body: 'Please Sign in to npm to continue',
      status: 200,
    }),
    'auth',
  )
  assert.equal(
    classifyAccessPage({
      body: 'Sign in to npm banner beside Trusted Publisher',
      status: 200,
    }),
    'unconfigured',
  )
  assert.equal(
    classifyAccessPage({
      body: '{"escalateType":"tfa","action":"/escalate"}',
      status: 200,
    }),
    'step-up',
  )
  assert.equal(
    classifyAccessPage({
      body: '{\\"escalateType\\":\\"tfa\\",\\"action\\":\\"/escalate\\"}',
      status: 200,
    }),
    'step-up',
  )
  assert.equal(classifyAccessPage({ status: 500 }), 'error')
  assert.equal(classifyAccessPage({ status: 199 }), 'error')

  assert.equal(
    classifyAccessPage({
      body: makeOidcConnectionPayload([
        {
          config: {
            repository_name: 'repo',
            repository_owner: 'example-org',
            workflow: 'publish-npm.yml',
          },
          deleted: null,
        },
      ]),
      status: 200,
    }),
    'configured',
  )
  assert.equal(
    classifyAccessPage({
      body: '<span id="github-repoInfo">example-org/repo</span>',
      status: 200,
    }),
    'configured',
  )
  assert.equal(
    classifyAccessPage({
      body: '{"trustedPublisher":{}}',
      status: 200,
    }),
    'configured',
  )
  assert.equal(
    classifyAccessPage({
      body: '{\\"trustedPublisherConfigured\\":true}',
      status: 200,
    }),
    'configured',
  )

  assert.equal(
    classifyAccessPage({
      body: '<div>Trusted Publisher</div>',
      status: 200,
    }),
    'unconfigured',
  )
  assert.equal(
    classifyAccessPage({
      body: '<div>Publishing access</div>',
      status: 200,
    }),
    'unconfigured',
  )
  assert.equal(
    classifyAccessPage({
      body: '{"publishingAccess":"tfa-always-required"}',
      status: 200,
    }),
    'unconfigured',
  )
  assert.equal(
    classifyAccessPage({
      body: '<html><body>Unexpected markup</body></html>',
      status: 200,
    }),
    'error',
  )
})

test('parseTrustedPublisherReadResult handles unconfigured, configured, and reconcile-required states', () => {
  assert.deepEqual(parseTrustedPublisherReadResult({ state: 'unconfigured' }), {
    bindings: [],
    current: undefined,
    state: 'unconfigured',
  })

  const configured = parseTrustedPublisherReadResult({
    current: {
      allowManageDistTags: true,
      allowNpmPublish: false,
      environmentName: 'publish-npm',
      id: 'pub-1',
      permissions: ['createStagedPackage', 'manageDistTags'],
      provider: 'github',
      repositoryName: 'repo',
      repositoryOwner: 'example-org',
      workflowFilename: 'publish-npm.yml',
    },
    state: 'configured',
  })
  assert.deepEqual(configured, {
    bindings: [
      {
        allowedActions: ['npm stage publish', 'npm dist-tag'],
        environmentName: 'publish-npm',
        id: 'pub-1',
        provider: 'github',
        rawPermissions: ['createStagedPackage', 'manageDistTags'],
        repositoryName: 'repo',
        repositoryOwner: 'example-org',
        unmappedPermissions: [],
        workflowFilename: 'publish-npm.yml',
      },
    ],
    current: {
      allowedActions: ['npm stage publish', 'npm dist-tag'],
      environmentName: 'publish-npm',
      id: 'pub-1',
      provider: 'github',
      rawPermissions: ['createStagedPackage', 'manageDistTags'],
      repositoryName: 'repo',
      repositoryOwner: 'example-org',
      unmappedPermissions: [],
      workflowFilename: 'publish-npm.yml',
    },
    state: 'configured',
  })

  const reconcileRequired = parseTrustedPublisherReadResult({
    bindings: [
      {
        allowManageDistTags: false,
        allowNpmPublish: true,
        environmentName: '',
        repositoryName: 'repo',
        repositoryOwner: 'example-org',
        workflowFilename: 'npm-publish.yml',
      },
    ],
    state: 'reconcile-required',
  })
  assert.deepEqual(reconcileRequired, {
    bindings: [
      {
        allowedActions: ['npm publish'],
        environmentName: '',
        repositoryName: 'repo',
        repositoryOwner: 'example-org',
        unmappedPermissions: [],
        workflowFilename: 'npm-publish.yml',
      },
    ],
    current: undefined,
    state: 'reconcile-required',
  })
})

test('parseTrustedPublisherReadResult rejects invalid envelopes, bindings, and mismatched flags', () => {
  assert.throws(
    () =>
      parseTrustedPublisherReadResult({
        extra: 1,
        state: 'unconfigured',
      }),
    /invalid unconfigured state/,
  )
  assert.throws(
    () => parseTrustedPublisherReadResult({ state: 'error' }),
    /did not produce a settings state: error/,
  )
  assert.throws(
    () =>
      parseTrustedPublisherReadResult({
        current: {},
        extra: true,
        state: 'configured',
      }),
    /invalid state/,
  )
  assert.throws(
    () =>
      parseTrustedPublisherReadResult({
        bindings: [],
        state: 'reconcile-required',
      }),
    /invalid bindings/,
  )
  assert.throws(
    () =>
      parseTrustedPublisherReadResult({
        current: null,
        state: 'configured',
      }),
    /invalid binding/,
  )
  assert.throws(
    () =>
      parseTrustedPublisherReadResult({
        current: {
          allowManageDistTags: false,
          allowNpmPublish: false,
          environmentName: 'publish-npm',
          id: '',
          permissions: [],
          provider: 'github',
          repositoryName: 'repo',
          repositoryOwner: 'example-org',
          workflowFilename: 'publish-npm.yml',
        },
        state: 'configured',
      }),
    /invalid binding/,
  )
  assert.throws(
    () =>
      parseTrustedPublisherReadResult({
        current: {
          allowManageDistTags: false,
          allowNpmPublish: false,
          environmentName: 'publish-npm',
          id: 'pub-1',
          permissions: ['unknownPermission'],
          provider: 'github',
          repositoryName: 'repo',
          repositoryOwner: 'example-org',
          workflowFilename: 'publish-npm.yml',
        },
        state: 'configured',
      }),
    /invalid binding/,
  )
  assert.throws(
    () =>
      parseTrustedPublisherReadResult({
        current: {
          allowManageDistTags: false,
          allowNpmPublish: 'no',
          environmentName: 'publish-npm',
          repositoryName: 'repo',
          repositoryOwner: 'example-org',
          workflowFilename: 'publish-npm.yml',
        },
        state: 'configured',
      }),
    /invalid binding/,
  )
  assert.throws(
    () =>
      parseTrustedPublisherReadResult({
        current: {
          allowManageDistTags: false,
          allowNpmPublish: true,
          environmentName: 'publish-npm',
          id: 'pub-1',
          permissions: ['createStagedPackage'],
          provider: 'github',
          repositoryName: 'repo',
          repositoryOwner: 'example-org',
          workflowFilename: 'publish-npm.yml',
        },
        state: 'configured',
      }),
    /invalid binding/,
  )
})

test('parseOidcConnection handles brackets in strings, deleted rows, unmapped claims, and permission tokens', () => {
  assert.equal(parseOidcConnection('<html>no key</html>'), undefined)
  assert.equal(parseOidcConnection('{"oidcConnections":null}'), undefined)
  assert.equal(parseOidcConnection('{"oidcConnections":[{}'), undefined)
  assert.equal(
    parseOidcConnection('{"oidcConnections":["unterminated}'),
    undefined,
  )
  assert.equal(parseOidcConnection('{"oidcConnections":[bad json]}'), undefined)
  assert.equal(
    parseOidcConnection(
      makeOidcConnectionPayload([
        {
          config: {
            repository_name: 'repo',
            repository_owner: 'example-org',
            workflow: 'publish-npm.yml',
          },
          deleted: '2026-01-01T00:00:00Z',
        },
      ]),
    ),
    undefined,
  )

  const parsed = parseOidcConnection(
    makeOidcConnectionPayload([
      {
        config: {
          durable_ids: { repository_id: '1', repository_owner_id: null },
          environment_name: 'env[1]"quoted"\\slash',
          extra_claim: [[1]],
          repository_name: 'repo',
          repository_owner: 'example-org',
          workflow: 'publish-npm.yml',
        },
        config_id: 'cfg-1',
        deleted: null,
        permissions: [
          '',
          'createStagedPackage',
          'stagePublish',
          'manageDistTags',
          'mysteryGrant',
          'mysteryGrant',
        ],
        publisher: 'github',
      },
      {
        config: {
          environment_name: '',
          repository_name: 'repo-2',
          repository_owner: 'example-org',
          workflow: 'other.yml',
        },
        deleted: null,
      },
    ]),
  )
  assert.deepEqual(parsed, {
    allowedActions: ['npm stage publish', 'npm dist-tag'],
    environmentName: 'env[1]"quoted"\\slash',
    id: 'cfg-1',
    provider: 'github',
    rawPermissions: [
      '',
      'createStagedPackage',
      'stagePublish',
      'manageDistTags',
      'mysteryGrant',
      'mysteryGrant',
    ],
    repositoryName: 'repo',
    repositoryOwner: 'example-org',
    unmappedClaims: ['extra_claim', 'multiple-connections'],
    unmappedPermissions: ['mysteryGrant'],
    workflowFilename: 'publish-npm.yml',
  })

  const minimal = parseOidcConnection(
    makeOidcConnectionPayload([
      {
        config: {
          environment_name: null,
          repository_name: 'repo',
          repository_owner: 'example-org',
          workflow: 'publish-npm.yml',
        },
      },
    ]),
  )
  assert.deepEqual(minimal, {
    allowedActions: [],
    environmentName: undefined,
    id: undefined,
    provider: undefined,
    rawPermissions: [],
    repositoryName: 'repo',
    repositoryOwner: 'example-org',
    unmappedPermissions: [],
    workflowFilename: 'publish-npm.yml',
  })
})

test('parseTrustedPublisherForm falls back from data payload to rendered HTML markers', () => {
  assert.equal(parseTrustedPublisherForm('<div>nothing here</div>'), undefined)

  const fromData = parseTrustedPublisherForm(
    makeOidcConnectionPayload([
      {
        config: {
          repository_name: 'repo',
          repository_owner: 'example-org',
          workflow: 'publish-npm.yml',
        },
      },
    ]),
  )
  assert.equal(fromData?.repositoryName, 'repo')

  const fullMarkup = parseTrustedPublisherForm(`
    <span id="github-repoInfo">example-org/repo</span>
    <span id="github-workflowName">publish-npm.yml</span>
    <span id="github-environmentName">publish-npm</span>
    <div>
      <span>Permissions:</span>
      <code>npm stage publish</code>
      <span>npm dist-tag</span>
      <code>unrelated</code>
    </div>
  `)
  assert.deepEqual(fullMarkup, {
    allowedActions: ['npm stage publish', 'npm dist-tag'],
    environmentName: 'publish-npm',
    repositoryName: 'repo',
    repositoryOwner: 'example-org',
    unmappedPermissions: [],
    workflowFilename: 'publish-npm.yml',
  })

  const ownerOnlyAndJsonEnv = parseTrustedPublisherForm(`
    <span id="github-repoInfo">example-org</span>
    <script>{\\"githubEnvironmentName\\":\\"staging\\"}</script>
  `)
  assert.deepEqual(ownerOnlyAndJsonEnv, {
    allowedActions: [],
    environmentName: 'staging',
    repositoryName: undefined,
    repositoryOwner: 'example-org',
    unmappedPermissions: [],
    workflowFilename: undefined,
  })

  const workflowOnlyAndEmptyRepo = parseTrustedPublisherForm(`
    <span id="github-repoInfo">   </span>
    <span id="github-workflowName">   </span>
    <span id="github-environmentName">   </span>
  `)
  assert.deepEqual(workflowOnlyAndEmptyRepo, {
    allowedActions: [],
    environmentName: undefined,
    repositoryName: undefined,
    repositoryOwner: undefined,
    unmappedPermissions: [],
    workflowFilename: undefined,
  })
})

test('extractAllowedActions and allowsAction normalize summary chips, form checkboxes, and raw tokens', () => {
  assert.deepEqual(
    extractAllowedActions(`
      <div>
        <span>Permissions:</span>
        <code>  NPM   Stage   Publish </code>
        <span>npm publish</span>
        <code>npm dist-tag</code>
      </div>
    `),
    ['npm stage publish', 'npm publish', 'npm dist-tag'],
  )

  assert.deepEqual(
    extractAllowedActions(
      '<input type="checkbox" id="oidc-allow-publish">' +
        '<input type="checkbox" id="oidc-allow-manage-dist-tags">',
    ),
    ['npm stage publish'],
  )

  assert.deepEqual(
    extractAllowedActions(
      '<input type="checkbox" id="oidc-allow-publish" checked>' +
        '<input type="checkbox" id="oidc-allow-manage-dist-tags" checked>',
    ),
    ['npm stage publish', 'npm publish', 'npm dist-tag'],
  )

  assert.equal(allowsAction(['npm stage publish'], 'stage-publish'), true)
  assert.equal(allowsAction(['npm stage publish'], 'publish'), false)
  assert.equal(allowsAction(['npm publish'], 'publish'), true)
  assert.equal(allowsAction(['createPackage'], 'publish'), true)
  assert.equal(allowsAction(['npm dist-tag'], 'dist-tag'), true)
  assert.equal(allowsAction(['npm stage publish'], 'dist-tag'), false)
})
