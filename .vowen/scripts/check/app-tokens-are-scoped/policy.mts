import { normalizePath } from '../_shared/paths.mts'
import { isMap, isScalar, isSeq } from 'yaml'

import type { YAMLMap } from 'yaml'

function isObject(value: unknown): value is Record<PropertyKey, unknown> {
  return value !== null && typeof value === 'object'
}

export const CANONICAL_MINTER_COMMAND =
  'node "${GITHUB_ACTION_PATH}/mint-app-installation-token.mjs"'
export const MINTER_FILE_RE = /mint-app-installation-token\.m[jt]s/
export const PERMISSIONS_ENV_RE = /^\s*PERMISSIONS:\s*(?<scope>\S.*?)\s*$/
// Match any path segment with the canonical github-<role>-app-token name.
export const BOT_ACTION_NAME_RE = /(?:^|\/)github-[a-z-]+-app-token(?:\/|$)/u

function isBlankScope(value: string): boolean {
  const inner = value.replace(/^['"]/, '').replace(/['"]$/, '').trim()
  return inner === '' || inner === '{}'
}

type BotRole =
  | 'ci-fix-release'
  | 'issue'
  | 'maintenance-release'
  | 'payload'
  | 'pr'
  | 'pr-branch'
  | 'release-ledger'
  | 'release-ledger-read'
  | 'release'

interface BotActionSpec {
  readonly action: string
  readonly clientId: string
  readonly privateKey: string
  readonly role: BotRole
}

const BOT_ACTION_SPECS: readonly BotActionSpec[] = [
  {
    action: './.github/actions/vowen/github-ci-fix-app-token',
    clientId: 'VOWEN_RELEASE_CLIENT_ID',
    privateKey: 'VOWEN_RELEASE_APP_PRIVATE_KEY',
    role: 'ci-fix-release',
  },
  {
    action: './.github/actions/vowen/github-issue-app-token',
    clientId: 'VOWEN_PR_CLIENT_ID',
    privateKey: 'VOWEN_PR_APP_PRIVATE_KEY',
    role: 'issue',
  },
  {
    action: './.github/actions/vowen/github-maintenance-app-token',
    clientId: 'VOWEN_RELEASE_CLIENT_ID',
    privateKey: 'VOWEN_RELEASE_APP_PRIVATE_KEY',
    role: 'maintenance-release',
  },
  {
    action: './.github/actions/vowen/github-payload-app-token',
    clientId: 'VOWEN_RELEASE_CLIENT_ID',
    privateKey: 'VOWEN_RELEASE_APP_PRIVATE_KEY',
    role: 'payload',
  },
  {
    action: './.github/actions/vowen/github-pr-branch-app-token',
    clientId: 'VOWEN_PR_CLIENT_ID',
    privateKey: 'VOWEN_PR_APP_PRIVATE_KEY',
    role: 'pr-branch',
  },
  {
    action: './.github/actions/vowen/github-pr-app-token',
    clientId: 'VOWEN_PR_CLIENT_ID',
    privateKey: 'VOWEN_PR_APP_PRIVATE_KEY',
    role: 'pr',
  },
  {
    action: './.github/actions/vowen/github-release-ledger-app-token',
    clientId: 'VOWEN_RELEASE_CLIENT_ID',
    privateKey: 'VOWEN_RELEASE_APP_PRIVATE_KEY',
    role: 'release-ledger',
  },
  {
    action: './.github/actions/vowen/github-release-ledger-read-app-token',
    clientId: 'VOWEN_RELEASE_CLIENT_ID',
    privateKey: 'VOWEN_RELEASE_APP_PRIVATE_KEY',
    role: 'release-ledger-read',
  },
  {
    action: './.github/actions/vowen/github-release-app-token',
    clientId: 'VOWEN_RELEASE_CLIENT_ID',
    privateKey: 'VOWEN_RELEASE_APP_PRIVATE_KEY',
    role: 'release',
  },
]

export function actionSpec(value: string): BotActionSpec | undefined {
  const action = value.startsWith('$/') ? `./${value.slice(2)}` : value
  return BOT_ACTION_SPECS.find(spec => spec.action === action)
}

export function fileActionSpec(
  relativePath: string,
): BotActionSpec | undefined {
  const normalized = normalizePath(relativePath)
  return BOT_ACTION_SPECS.find(spec => {
    const actionPath = `${spec.action.slice(2)}/action.yml`
    return normalized === actionPath || normalized.endsWith(`/${actionPath}`)
  })
}

function isPayloadForwarder(
  relativePath: string,
  clientId: unknown,
  privateKey: unknown,
): boolean {
  const normalized = normalizePath(relativePath)
  return (
    /\/\.github\/actions\/vowen\/(?:checkout|setup-and-install)\/action\.yml$/u.test(
      `/${normalized}`,
    ) &&
    clientId === '${{ inputs.payload-token-client-id }}' &&
    privateKey === '${{ inputs.payload-token-private-key }}'
  )
}

function secretExpression(name: string): string {
  return `\${{ secrets.${name} }}`
}

function clientIdExpression(name: string): string {
  return `\${{ secrets.${name} || vars.${name} }}`
}

function defaultBranchClientIdExpression(name: string): string {
  return `\${{ inputs.checkout-ref == '' && github.ref == format('refs/heads/{0}', github.event.repository.default_branch) && (secrets.${name} || vars.${name}) || '' }}`
}

function defaultBranchPrivateKeyExpression(name: string): string {
  return `\${{ inputs.checkout-ref == '' && github.ref == format('refs/heads/{0}', github.event.repository.default_branch) && secrets.${name} || '' }}`
}

function isApprovedClientId(value: unknown, expected: string): boolean {
  return (
    value === secretExpression(expected) ||
    value === clientIdExpression(expected) ||
    value === defaultBranchClientIdExpression(expected)
  )
}

function isApprovedPrivateKey(value: unknown, expected: string): boolean {
  return (
    value === secretExpression(expected) ||
    value === defaultBranchPrivateKeyExpression(expected)
  )
}

export function hasPermissionOverride(inputs: YAMLMap): boolean {
  return inputs.items.some(
    pair =>
      isScalar(pair.key) &&
      typeof pair.key.value === 'string' &&
      isPermissionInput(pair.key.value),
  )
}

export function repositoryScopeError(
  repositories: unknown,
): string | undefined {
  if (typeof repositories !== 'string' || repositories.trim() === '') {
    return 'Bot token callers must pass a non-blank repository scope.'
  }
  return undefined
}

export function callerCredentialsMatch(
  spec: BotActionSpec,
  relativePath: string,
  clientId: unknown,
  privateKey: unknown,
): boolean {
  return (
    (isApprovedClientId(clientId, spec.clientId) &&
      isApprovedPrivateKey(privateKey, spec.privateKey)) ||
    (spec.role === 'payload' &&
      isPayloadForwarder(relativePath, clientId, privateKey))
  )
}

function hasExactPermissions(
  permissions: Record<PropertyKey, unknown>,
  expected: ReadonlyArray<readonly [string, string]>,
): boolean {
  const entries = Object.entries(permissions)
  return (
    entries.length === expected.length &&
    expected.every(([scope, level]) => permissions[scope] === level)
  )
}

export function hasExcessiveTokenScope(
  value: unknown,
  role: BotRole | undefined,
): boolean {
  if (typeof value !== 'string') {
    return true
  }
  let permissions: unknown
  try {
    permissions = JSON.parse(value)
  } catch {
    return true
  }
  if (!isObject(permissions) || Array.isArray(permissions)) {
    return true
  }
  if (role === undefined) {
    return true
  }
  if (role === 'ci-fix-release' || role === 'maintenance-release') {
    return !hasExactPermissions(permissions, [['contents', 'write']])
  }
  if (role === 'pr-branch') {
    return !hasExactPermissions(permissions, [
      ['contents', 'write'],
      ['issues', 'write'],
      ['pull_requests', 'write'],
    ])
  }
  if (role === 'release') {
    return !hasExactPermissions(permissions, [['contents', 'write']])
  }
  if (role === 'release-ledger') {
    return !hasExactPermissions(permissions, [
      ['administration', 'read'],
      ['contents', 'write'],
    ])
  }
  if (role === 'release-ledger-read') {
    return !hasExactPermissions(permissions, [
      ['administration', 'read'],
      ['contents', 'read'],
    ])
  }
  if (role === 'issue') {
    return !hasExactPermissions(permissions, [['issues', 'write']])
  }
  if (role === 'pr') {
    return !hasExactPermissions(permissions, [
      ['contents', 'read'],
      ['issues', 'write'],
      ['pull_requests', 'write'],
    ])
  }
  return !hasExactPermissions(permissions, [['contents', 'read']])
}

function isPermissionInput(value: string): boolean {
  return (
    value === 'permission' ||
    value === 'permissions' ||
    value.startsWith('permission-') ||
    value.startsWith('permission_')
  )
}

export function hasCanonicalMinterDefinition(contents: YAMLMap): boolean {
  const runs = contents.get('runs', true)
  const steps = isMap(runs) ? runs.get('steps', true) : undefined
  if (!isSeq(steps) || steps.items.length !== 1) {
    return false
  }
  const step = steps.items[0]
  if (!isMap(step) || step.has('uses')) {
    return false
  }
  const run = step.get('run', true)
  const env = step.get('env', true)
  return (
    isScalar(run) &&
    run.value === CANONICAL_MINTER_COMMAND &&
    step.get('id') === 'app-token' &&
    step.get('shell') === 'bash' &&
    isMap(env)
  )
}

export function hasExactMinterEnvironment(env: unknown): boolean {
  if (!isMap(env)) {
    return false
  }
  const names = env.items.map(pair =>
    isScalar(pair.key) ? pair.key.value : undefined,
  )
  return (
    names.length === 6 &&
    [
      'APP_PRIVATE_KEY',
      'CLIENT_ID',
      'GITHUB_ACTION_PATH',
      'OWNER',
      'PERMISSIONS',
      'REPOSITORIES',
    ].every(name => names.includes(name)) &&
    env.get('GITHUB_ACTION_PATH') === '${{ github.action_path }}' &&
    env.get('OWNER') === '${{ inputs.owner || github.repository_owner }}'
  )
}

export function isBlankPermissionScope(value: string): boolean {
  return isBlankScope(value)
}
