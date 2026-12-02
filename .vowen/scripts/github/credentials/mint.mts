import { realpathSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { safeProcessEnv } from '../../process/safe-env.mts'
import { spawn } from '../../process/child-process.mts'
import { readFnoxCredential } from '../../auth/fnox-store.mts'
import { CI_CREDENTIAL_DEFINITIONS } from '../../auth/catalog.mts'
import { currentLocalPrincipal } from '../../auth/identity.mts'
import { readCredentialProfile } from '../../auth/profile.mts'
import { credentialRequests } from '../../auth/request.mts'
import type { CredentialRequest } from '../../auth/request.mts'
import type {
  CredentialLocalPrincipal,
  CredentialProfile,
} from '../../auth/types.mts'
import { REPO_ROOT } from '../../paths.mts'
import { githubAppCredentialNames } from './util.mts'
import type { GithubCredentialRole } from './util.mts'

export interface GithubAppMinterLaunch {
  readonly command: string
  readonly args: string[]
  readonly environment: NodeJS.ProcessEnv
  readonly attended: boolean
}

export interface GithubAppMinterDependencies {
  readonly root: string
  readonly node: string
  readonly environment: Readonly<Record<string, string | undefined>>
  readonly realpath: (file: string) => string
  readonly launch: (request: GithubAppMinterLaunch) => Promise<number>
  readonly credentialRequests?: readonly CredentialRequest[] | undefined
  readonly principal?: (() => CredentialLocalPrincipal) | undefined
  readonly profile?: (() => Promise<CredentialProfile | undefined>) | undefined
}

export function githubAppMinterLaunch(
  config: {
    role: GithubCredentialRole
    repo: string
    output: string
    inspectPermissions?: boolean
  },
  dependencies: Omit<GithubAppMinterDependencies, 'launch'>,
): GithubAppMinterLaunch {
  const names = githubAppCredentialNames(config.role)
  if (
    !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(
      config.repo,
    ) ||
    !path.isAbsolute(config.output)
  ) {
    throw new Error(
      'GitHub App token request is invalid. Where: local minter. Saw: invalid repository or output path. Fix: provide one repository and a private absolute output file.',
    )
  }
  const root = dependencies.realpath(dependencies.root)
  const node = dependencies.realpath(dependencies.node)
  const action =
    config.role === 'pr'
      ? 'github-pr-branch-app-token'
      : 'github-release-app-token'
  const minter = dependencies.realpath(
    path.join(
      root,
      '.github',
      'actions',
      'vowen',
      action,
      'mint-app-installation-token.mjs',
    ),
  )
  const { 0: owner, 1: repository } = config.repo.split('/')
  const environment: NodeJS.ProcessEnv = {
    CREDENTIAL_ROLE: config.role,
    GITHUB_OUTPUT: config.output,
    OWNER: owner,
    PERMISSIONS: '{"contents":"write"}',
    REPOSITORIES: repository,
  }
  if (config.inspectPermissions) {
    environment['INSPECT_PERMISSIONS'] = '1'
    environment['PERMISSIONS'] = '{}'
  }
  for (const name of [
    'HOME',
    'NODE_EXTRA_CA_CERTS',
    'VPG_CA_CERT_PATH',
    'SSL_CERT_FILE',
  ]) {
    const value = dependencies.environment[name]
    if (value !== undefined) {
      environment[name] = value
    }
  }
  const clientId = dependencies.environment[names.clientId]
  const privateKey = dependencies.environment[names.privateKey]
  if (clientId && privateKey) {
    environment[names.clientId] = clientId
    environment[names.privateKey] = privateKey
    const launch = {
      __proto__: null,
      command: node,
      args: [minter],
      environment,
      attended: false,
    }
    return launch
  }
  for (const name of [names.privateKey, names.clientId]) {
    const value = dependencies.environment[name]
    if (value) {
      environment[name] = value
    } else {
      const request = dependencies.credentialRequests?.find(
        candidate => candidate.environment === name,
      )
      const stored = request
        ? readFnoxCredential(request.record.bindingId)
        : undefined
      if (stored) {
        environment[name] = stored
      } else {
        throw new Error(
          `Credential is unavailable. Where: ${name}. Saw no value in Fnox or the environment. Fix: run setup:credentials and store the selected value with Fnox.`,
        )
      }
    }
  }
  const launch = {
    __proto__: null,
    command: node,
    args: [minter],
    environment,
    attended: false,
  }
  return launch
}

export async function launchGithubAppMinter(
  request: GithubAppMinterLaunch,
): Promise<number> {
  const environment: NodeJS.ProcessEnv = Object.fromEntries(
    Object.keys(safeProcessEnv() ?? {}).map(name => [name, undefined]),
  )
  Object.assign(environment, request.environment)
  const result = await spawn(request.command, request.args, {
    cwd: REPO_ROOT,
    env: environment,
    stdio: request.attended
      ? ['inherit', 'pipe', 'inherit']
      : ['ignore', 'pipe', 'pipe'],
    stdioString: true,
    throws: false,
    timeout: request.attended ? 180_000 : 60_000,
  })
  return result.code
}

export async function mintLocalGithubAppToken(
  config: {
    role: GithubCredentialRole
    repo: string
    output: string
    inspectPermissions?: boolean
  },
  options: { dependencies?: GithubAppMinterDependencies | undefined } = {},
): Promise<number> {
  const dependencies: GithubAppMinterDependencies = options.dependencies ?? {
    root: REPO_ROOT,
    node: process.execPath,
    environment: safeProcessEnv() ?? {},
    realpath: realpathSync,
    launch: launchGithubAppMinter,
  }
  const names = githubAppCredentialNames(config.role)
  const profile = await (dependencies.profile ?? readCredentialProfile)()
  if (!profile) {
    throw new Error(
      'Credential profile is missing. Where: GitHub App mint. Saw no local setup. Fix: run setup:credentials before minting an App token.',
    )
  }
  const definitionIds = [names.privateKey, names.clientId].map(
    name =>
      CI_CREDENTIAL_DEFINITIONS.find(
        definition => definition.environment?.name === name,
      )!.definitionId,
  )
  const request = githubAppMinterLaunch(config, {
    ...dependencies,
    credentialRequests: credentialRequests(
      definitionIds,
      profile,
      (dependencies.principal ?? currentLocalPrincipal)(),
    ),
  })
  return await dependencies.launch(request)
}
