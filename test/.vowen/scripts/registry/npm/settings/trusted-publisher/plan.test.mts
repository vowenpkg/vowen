import assert from 'node:assert/strict'
import test from 'node:test'

import { PUBLISH_FIRST } from '../../../../../../../.vowen/scripts/registry/npm/settings/migrations.mts'
import type { TrustedPublisherCurrent } from '../../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/parse.mts'
import {
  CANONICAL_ALLOW_MANAGE_DIST_TAGS,
  CANONICAL_ALLOW_NPM_PUBLISH,
  CANONICAL_ENVIRONMENT_NAME,
  CANONICAL_FAMILY_WORKFLOW_FILENAME,
  CANONICAL_WORKFLOW_FILENAME,
  describeReadActions,
  desiredTrustedPublisher,
  diffTrustedPublisher,
  formatApplySummary,
  formatPartialSaveFailure,
  isNapiPlatformPackage,
  LEGACY_WORKFLOW_FILENAMES,
  legacyPublisherPermissionMismatch,
  renderPlannedEdits,
  renderReadTable,
  verifySavedState,
  VOWEN_REGISTRY_REPO_NAME,
  VOWEN_REGISTRY_REPO_OWNER,
  VOWEN_REGISTRY_SCOPE,
} from '../../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/plan.mts'
import type {
  AccessReadRow,
  ApplyResult,
  TrustedPublisherDesired,
} from '../../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/plan.mts'

function makeCurrent(
  overrides: Partial<TrustedPublisherCurrent> = {},
): TrustedPublisherCurrent {
  return {
    allowedActions: ['npm stage publish', 'npm dist-tag'],
    environmentName: CANONICAL_ENVIRONMENT_NAME,
    provider: 'github',
    repositoryName: 'demo-repo',
    repositoryOwner: 'example-org',
    unmappedPermissions: [],
    workflowFilename: CANONICAL_WORKFLOW_FILENAME,
    ...overrides,
  }
}

function makeDesired(
  overrides: Partial<TrustedPublisherDesired> = {},
): TrustedPublisherDesired {
  return {
    allowManageDistTags: CANONICAL_ALLOW_MANAGE_DIST_TAGS,
    allowNpmPublish: CANONICAL_ALLOW_NPM_PUBLISH,
    environmentName: CANONICAL_ENVIRONMENT_NAME,
    repositoryName: 'demo-repo',
    repositoryOwner: 'example-org',
    workflowFilename: CANONICAL_WORKFLOW_FILENAME,
    ...overrides,
  }
}

test('canonical constants mirror PUBLISH_FIRST migration law', () => {
  assert.equal(
    CANONICAL_WORKFLOW_FILENAME,
    PUBLISH_FIRST.workflows['npm-publish.yml'],
  )
  assert.equal(
    CANONICAL_ENVIRONMENT_NAME,
    PUBLISH_FIRST.environments['npm-publish'],
  )
  assert.equal(
    CANONICAL_FAMILY_WORKFLOW_FILENAME,
    PUBLISH_FIRST.workflows['npm-publish-packages.yml'],
  )
  assert.equal(CANONICAL_ALLOW_NPM_PUBLISH, false)
  assert.equal(CANONICAL_ALLOW_MANAGE_DIST_TAGS, true)
  assert.deepEqual(LEGACY_WORKFLOW_FILENAMES, [
    ...Object.keys(PUBLISH_FIRST.workflows),
    '_local-not-for-reuse-provenance.yml',
  ])
  assert.equal(VOWEN_REGISTRY_SCOPE, '@vowen-registry/')
  assert.equal(VOWEN_REGISTRY_REPO_OWNER, 'example-org')
  assert.equal(VOWEN_REGISTRY_REPO_NAME, 'vowen-registry')
})

test('isNapiPlatformPackage matches exact -<platform> suffix and rejects near misses', () => {
  const platforms = ['', 'darwin-arm64', 'linux-x64-gnu']
  assert.equal(
    isNapiPlatformPackage('@stuie/core-linux-x64-gnu', platforms),
    true,
  )
  assert.equal(isNapiPlatformPackage('@stuie/core-darwin', platforms), false)
  assert.equal(isNapiPlatformPackage('@stuie/core', platforms), false)
  assert.equal(isNapiPlatformPackage('@stuie/core-', platforms), false)
  assert.equal(isNapiPlatformPackage('@stuie/core-darwin-arm64', []), false)
})

test('desiredTrustedPublisher resolves repo from override or current and handles invalid inputs', () => {
  assert.equal(desiredTrustedPublisher({ pkg: 'demo-pkg' }), undefined)
  assert.equal(
    desiredTrustedPublisher({
      current: makeCurrent({ repositoryOwner: undefined }),
      pkg: 'demo-pkg',
    }),
    undefined,
  )
  assert.equal(
    desiredTrustedPublisher({
      current: makeCurrent({ repositoryName: undefined }),
      pkg: 'demo-pkg',
    }),
    undefined,
  )
  assert.equal(
    desiredTrustedPublisher({ pkg: 'demo-pkg', repoOverride: 'no-slash' }),
    undefined,
  )
  assert.equal(
    desiredTrustedPublisher({
      pkg: 'demo-pkg',
      repoOverride: '/missing-owner',
    }),
    undefined,
  )
  assert.equal(
    desiredTrustedPublisher({ pkg: 'demo-pkg', repoOverride: 'owner/' }),
    undefined,
  )

  assert.deepEqual(
    desiredTrustedPublisher({
      current: makeCurrent(),
      pkg: 'demo-pkg',
    }),
    makeDesired(),
  )

  assert.deepEqual(
    desiredTrustedPublisher({
      current: makeCurrent(),
      environmentOverride: 'custom-env',
      napiPlatforms: ['darwin-arm64'],
      pkg: '@vowen-registry/core',
      repoOverride: 'Example-Org/Vowen-Registry',
    }),
    makeDesired({
      environmentName: 'custom-env',
      repositoryName: 'Vowen-Registry',
      repositoryOwner: 'Example-Org',
      workflowFilename: CANONICAL_FAMILY_WORKFLOW_FILENAME,
    }),
  )

  assert.deepEqual(
    desiredTrustedPublisher({
      pkg: '@vowen-registry/core',
      repoOverride: 'other-org/vowen-registry',
    }),
    makeDesired({
      repositoryName: 'vowen-registry',
      repositoryOwner: 'other-org',
      workflowFilename: CANONICAL_WORKFLOW_FILENAME,
    }),
  )

  assert.deepEqual(
    desiredTrustedPublisher({
      pkg: '@vowen/other',
      repoOverride: `${VOWEN_REGISTRY_REPO_OWNER}/${VOWEN_REGISTRY_REPO_NAME}`,
      workflowOverride: 'custom.yml',
    }),
    makeDesired({
      repositoryName: VOWEN_REGISTRY_REPO_NAME,
      repositoryOwner: VOWEN_REGISTRY_REPO_OWNER,
      workflowFilename: 'custom.yml',
    }),
  )
})

test('diffTrustedPublisher detects conforming, unconfigured, empty, and permission drifts', () => {
  const desired = makeDesired()
  assert.deepEqual(
    diffTrustedPublisher({ current: makeCurrent(), desired }),
    [],
  )

  assert.deepEqual(diffTrustedPublisher({ current: undefined, desired }), [
    { field: 'repositoryOwner', from: '(empty)', to: 'example-org' },
    { field: 'repositoryName', from: '(empty)', to: 'demo-repo' },
    {
      field: 'workflowName',
      from: '(empty)',
      to: CANONICAL_WORKFLOW_FILENAME,
    },
    {
      field: 'githubEnvironmentName',
      from: '(empty)',
      to: CANONICAL_ENVIRONMENT_NAME,
    },
    {
      field: 'oidc-allow-manage-dist-tags',
      from: 'unchecked',
      to: 'checked',
    },
  ])

  assert.deepEqual(
    diffTrustedPublisher({
      current: makeCurrent({
        allowedActions: ['npm publish', 'npm stage publish'],
        environmentName: '',
        workflowFilename: 'npm-publish.yml',
      }),
      desired: makeDesired({
        allowManageDistTags: false,
        allowNpmPublish: true,
      }),
    }),
    [
      {
        field: 'workflowName',
        from: 'npm-publish.yml',
        to: CANONICAL_WORKFLOW_FILENAME,
      },
      {
        field: 'githubEnvironmentName',
        from: '(empty)',
        to: CANONICAL_ENVIRONMENT_NAME,
      },
    ],
  )

  assert.deepEqual(
    diffTrustedPublisher({
      current: makeCurrent({
        allowedActions: ['npm publish', 'npm stage publish', 'npm dist-tag'],
      }),
      desired: makeDesired({
        allowManageDistTags: false,
        allowNpmPublish: false,
      }),
    }),
    [
      {
        field: 'oidc-allow-publish',
        from: 'checked',
        to: 'unchecked',
      },
      {
        field: 'oidc-allow-manage-dist-tags',
        from: 'checked',
        to: 'unchecked',
      },
    ],
  )

  assert.deepEqual(
    diffTrustedPublisher({
      current: makeCurrent({ allowedActions: ['npm stage publish'] }),
      desired: makeDesired({
        allowManageDistTags: false,
        allowNpmPublish: true,
      }),
    }),
    [
      {
        field: 'oidc-allow-publish',
        from: 'unchecked',
        to: 'checked',
      },
    ],
  )
})

test('verifySavedState reports unreadable, conforming, and mismatched rereads', () => {
  const desired = makeDesired()
  assert.deepEqual(verifySavedState({ desired, reread: undefined }), {
    mismatches: ['form not readable after save — saved state unproven'],
    ok: false,
  })
  assert.deepEqual(verifySavedState({ desired, reread: makeCurrent() }), {
    mismatches: [],
    ok: true,
  })
  assert.deepEqual(
    verifySavedState({
      desired,
      reread: makeCurrent({
        allowedActions: ['npm publish'],
        environmentName: undefined,
      }),
    }),
    {
      mismatches: [
        `githubEnvironmentName: saved (empty), wanted ${CANONICAL_ENVIRONMENT_NAME}`,
        'oidc-allow-publish: saved checked, wanted unchecked',
        'oidc-allow-manage-dist-tags: saved unchecked, wanted checked',
      ],
      ok: false,
    },
  )
})

test('legacyPublisherPermissionMismatch detects same-identity non-github or permission mismatches', () => {
  const desired = makeDesired()
  assert.equal(
    legacyPublisherPermissionMismatch({
      binding: makeCurrent(),
      desired,
    }),
    false,
  )
  assert.equal(
    legacyPublisherPermissionMismatch({
      binding: makeCurrent({ repositoryName: 'other-repo' }),
      desired,
    }),
    false,
  )
  assert.equal(
    legacyPublisherPermissionMismatch({
      binding: makeCurrent({ provider: 'gitlab' }),
      desired,
    }),
    true,
  )
  assert.equal(
    legacyPublisherPermissionMismatch({
      binding: makeCurrent({ allowedActions: ['npm publish'] }),
      desired,
    }),
    true,
  )
})

test('formatPartialSaveFailure includes mismatches and remediation url', () => {
  const msg = formatPartialSaveFailure({
    mismatches: [
      'workflowName: saved a.yml, wanted b.yml',
      'oidc-allow-publish: saved checked, wanted unchecked',
    ],
    url: 'https://www.npmjs.com/package/demo/access',
  })
  assert.equal(
    msg,
    'saved state did not verify after a fresh read - the live row may be PARTIALLY saved. Fields off desired: workflowName: saved a.yml, wanted b.yml; oidc-allow-publish: saved checked, wanted unchecked. Fix: open https://www.npmjs.com/package/demo/access and correct those fields by hand.',
  )
})

test('describeReadActions formats empty, mapped, unmapped, and combined action tokens', () => {
  assert.equal(describeReadActions(undefined), '-')
  assert.equal(
    describeReadActions(
      makeCurrent({ allowedActions: [], unmappedPermissions: [] }),
    ),
    '-',
  )
  assert.equal(
    describeReadActions(
      makeCurrent({
        allowedActions: ['npm stage publish', 'npm dist-tag'],
        unmappedPermissions: [],
      }),
    ),
    'npm stage publish + npm dist-tag',
  )
  assert.equal(
    describeReadActions(
      makeCurrent({
        allowedActions: [],
        unmappedPermissions: ['mysteryGrant'],
      }),
    ),
    'unmapped: mysteryGrant',
  )
  assert.equal(
    describeReadActions(
      makeCurrent({
        allowedActions: ['npm stage publish'],
        unmappedPermissions: ['grantA', 'grantB'],
      }),
    ),
    'npm stage publish | unmapped: grantA, grantB',
  )
})

test('renderReadTable aligns rows and renders every verdict state', () => {
  assert.equal(
    renderReadTable([]),
    'package  repo  workflow  environment  allowed actions  verdict',
  )

  const rows: AccessReadRow[] = [
    {
      current: makeCurrent(),
      pkg: '@vowen/conforms',
      state: 'configured',
    },
    {
      current: makeCurrent({
        environmentName: undefined,
        unmappedPermissions: ['unknownToken'],
        workflowFilename: 'legacy.yml',
      }),
      desired: makeDesired(),
      pkg: '@vowen/stale',
      state: 'configured',
    },
    {
      current: makeCurrent({
        repositoryName: undefined,
        repositoryOwner: undefined,
        workflowFilename: undefined,
      }),
      pkg: '@vowen/no-repo',
      state: 'configured',
    },
    {
      detail: 'sign in needed',
      pkg: '@vowen/auth',
      state: 'auth',
    },
    {
      pkg: '@vowen/unconfigured',
      state: 'unconfigured',
    },
  ]

  const rendered = renderReadTable(rows)
  const lines = rendered.split('\n')
  assert.equal(lines.length, 6)
  assert.match(
    lines[0]!,
    /^package\s+repo\s+workflow\s+environment\s+allowed actions\s+verdict$/,
  )
  assert.match(
    lines[1]!,
    /@vowen\/conforms\s+example-org\/demo-repo\s+publish-npm\.yml\s+publish-npm\s+npm stage publish \+ npm dist-tag\s+conforms$/,
  )
  assert.match(
    lines[2]!,
    /@vowen\/stale\s+example-org\/demo-repo\s+legacy\.yml\s+\(empty\)\s+npm stage publish \+ npm dist-tag \| unmapped: unknownToken\s+stale: workflowName, githubEnvironmentName; unmapped grant: unknownToken$/,
  )
  assert.match(
    lines[3]!,
    /@vowen\/no-repo\s+-\s+-\s+publish-npm\s+npm stage publish \+ npm dist-tag\s+configured \(no repo readable\)$/,
  )
  assert.match(
    lines[4]!,
    /@vowen\/auth\s+-\s+-\s+\(empty\)\s+-\s+auth: sign in needed$/,
  )
  assert.match(
    lines[5]!,
    /@vowen\/unconfigured\s+-\s+-\s+\(empty\)\s+-\s+unconfigured$/,
  )
  for (const line of lines) {
    assert.equal(line, line.trimEnd())
  }
})

test('renderPlannedEdits formats conforming and non-empty edit lists', () => {
  assert.equal(
    renderPlannedEdits('demo-pkg', []),
    'demo-pkg: conforms — no edits',
  )
  assert.equal(
    renderPlannedEdits('demo-pkg', [
      { field: 'workflowName', from: 'old.yml', to: 'new.yml' },
      { field: 'githubEnvironmentName', from: '(empty)', to: 'publish-npm' },
    ]),
    [
      'demo-pkg:',
      '    workflowName: old.yml -> new.yml',
      '    githubEnvironmentName: (empty) -> publish-npm',
    ].join('\n'),
  )
})

test('formatApplySummary counts every status for dry-run and drive modes', () => {
  const results: ApplyResult[] = [
    { pkg: 'a', status: 'applied' },
    { pkg: 'b', status: 'planned' },
    { pkg: 'c', status: 'planned' },
    { pkg: 'd', status: 'conforms' },
    { pkg: 'e', status: 'skipped' },
    { detail: 'boom', pkg: 'f', status: 'failed' },
  ]
  assert.equal(
    formatApplySummary(results, { drive: false }),
    'Trusted-publisher dry-run summary: 1 applied, 2 planned, 1 conforming, 1 skipped, 1 failed.',
  )
  assert.equal(
    formatApplySummary(results, { drive: true }),
    'Trusted-publisher drive summary: 1 applied, 2 planned, 1 conforming, 1 skipped, 1 failed.',
  )
})
