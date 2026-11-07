/**
 * @file Pluggable secret-manager resolvers (the envrypt pattern): ordered,
 *   opt-in, fail-closed lookups driven by the repo's keel settings.
 */

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { CredentialOperationError } from './operation-error.mts'
import { onePasswordAccountArgs } from './one-password/discover.mts'
import { withOnePasswordRead } from './one-password/request.mts'

export const DEFAULT_SECRET_RESOLVERS: readonly string[] = ['one-password']
export const SECRET_RESOLVER_NAMES = [
  'one-password',
  'bitwarden',
  'vault',
  'aws-secrets-manager',
] as const

export interface SecretResolverLookup {
  /**
   * Tag or path shape the manager needs.
   */
  readonly tags: readonly string[]
  readonly fieldLabels: readonly string[]
  readonly titlePatterns?: readonly string[] | undefined
  readonly vault?: string | undefined
}

export interface SecretResolver {
  readonly name: string
  /**
   * Human-readable setup state for doctor/diagnose surfaces.
   */
  diagnose(): Promise<string>
  discover(lookup: SecretResolverLookup): Promise<string | undefined>
}

function cliOut(cli: string, args: readonly string[]): string | undefined {
  const r = spawnSync(cli, [...args], { encoding: 'utf8', timeout: 60_000 })
  if (r.status !== 0 || typeof r.stdout !== 'string') {
    return undefined
  }
  const out = r.stdout.trim()
  return out || undefined
}

function onePasswordResolver(): SecretResolver {
  return {
    name: 'one-password',
    async diagnose() {
      const accountArgs = await onePasswordAccountArgs()
      const account = accountArgs[1] ?? ''
      const args = ['whoami', ...accountArgs]
      return await withOnePasswordRead(account, args, () => {
        const probe = spawnSync('op', args, {
          encoding: 'utf8',
          timeout: 30_000,
        })
        if (probe.error !== undefined && errorCode(probe.error) === 'ENOENT') {
          return '1Password CLI not on PATH'
        }
        if (
          (probe.error !== undefined &&
            errorCode(probe.error) === 'ETIMEDOUT') ||
          probe.status !== 0
        ) {
          throw new CredentialOperationError('one-password-auth-pending')
        }
        return `connected as ${String(probe.stdout).trim()}`
      })
    },
    async discover(lookup) {
      // Lazy import: the tag-convention discovery from the 1Password module.
      const module = await import('./one-password.mts')
      return module.readOnePasswordField({
        tags: lookup.tags,
        fieldLabels: lookup.fieldLabels,
        ...(lookup.titlePatterns === undefined
          ? {}
          : { titlePatterns: lookup.titlePatterns }),
        ...(lookup.vault === undefined ? {} : { vault: lookup.vault }),
      })
    },
  }
}

function errorCode(error: unknown): unknown {
  return error !== null && typeof error === 'object' && 'code' in error
    ? error.code
    : undefined
}

function bitwardenResolver(): SecretResolver {
  return {
    name: 'bitwarden',
    async diagnose() {
      const whoami = cliOut('bw', ['status'])
      return whoami
        ? `bw status: ${whoami.slice(0, 120)}`
        : 'bw CLI not on PATH'
    },
    async discover(lookup) {
      // bw resolves by item id; the tags array must carry the item id alone.
      if (lookup.tags.length !== 1) {
        return undefined
      }
      return cliOut('bw', ['get', 'password', lookup.tags[0]!])
    },
  }
}

function vaultResolver(): SecretResolver {
  return {
    name: 'vault',
    async diagnose() {
      const addr = cliOut('vault', ['status'])
      return addr ? addr.slice(0, 120) : 'vault CLI not on PATH'
    },
    async discover(lookup) {
      if (!lookup.tags[0] || !lookup.fieldLabels[0]) {
        return undefined
      }
      return cliOut('vault', [
        'kv',
        'get',
        `-field=${lookup.fieldLabels[0]}`,
        lookup.tags[0]!,
      ])
    },
  }
}

function awsResolver(): SecretResolver {
  return {
    name: 'aws-secrets-manager',
    async diagnose() {
      const who = cliOut('aws', [
        'sts',
        'get-caller-identity',
        '--query',
        'Account',
      ])
      return who ? `aws account ${who}` : 'aws CLI not authed'
    },
    async discover(lookup) {
      if (!lookup.tags[0] || !lookup.fieldLabels[0]) {
        return undefined
      }
      return cliOut('aws', [
        'secretsmanager',
        'get-secret-value',
        '--secret-id',
        lookup.tags[0]!,
        '--query',
        'SecretString',
        '--output',
        'text',
      ])
    },
  }
}

const RESOLVER_FACTORIES: Record<string, () => SecretResolver> = {
  'aws-secrets-manager': awsResolver,
  bitwarden: bitwardenResolver,
  'one-password': onePasswordResolver,
  vault: vaultResolver,
}

/**
 * The ACTIVE resolver set, from the repo's keel settings.
 */
export async function secretResolversFromSetting(
  repoRoot: string,
): Promise<readonly SecretResolver[]> {
  const { loadKeelConfig } = await import('../paths.mts')
  const loaded = loadKeelConfig(repoRoot)
  const credentials = loaded?.value['credentials']
  const setting =
    credentials !== null &&
    typeof credentials === 'object' &&
    !Array.isArray(credentials)
      ? (credentials as Record<string, unknown>)['secretResolvers']
      : undefined
  const names =
    Array.isArray(setting) && setting.every(v => typeof v === 'string')
      ? (setting as readonly string[])
      : DEFAULT_SECRET_RESOLVERS
  return names
    .map(name => RESOLVER_FACTORIES[name])
    .filter((factory): factory is () => SecretResolver => Boolean(factory))
    .map(factory => factory())
}
