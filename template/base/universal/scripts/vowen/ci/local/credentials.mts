import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import {
  LOCAL_CI_WORKFLOW_ADAPTER_FILES,
  LOCAL_CI_WORKFLOW_PRELOAD,
} from './workflow-adapter.mts'
import { getKeelHomePath } from '../../paths.mts'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { CI_VARIABLE_FALLBACK_NAMES } from '../../github/ci/catalog.mts'
import { CI_CREDENTIAL_DEFINITIONS } from '../../auth/catalog.mts'
import { currentLocalPrincipal } from '../../auth/identity.mts'
import { readCredentialProfile } from '../../auth/profile.mts'
import { credentialRequests } from '../../auth/request.mts'
import type { CredentialRequest } from '../../auth/request.mts'
import type {
  CredentialLocalPrincipal,
  CredentialProfile,
} from '../../auth/types.mts'

import {
  buildSockeyeAgentCiArguments,
  LOCAL_CI_PASSTHROUGH_ENV,
  parseAgentCiRequest,
  requestedWorkflowCredentials,
} from './credential-contract.mts'

export interface SockeyeLaunchDependencies {
  exists(file: string): boolean
  realpath(file: string): string
  inspect(file: string): { file: boolean; symlink: boolean }
  readText(file: string): string
  executable(file: string): boolean
  managedExecutable(): string
  runnerFiles(root: string): {
    entry: string
    files: string[]
    preload?: string | undefined
  }
}

function installedRunnerFiles(root: string): {
  entry: string
  files: string[]
  preload: string
} {
  const require = createRequire(path.join(root, 'package.json'))
  const dist = path.dirname(
    realpathSync(require.resolve('run-local-ci/native-launcher')),
  )
  const entry = path.join(dist, 'cli.js')
  const files = readdirSync(dist, { recursive: true, encoding: 'utf8' })
    .filter(file => file.endsWith('.js'))
    .map(file => path.join(dist, file))
  return {
    entry,
    files: [
      path.join(path.dirname(dist), 'package.json'),
      ...files,
      ...LOCAL_CI_WORKFLOW_ADAPTER_FILES,
    ],
    preload: LOCAL_CI_WORKFLOW_PRELOAD,
  }
}

const DEFAULT_DEPENDENCIES: SockeyeLaunchDependencies = {
  executable(file) {
    try {
      accessSync(file, constants.X_OK)
      return true
    } catch {
      return false
    }
  },
  exists: existsSync,
  managedExecutable() {
    return path.join(getKeelHomePath(), 'bin', 'sockeye')
  },
  inspect(file) {
    const stat = lstatSync(file)
    return {
      __proto__: null,
      file: stat.isFile(),
      symlink: stat.isSymbolicLink(),
    }
  },
  readText(file) {
    return readFileSync(file, 'utf8')
  },
  realpath: realpathSync,
  runnerFiles: installedRunnerFiles,
}

function regularBoundFile(
  file: string,
  dependencies: SockeyeLaunchDependencies,
): string {
  const state = dependencies.inspect(file)
  if (!state.file || state.symlink || dependencies.realpath(file) !== file) {
    throw new Error('Sockeye requires regular bound files without symlinks')
  }
  return file
}

function selectedWorkflow(
  root: string,
  request: string,
  dependencies: SockeyeLaunchDependencies,
): string {
  const file = path.resolve(root, request)
  const relative = normalizePath(path.relative(root, file))
  if (
    !relative.startsWith('.github/workflows/') ||
    !/\.ya?ml$/u.test(relative) ||
    relative.endsWith('.lock.yml')
  ) {
    throw new Error(
      'Sockeye requires one YAML workflow under .github/workflows',
    )
  }
  let current = root
  const segments = relative.split('/')
  for (let i = 0, { length } = segments; i < length; i += 1) {
    const segment = segments[i]!
    current = path.join(current, segment)
    if (dependencies.inspect(current).symlink) {
      throw new Error('Sockeye workflow paths must not contain symlinks')
    }
  }
  return regularBoundFile(file, dependencies)
}

export function resolveSockeyeExecutable(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
  options: { dependencies?: SockeyeLaunchDependencies | undefined } = {},
): string {
  const dependencies = options.dependencies ?? DEFAULT_DEPENDENCIES
  const configured = env['KEEL_SOCKEYE_BIN']
  if (configured !== undefined && !path.isAbsolute(configured)) {
    throw new Error(
      'KEEL_SOCKEYE_BIN must name an absolute installed executable',
    )
  }
  const candidates = configured
    ? [configured]
    : [
        dependencies.managedExecutable(),
        ...(env['PATH'] ?? '')
          .split(path.delimiter)
          .filter(directory => path.isAbsolute(directory))
          .map(directory => path.join(directory, 'sockeye')),
      ]
  for (const candidate of candidates) {
    if (
      !dependencies.exists(candidate) ||
      !dependencies.executable(candidate)
    ) {
      continue
    }
    const resolved = dependencies.realpath(candidate)
    const relative = normalizePath(path.relative(root, resolved))
    if (
      relative === '' ||
      (!relative.startsWith('../') && !path.isAbsolute(relative))
    ) {
      throw new Error(
        'Sockeye must be installed outside the repository being authorized',
      )
    }
    return regularBoundFile(resolved, dependencies)
  }
  throw new Error(
    'Sockeye is unavailable. Install Sockeye or set KEEL_SOCKEYE_BIN to a reviewed native build before using --sockeye',
  )
}

function bindDockerConfig(
  env: Record<string, string>,
  boundFiles: string[],
  dependencies: SockeyeLaunchDependencies,
): void {
  const dockerConfig = env['DOCKER_CONFIG']
  if (dockerConfig) {
    const configFile = path.join(dockerConfig, 'config.json')
    if (dependencies.exists(configFile)) {
      if (dependencies.inspect(configFile).symlink) {
        throw new Error('Sockeye Docker config must not be a symlink')
      }
      boundFiles.push(
        regularBoundFile(dependencies.realpath(configFile), dependencies),
      )
    }
  }
}

function fallbackIdentifierEnvironment(
  secrets: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const values: Record<string, string> = Object.create(null)
  for (const name of secrets) {
    const value = environment[name]
    if (CI_VARIABLE_FALLBACK_NAMES.includes(name) && value?.trim()) {
      values[name] = value
    }
  }
  return values
}

async function workflowCredentialRequests(
  secrets: readonly string[],
  dependencies: {
    readonly credentialPrincipal?: (() => CredentialLocalPrincipal) | undefined
    readonly credentialProfile?:
      | (() => Promise<CredentialProfile | undefined>)
      | undefined
  },
): Promise<readonly CredentialRequest[]> {
  const definitions = secrets
    .filter(name => name !== 'GITHUB_TOKEN')
    .flatMap(name => {
      const definition = CI_CREDENTIAL_DEFINITIONS.find(
        candidate => candidate.environment?.name === name,
      )
      if (!definition) {
        if (CI_VARIABLE_FALLBACK_NAMES.includes(name)) {
          return []
        }
        throw new Error(
          `Credential definition is unavailable. Where: ${name}. Saw an undeclared workflow secret. Fix: declare its credential in the CI catalog before Local CI use.`,
        )
      }
      return [definition.definitionId]
    })
  if (definitions.length === 0) {
    return []
  }
  const profile = await (
    dependencies.credentialProfile ?? readCredentialProfile
  )()
  if (!profile) {
    throw new Error(
      'Credential profile is missing. Where: Local CI. Saw no local setup. Fix: run setup:credentials before --sockeye.',
    )
  }
  return credentialRequests(
    definitions,
    profile,
    (dependencies.credentialPrincipal ?? currentLocalPrincipal)(),
  )
}

export async function prepareSockeyeLaunch(config: {
  root: string
  args: readonly string[]
  env?: Readonly<Record<string, string | undefined>> | undefined
  nodeExecutable?: string | undefined
  dependencies?: SockeyeLaunchDependencies | undefined
  credentialPrincipal?: (() => CredentialLocalPrincipal) | undefined
  credentialProfile?: (() => Promise<CredentialProfile | undefined>) | undefined
}): Promise<{ command: string; args: string[]; env: Record<string, string> }> {
  const opts = { __proto__: null, ...config } as typeof config
  const dependencies = opts.dependencies ?? DEFAULT_DEPENDENCIES
  const environment = opts.env ?? process.env
  if (opts.args.includes('--all')) {
    throw new Error(
      'Sockeye requires one explicit --workflow; --all cannot request credentials',
    )
  }
  const request = parseAgentCiRequest(opts.args)
  const root = dependencies.realpath(opts.root)
  if (
    request.repository !== undefined &&
    !path.isAbsolute(request.repository)
  ) {
    throw new Error('Sockeye repository selection must be an absolute path')
  }
  if (
    request.repository !== undefined &&
    dependencies.realpath(request.repository) !== root
  ) {
    throw new Error(
      'Sockeye repository selection must match the Local CI working directory',
    )
  }
  for (const filename of ['.env.local-ci', '.env.agent-ci']) {
    if (dependencies.exists(path.join(root, filename))) {
      throw new Error('Remove Local CI environment files before using Sockeye')
    }
  }
  const workflow = selectedWorkflow(root, request.workflow, dependencies)
  const contract = requestedWorkflowCredentials(dependencies.readText(workflow))
  const credentialRequestsForWorkflow = await workflowCredentialRequests(
    contract.secrets,
    config,
  )
  const runner = dependencies.runnerFiles(root)
  const boundFiles = [
    ...new Set([workflow, runner.entry, ...runner.files]),
  ].map(file => regularBoundFile(file, dependencies))
  const env: Record<string, string> = { AI_AGENT: '1' }
  for (const name of LOCAL_CI_PASSTHROUGH_ENV) {
    const value = environment[name]
    if (value !== undefined && name !== 'AI_AGENT') {
      env[name] = value
    }
  }
  Object.assign(
    env,
    fallbackIdentifierEnvironment(contract.secrets, environment),
  )
  bindDockerConfig(env, boundFiles, dependencies)
  return {
    command: resolveSockeyeExecutable(root, environment, { dependencies }),
    args: buildSockeyeAgentCiArguments({
      agentArguments: [
        'run',
        '--workflow',
        workflow,
        ...request.arguments.slice(3),
      ],
      agentCiEntry: runner.entry,
      agentCiPreload: runner.preload,
      boundFiles,
      credentialRequests: credentialRequestsForWorkflow,
      environment: env,
      nodeExecutable: dependencies.realpath(
        opts.nodeExecutable ?? process.execPath,
      ),
      repoRoot: root,
      secrets: contract.secrets,
      variables: contract.variables,
      variableValues: request.variableValues,
    }),
    env,
  }
}
