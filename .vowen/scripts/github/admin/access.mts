import crypto from 'node:crypto'
import { getEnvValue } from '../../paths/runtime.mts'
import { safeProcessEnv } from '../../process/safe-env.mts'
import { spawnSync } from '../../process/child-process.mts'
import { openVowenState, PUSH_PERMISSION_TTL_MS } from '../../state/db.mts'

export interface RepositoryAdminAccess {
  readonly admin: boolean
  readonly branch: string
  readonly checkedAt: number
  readonly host: string
  readonly login: string
  readonly organizationAdmin?: boolean | undefined
  readonly repository: string
  readonly repositoryAdmin: boolean
  readonly visibility: 'private' | 'public' | 'internal'
  readonly enterpriseAdmin?: boolean | undefined
}

export interface OrganizationAdminAccess {
  readonly admin: boolean
  readonly checkedAt: number
  readonly enterpriseAdmin?: boolean | undefined
  readonly host: string
  readonly login: string
  readonly organization: string
  readonly organizationAdmin?: boolean | undefined
}

interface OrganizationAdminGraphqlResponse {
  data?:
    | {
        organization?:
          | {
              enterprise?:
                | { viewerIsAdmin?: unknown | undefined }
                | null
                | undefined
              viewerCanAdminister?: unknown | undefined
            }
          | null
          | undefined
      }
    | undefined
}

export interface RepositoryAdminAccessConfig {
  readonly credential?: RepositoryAdminCredential | undefined
  readonly host: string
  readonly owner: string
  readonly repo: string
  readonly refresh?: boolean | undefined
  readonly now?: number | undefined
}

export function adminAccessIsFresh(checkedAt: number, now: number): boolean {
  return (
    Number.isFinite(checkedAt) &&
    checkedAt <= now &&
    now - checkedAt < PUSH_PERMISSION_TTL_MS
  )
}

export interface RepositoryAdminCredential {
  readonly identity: string
  readonly environment: NodeJS.ProcessEnv
}

function readAdminGh(
  args: readonly string[],
  credential?: RepositoryAdminCredential | undefined,
): string | undefined {
  const result = spawnSync('gh', [...args], {
    encoding: 'utf8',
    timeout: 5000,
    stdio: 'pipe',
    env: credential?.environment ?? safeProcessEnv(),
  })
  if (result.error || result.status !== 0) {
    return undefined
  }
  return String(result.stdout ?? '').trim()
}

export function captureRepositoryAdminCredential(
  host: string,
): RepositoryAdminCredential | undefined {
  const token =
    host === 'github.com'
      ? getEnvValue('GH_TOKEN') || getEnvValue('GITHUB_TOKEN')
      : getEnvValue('GH_ENTERPRISE_TOKEN') ||
        getEnvValue('GITHUB_ENTERPRISE_TOKEN')
  if (!token) {
    return undefined
  }
  const environment: NodeJS.ProcessEnv = { ...safeProcessEnv(), GH_HOST: host }
  if (host === 'github.com') {
    environment['GH_TOKEN'] = token
  } else {
    environment['GH_ENTERPRISE_TOKEN'] = token
  }
  return {
    identity: crypto
      .createHash('sha256')
      .update(host)
      .update('\0')
      .update(token)
      .digest('hex'),
    environment,
  }
}

function adminAccessDatabase() {
  const database = openVowenState()
  database.exec(
    'CREATE TABLE IF NOT EXISTS github_admin_access (identity TEXT NOT NULL, repository TEXT NOT NULL, value_json TEXT NOT NULL, PRIMARY KEY (identity, repository))',
  )
  return database
}

function readAdminCache(identity: string, repository: string): unknown {
  const row = adminAccessDatabase()
    .prepare(
      'SELECT value_json FROM github_admin_access WHERE identity = ? AND repository = ?',
    )
    .get(identity, repository) as { value_json: string } | undefined
  return row ? (JSON.parse(row.value_json) as unknown) : undefined
}

function writeAdminCache(
  identity: string,
  repository: string,
  value: unknown,
): void {
  adminAccessDatabase()
    .prepare(
      'INSERT INTO github_admin_access (identity, repository, value_json) VALUES (?, ?, ?) ON CONFLICT(identity, repository) DO UPDATE SET value_json = excluded.value_json',
    )
    .run(identity, repository, JSON.stringify(value))
}

function readAdminLogin(
  host: string,
  credential: RepositoryAdminCredential,
  now: number,
): string | undefined {
  const { identity } = credential
  const cached = readAdminCache(identity, '') as
    | { login?: unknown | undefined; checkedAt?: unknown | undefined }
    | undefined
  if (
    typeof cached?.login === 'string' &&
    typeof cached.checkedAt === 'number' &&
    adminAccessIsFresh(cached.checkedAt, now)
  ) {
    return cached.login
  }
  const login = readAdminGh(
    ['api', '--hostname', host, 'user', '--jq', '.login'],
    credential,
  )
  if (!login || login === 'null') {
    return undefined
  }
  writeAdminCache(identity, '', { login, checkedAt: now })
  return login
}

export function parseRepositoryAdminAccess(
  value: unknown,
  config: { host: string; repository: string; login: string; now: number },
): RepositoryAdminAccess | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const record = value as Record<string, unknown>
  const permissions = record['permissions'] as
    | Record<string, unknown>
    | undefined
  const visibility = record['visibility']
  const branch = record['default_branch']
  if (
    typeof record['full_name'] !== 'string' ||
    record['full_name'].toLowerCase() !== config.repository.toLowerCase() ||
    typeof permissions?.['admin'] !== 'boolean' ||
    typeof branch !== 'string' ||
    !branch ||
    (visibility !== 'internal' &&
      visibility !== 'private' &&
      visibility !== 'public')
  ) {
    return undefined
  }
  return {
    admin: permissions['admin'],
    branch,
    checkedAt: config.now,
    host: config.host,
    login: config.login,
    repositoryAdmin: permissions['admin'],
    repository: config.repository.toLowerCase(),
    visibility,
  }
}

function organizationAdminCacheMatches(
  cached: OrganizationAdminAccess | undefined,
  host: string,
  organization: string,
  now: number,
): cached is OrganizationAdminAccess {
  return (
    cached?.host === host &&
    cached.organization === organization &&
    typeof cached.admin === 'boolean' &&
    typeof cached.login === 'string' &&
    adminAccessIsFresh(cached.checkedAt, now)
  )
}

function parseOrganizationAdminAccess(
  value: unknown,
  config: {
    checkedAt: number
    host: string
    login: string
    organization: string
  },
): OrganizationAdminAccess | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const organizationRecord = (value as OrganizationAdminGraphqlResponse).data
    ?.organization
  if (!organizationRecord) {
    return undefined
  }
  const organizationAdmin =
    typeof organizationRecord.viewerCanAdminister === 'boolean'
      ? organizationRecord.viewerCanAdminister
      : undefined
  const enterpriseAdmin =
    typeof organizationRecord.enterprise?.viewerIsAdmin === 'boolean'
      ? organizationRecord.enterprise.viewerIsAdmin
      : undefined
  if (organizationAdmin === undefined && enterpriseAdmin === undefined) {
    return undefined
  }
  return {
    admin: organizationAdmin === true || enterpriseAdmin === true,
    checkedAt: config.checkedAt,
    ...(enterpriseAdmin === undefined ? {} : { enterpriseAdmin }),
    host: config.host,
    login: config.login,
    organization: config.organization,
    ...(organizationAdmin === undefined ? {} : { organizationAdmin }),
  }
}

export function readOrganizationAdminAccess(config: {
  credential?: RepositoryAdminCredential | undefined
  host: string
  organization: string
  refresh?: boolean | undefined
  now?: number | undefined
}): OrganizationAdminAccess | undefined {
  try {
    const now = config.now ?? Date.now()
    const host = config.host.toLowerCase()
    const organization = config.organization.toLowerCase()
    const credential =
      config.credential ?? captureRepositoryAdminCredential(host)
    if (
      !credential ||
      credential.environment['GH_HOST']?.toLowerCase() !== host
    ) {
      return undefined
    }
    const cacheKey = `organization:${organization}`
    const cached = readAdminCache(credential.identity, cacheKey) as
      | OrganizationAdminAccess
      | undefined
    if (
      !config.refresh &&
      organizationAdminCacheMatches(cached, host, organization, now)
    ) {
      return cached
    }
    const login = readAdminLogin(host, credential, now)
    if (!login) {
      return undefined
    }
    const query =
      'query($owner: String!) { organization(login: $owner) { viewerCanAdminister enterprise { viewerIsAdmin } } }'
    const raw = readAdminGh(
      [
        'api',
        'graphql',
        '--hostname',
        host,
        '-f',
        `query=${query}`,
        '-F',
        `owner=${config.organization}`,
      ],
      credential,
    )
    if (!raw) {
      return undefined
    }
    const access = parseOrganizationAdminAccess(JSON.parse(raw), {
      checkedAt: now,
      host,
      login,
      organization,
    })
    if (!access) {
      return undefined
    }
    writeAdminCache(credential.identity, cacheKey, access)
    return access
  } catch {
    return undefined
  }
}

function withOrganizationAdminAccess(
  access: RepositoryAdminAccess,
  config: RepositoryAdminAccessConfig,
  credential: RepositoryAdminCredential,
  now: number,
): RepositoryAdminAccess {
  const organizationAccess = access.admin
    ? undefined
    : readOrganizationAdminAccess({
        credential,
        host: config.host,
        organization: config.owner,
        now,
      })
  return {
    ...access,
    admin: access.admin || organizationAccess?.admin === true,
    ...(organizationAccess?.enterpriseAdmin === undefined
      ? {}
      : { enterpriseAdmin: organizationAccess.enterpriseAdmin }),
    ...(organizationAccess?.organizationAdmin === undefined
      ? {}
      : { organizationAdmin: organizationAccess.organizationAdmin }),
  }
}

export function readRepositoryAdminAccess(
  config: RepositoryAdminAccessConfig,
): RepositoryAdminAccess | undefined {
  try {
    const now = config.now ?? Date.now()
    const host = config.host.toLowerCase()
    const repository = `${config.owner}/${config.repo}`.toLowerCase()
    const credential =
      config.credential ?? captureRepositoryAdminCredential(host)
    if (
      !credential ||
      credential.environment['GH_HOST']?.toLowerCase() !== host
    ) {
      return undefined
    }
    const { identity } = credential
    const cached = readAdminCache(identity, repository) as
      | RepositoryAdminAccess
      | undefined
    if (
      !config.refresh &&
      repositoryAdminCacheMatches(cached, host, repository) &&
      adminAccessIsFresh(cached.checkedAt, now)
    ) {
      return cached
    }
    const login = readAdminLogin(host, credential, now)
    if (!login) {
      return undefined
    }
    const raw = readAdminGh(
      ['api', '--hostname', host, `repos/${repository}`],
      credential,
    )
    const access = raw
      ? parseRepositoryAdminAccess(JSON.parse(raw), {
          host,
          repository,
          login,
          now,
        })
      : undefined
    if (access) {
      const effectiveAccess = withOrganizationAdminAccess(
        access,
        config,
        credential,
        now,
      )
      writeAdminCache(identity, repository, effectiveAccess)
      return effectiveAccess
    }
    return access
  } catch {
    return undefined
  }
}

function repositoryAdminCacheMatches(
  cached: RepositoryAdminAccess | undefined,
  host: string,
  repository: string,
): cached is RepositoryAdminAccess {
  return (
    cached?.host === host &&
    cached.repository === repository &&
    typeof cached.admin === 'boolean' &&
    typeof cached.repositoryAdmin === 'boolean' &&
    typeof cached.login === 'string' &&
    cached.login.length > 0 &&
    typeof cached.branch === 'string' &&
    cached.branch.length > 0 &&
    (cached.visibility === 'internal' ||
      cached.visibility === 'private' ||
      cached.visibility === 'public')
  )
}

export function rememberRepositoryAdminAccess(
  config: RepositoryAdminAccessConfig,
  value: {
    admin: boolean
    branch: string
    enterpriseAdmin?: boolean | undefined
    organizationAdmin?: boolean | undefined
    repositoryAdmin?: boolean | undefined
    visibility: RepositoryAdminAccess['visibility']
  },
  credential: RepositoryAdminCredential,
): void {
  try {
    const host = config.host.toLowerCase()
    const { identity } = credential
    const now = config.now ?? Date.now()
    if (!identity) {
      return
    }
    const login = readAdminLogin(host, credential, now)
    if (!login) {
      return
    }
    const repository = `${config.owner}/${config.repo}`.toLowerCase()
    writeAdminCache(identity, repository, {
      ...value,
      checkedAt: now,
      host,
      login,
      repository,
      repositoryAdmin: value.repositoryAdmin ?? value.admin,
    })
  } catch {
    return
  }
}
