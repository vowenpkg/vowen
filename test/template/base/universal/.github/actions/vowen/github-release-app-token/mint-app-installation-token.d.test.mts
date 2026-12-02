import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  AppInstallationTokenRequest,
  AppInstallationTokenResponse,
  MissingAppPermission,
  appCredentialEnvironment as AppCredentialEnvironmentDecl,
  appInstallationIdentityOutputs as AppInstallationIdentityOutputsDecl,
  appInstallationPermissionMetadata as AppInstallationPermissionMetadataDecl,
  findMissingAppPermissions as FindMissingAppPermissionsDecl,
  formatAppPermissionLabel as FormatAppPermissionLabelDecl,
  formatAppPermissionShortfall as FormatAppPermissionShortfallDecl,
  formatAppTokenMintFailure as FormatAppTokenMintFailureDecl,
  parsePermissions as ParsePermissionsDecl,
  parseRepositories as ParseRepositoriesDecl,
  requestAppInstallationToken as RequestAppInstallationTokenDecl,
  runAppInstallationMinter as RunAppInstallationMinterDecl,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/github-release-app-token/mint-app-installation-token.d.mts'
import {
  appCredentialEnvironment,
  appInstallationIdentityOutputs,
  appInstallationPermissionMetadata,
  findMissingAppPermissions,
  formatAppPermissionLabel,
  formatAppPermissionShortfall,
  formatAppTokenMintFailure,
  parsePermissions,
  parseRepositories,
  requestAppInstallationToken,
  runAppInstallationMinter,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/github-release-app-token/mint-app-installation-token.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/github-release-app-token/mint-app-installation-token.d.mts',
    import.meta.url,
  ),
)

const { privateKey: TEST_PRIVATE_KEY } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
  publicKeyEncoding: { format: 'pem', type: 'spki' },
})

test('mint-app-installation-token.d.mts declares every exported type and function', () => {
  const content = readFileSync(declPath, 'utf8')
  const expectedDeclarations = [
    'export interface MissingAppPermission',
    'export interface AppInstallationTokenResponse',
    'export interface AppInstallationTokenRequest',
    'export declare function appInstallationIdentityOutputs(',
    'export declare function appInstallationPermissionMetadata(',
    'export declare function runAppInstallationMinter(',
    'export declare function appCredentialEnvironment(',
    'export declare function requestAppInstallationToken(',
    'export declare function findMissingAppPermissions(',
    'export declare function formatAppPermissionLabel(',
    'export declare function formatAppPermissionShortfall(',
    'export declare function formatAppTokenMintFailure(',
    'export declare function parsePermissions(',
    'export declare function parseRepositories(',
  ]
  for (const signature of expectedDeclarations) {
    assert.ok(content.includes(signature), `missing declaration: ${signature}`)
  }

  const typedAppCredentialEnvironment: typeof AppCredentialEnvironmentDecl =
    appCredentialEnvironment
  const typedIdentityOutputs: typeof AppInstallationIdentityOutputsDecl =
    appInstallationIdentityOutputs
  const typedPermissionMetadata: typeof AppInstallationPermissionMetadataDecl =
    appInstallationPermissionMetadata
  const typedFindMissing: typeof FindMissingAppPermissionsDecl =
    findMissingAppPermissions
  const typedFormatLabel: typeof FormatAppPermissionLabelDecl =
    formatAppPermissionLabel
  const typedFormatShortfall: typeof FormatAppPermissionShortfallDecl =
    formatAppPermissionShortfall
  const typedFormatMintFailure: typeof FormatAppTokenMintFailureDecl =
    formatAppTokenMintFailure
  const typedParsePermissions: typeof ParsePermissionsDecl = parsePermissions
  const typedParseRepositories: typeof ParseRepositoriesDecl = parseRepositories
  const typedRequestToken: typeof RequestAppInstallationTokenDecl =
    requestAppInstallationToken
  const typedRunMinter: typeof RunAppInstallationMinterDecl =
    runAppInstallationMinter

  assert.deepEqual(
    typedAppCredentialEnvironment('release'),
    Object.assign(Object.create(null), {
      clientId: 'VOWEN_RELEASE_CLIENT_ID',
      privateKey: 'VOWEN_RELEASE_APP_PRIVATE_KEY',
    }),
  )
  assert.equal(
    typedIdentityOutputs({ app_id: 10, id: 20 }),
    'app-id=10\ninstallation-id=20\n',
  )
  assert.deepEqual(
    typedPermissionMetadata({
      app_id: 10,
      app_slug: 'release-bot',
      id: 20,
      permissions: { contents: 'write' },
      repository_selection: 'selected',
    }),
    {
      appId: 10,
      installationId: 20,
      permissions: { contents: 'write' },
      repositoryAccessVerified: false,
      repositorySelection: 'selected',
      slug: 'release-bot',
    },
  )

  const missing: MissingAppPermission[] = typedFindMissing({
    granted: { contents: 'read' },
    requested: { contents: 'write' },
  })
  assert.deepEqual(missing, [
    { granted: 'read', scope: 'contents', wanted: 'write' },
  ])
  assert.equal(typedFormatLabel('pull_requests'), 'Pull requests')
  assert.match(
    typedFormatShortfall({ missing, owner: 'acme', slug: 'release-bot' }),
    /does not grant every requested permission/,
  )
  assert.match(
    typedFormatMintFailure({
      body: 'unprocessable',
      installationId: 20,
      owner: 'acme',
      slug: 'release-bot',
      status: 422,
    }),
    /HTTP 422/,
  )
  assert.deepEqual(typedParsePermissions('{"contents":"write"}'), {
    contents: 'write',
  })
  assert.deepEqual(typedParseRepositories('repo-a,repo-b'), [
    'repo-a',
    'repo-b',
  ])
  assert.equal(typeof typedRequestToken, 'function')
  assert.equal(typeof typedRunMinter, 'function')
})

test('typed requestAppInstallationToken and runAppInstallationMinter work with temp output', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-release-decl-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const reqConfig: AppInstallationTokenRequest = {
    body: '{}',
    jwt: 'jwt',
    method: 'POST',
    path: '/app/installations/1/access_tokens',
    requestImpl: async (): Promise<AppInstallationTokenResponse> => ({
      body: '{"token":"tok"}',
      status: 201,
    }),
    sleepImpl: async () => {},
  }
  const typedRequestToken: typeof RequestAppInstallationTokenDecl =
    requestAppInstallationToken
  const response = await typedRequestToken(reqConfig)
  assert.equal(response.status, 201)

  const outputPath = path.join(dir, 'github-output.txt')
  const keys = [
    'APP_PRIVATE_KEY',
    'CLIENT_ID',
    'CREDENTIAL_ROLE',
    'GITHUB_OUTPUT',
    'INSPECT_PERMISSIONS',
    'OWNER',
    'PERMISSIONS',
    'REPOSITORIES',
  ] as const
  const prev = new Map<string, string | undefined>()
  for (const key of keys) {
    prev.set(key, process.env[key])
    delete process.env[key]
  }
  process.env['APP_PRIVATE_KEY'] = TEST_PRIVATE_KEY
  process.env['CLIENT_ID'] = 'Iv1.release'
  process.env['GITHUB_OUTPUT'] = outputPath
  process.env['INSPECT_PERMISSIONS'] = '1'
  process.env['OWNER'] = 'acme'
  process.env['REPOSITORIES'] = 'repo-one'

  const typedRunMinter: typeof RunAppInstallationMinterDecl =
    runAppInstallationMinter
  try {
    await typedRunMinter(async () => ({
      body: JSON.stringify({
        app_id: 3,
        app_slug: 'release-bot',
        id: 4,
        permissions: { contents: 'write' },
        repository_selection: 'all',
      }),
      status: 200,
    }))
    assert.deepEqual(JSON.parse(readFileSync(outputPath, 'utf8')), {
      appId: 3,
      installationId: 4,
      permissions: { contents: 'write' },
      repositoryAccessVerified: false,
      repositorySelection: 'all',
      slug: 'release-bot',
    })
  } finally {
    for (const [key, value] of prev.entries()) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
})
