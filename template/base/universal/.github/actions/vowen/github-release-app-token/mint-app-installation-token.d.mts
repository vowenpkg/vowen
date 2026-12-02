/*
 * @file Hand-authored declarations for mint-app-installation-token.mjs — the
 *   action entry stays plain .mjs (it runs under the GitHub Actions node with
 *   no build step), so the pure, unit-tested surface is declared here.
 */

export interface MissingAppPermission {
  granted: string | undefined
  scope: string
  wanted: string
}

export interface AppInstallationTokenResponse {
  body: string
  status: number
}

export interface AppInstallationTokenRequest {
  body: string
  jwt: string
  method: string
  path: string
  requestImpl?: (
    method: string,
    path: string,
    jwt: string,
    body: string,
  ) => Promise<AppInstallationTokenResponse>
  sleepImpl?: (milliseconds: number) => Promise<void> | void
}

export declare function appInstallationIdentityOutputs(
  installation: unknown,
): string

export declare function appInstallationPermissionMetadata(
  installation: unknown,
): {
  appId?: number
  installationId?: number
  slug: string | undefined
  repositorySelection: string | undefined
  permissions: Record<string, string>
  repositoryAccessVerified: false
}

export declare function runAppInstallationMinter(
  api?: (
    method: string,
    path: string,
    jwt: string,
    body?: string,
  ) => Promise<AppInstallationTokenResponse>,
): Promise<void>

export declare function appCredentialEnvironment(role: string | undefined): {
  clientId: string
  privateKey: string
}

export declare function requestAppInstallationToken(
  config: AppInstallationTokenRequest,
): Promise<AppInstallationTokenResponse>

export declare function findMissingAppPermissions(config: {
  granted?: Record<string, string> | undefined
  requested?: Record<string, string> | undefined
}): MissingAppPermission[]

export declare function formatAppPermissionLabel(scope: string): string

export declare function formatAppPermissionShortfall(config: {
  missing?: readonly MissingAppPermission[] | undefined
  owner?: string | undefined
  slug?: string | undefined
}): string

export declare function formatAppTokenMintFailure(config: {
  body: string
  installationId: number
  owner: string
  slug: string
  status: number
}): string

export declare function parsePermissions(
  rawInput: string | undefined,
): Record<string, string> | undefined

export declare function parseRepositories(
  rawInput: string | undefined,
): string[] | undefined
