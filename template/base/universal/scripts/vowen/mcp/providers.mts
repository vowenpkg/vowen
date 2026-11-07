/**
 * @file Hosted MCP provider identities and native client authentication
 *   support.
 */

import { LINEAR_MCP_PROVIDER } from './auth/linear.mts'
import { NOTION_MCP_PROVIDER } from './auth/notion.mts'
import { README_MCP_PROVIDER } from './auth/readme.mts'
import { REFERO_MCP_PROVIDER } from './auth/refero.mts'
import { SANITY_MCP_PROVIDER } from './auth/sanity.mts'
import { SLACK_MCP_PROVIDER } from './auth/slack.mts'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

export const MCP_CLIENTS = ['claude', 'codex', 'opencode'] as const

export type McpClient = (typeof MCP_CLIENTS)[number]

export type McpProviderClient =
  | {
      readonly kind: 'oauth'
      readonly clientId?: string | undefined
      readonly callbackPort?: number | undefined
      readonly callbackUrl?: string | undefined
    }
  | { readonly kind: 'api-key-env' }
  | { readonly kind: 'registration-unavailable'; readonly reason: string }

export interface McpProvider {
  readonly connectOrder: number
  readonly serverName: string
  readonly url: string
  readonly auth: 'oauth' | 'api-key'
  readonly apiKeyEnv?: string | undefined
  readonly localServerName?: string | undefined
  readonly setupUrl: string
  readonly allowedAuthorizationHosts: readonly string[]
  readonly clients: Readonly<Record<McpClient, McpProviderClient>>
}

export const MCP_PROVIDERS = {
  linear: LINEAR_MCP_PROVIDER,
  notion: NOTION_MCP_PROVIDER,
  readme: README_MCP_PROVIDER,
  refero: REFERO_MCP_PROVIDER,
  sanity: SANITY_MCP_PROVIDER,
  slack: SLACK_MCP_PROVIDER,
} as const

export type McpProviderName = keyof typeof MCP_PROVIDERS

export const MCP_PROVIDER_NAMES = Object.entries(MCP_PROVIDERS)
  .toSorted(([, left], [, right]) => left.connectOrder - right.connectOrder)
  .map(([name]) => name as McpProviderName)

export function getMcpProvider(name: McpProviderName): McpProvider {
  return MCP_PROVIDERS[name]
}

export function findMcpProviderForServer(
  name: string,
): McpProvider | undefined {
  const providerName = findMcpProviderNameForServer(name)
  return providerName === undefined ? undefined : MCP_PROVIDERS[providerName]
}

export function findMcpProviderNameForServer(
  name: string,
): McpProviderName | undefined {
  return (
    MCP_PROVIDER_NAMES.find(
      provider => MCP_PROVIDERS[provider].serverName === name,
    ) ?? MCP_PROVIDER_NAMES.find(provider => provider === name)
  )
}

export interface McpPublicOAuth {
  readonly clientId?: string | undefined
  readonly callbackPort?: number | undefined
  readonly callbackUrl?: string | undefined
}

export interface McpHttpAuthentication {
  readonly bearerTokenEnv?: string | undefined
  readonly oauth?: McpPublicOAuth | undefined
}

export interface McpHttpRegistration extends McpHttpAuthentication {
  readonly kind: 'http'
  readonly url: string
}

// Match secret field names at word boundaries after camelCase normalization.
const CREDENTIAL_KEY_PATTERN =
  /(?:^|[-_])(?:api[-_]?key|auth(?:orization)?|bearer|credential|password|secret|token)(?:$|[-_])/i
const CREDENTIAL_VALUE_PATTERN = /\bbearer\s+[a-z\d._~+/=-]+/i

export interface McpCredentialCheckOptions {
  readonly location?: string | undefined
}

export function assertMcpConfigHasNoCredentials(
  value: unknown,
  options: McpCredentialCheckOptions = {},
): void {
  const { location = '.mcp.json' } = options
  if (typeof value === 'string') {
    if (CREDENTIAL_VALUE_PATTERN.test(value)) {
      throw new Error(
        `Committed MCP config contains a credential at ${location}`,
      )
    }
    return
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      assertMcpConfigHasNoCredentials(value[index], {
        location: `${location}[${index}]`,
      })
    }
    return
  }
  if (!isPlainObject(value)) {
    return
  }
  for (const [key, child] of Object.entries(value)) {
    // Separate a lowercase-to-uppercase transition into a hyphenated word boundary.
    const normalized = key.replace(/([a-z])([A-Z])/g, '$1-$2')
    if (CREDENTIAL_KEY_PATTERN.test(normalized)) {
      throw new Error(
        `Committed MCP config contains a credential field at ${location}.${key}`,
      )
    }
    assertMcpConfigHasNoCredentials(child, { location: `${location}.${key}` })
  }
}

function parseMcpPublicOAuth(value: unknown): McpPublicOAuth | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!isPlainObject(value)) {
    throw new TypeError('MCP OAuth metadata must be an object')
  }
  const { clientId, callbackPort, callbackUrl } = value
  assertPublicClientId(clientId)
  assertCallbackPort(callbackPort)
  assertCallbackUrl(callbackUrl, callbackPort)
  assertPublicOAuthKeys(value)
  return {
    ...(clientId === undefined ? {} : { clientId }),
    ...(callbackPort === undefined ? {} : { callbackPort }),
    ...(callbackUrl === undefined ? {} : { callbackUrl }),
  }
}

function assertPublicClientId(
  clientId: unknown,
): asserts clientId is string | undefined {
  if (clientId !== undefined && (typeof clientId !== 'string' || !clientId)) {
    throw new TypeError(
      'MCP OAuth clientId must be a nonempty public identifier',
    )
  }
}

function assertCallbackPort(
  callbackPort: unknown,
): asserts callbackPort is number | undefined {
  if (
    callbackPort !== undefined &&
    (typeof callbackPort !== 'number' ||
      !Number.isInteger(callbackPort) ||
      callbackPort < 1 ||
      callbackPort > 65_535)
  ) {
    throw new TypeError(
      'MCP OAuth callbackPort must be an integer from 1 to 65535',
    )
  }
}

function assertCallbackUrl(
  callbackUrl: unknown,
  callbackPort: unknown,
): asserts callbackUrl is string | undefined {
  if (callbackUrl !== undefined && typeof callbackUrl !== 'string') {
    throw new TypeError('MCP OAuth callbackUrl must be a loopback URL')
  }
  if (callbackUrl !== undefined) {
    const url = new URL(callbackUrl)
    const loopbackHosts = new Set(['[::1]', '127.0.0.1', 'localhost'])
    if (
      url.protocol !== 'http:' ||
      !loopbackHosts.has(url.hostname) ||
      !url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (callbackPort !== undefined && Number(url.port) !== callbackPort)
    ) {
      throw new TypeError('MCP OAuth callbackUrl must be a loopback URL')
    }
  }
}

function assertPublicOAuthKeys(value: Record<string, unknown>): void {
  if (
    Object.keys(value).some(
      key =>
        key !== 'callbackPort' && key !== 'callbackUrl' && key !== 'clientId',
    )
  ) {
    throw new TypeError(
      'MCP OAuth metadata only supports clientId, callbackPort, and callbackUrl',
    )
  }
}

function parseMcpAuthorizationEnv(
  provider: McpProvider | undefined,
  headers: unknown,
): string | undefined {
  const env = provider?.apiKeyEnv
  if (headers === undefined) {
    return undefined
  }
  if (
    !env ||
    !isPlainObject(headers) ||
    Object.keys(headers).length !== 1 ||
    headers['Authorization'] !== `Bearer \${${env}}`
  ) {
    throw new TypeError(
      'MCP credential headers require the registered provider API key environment reference',
    )
  }
  return env
}

function resolveMcpProviderEndpoint(
  name: string,
  url: unknown,
): McpProvider | undefined {
  const provider = findMcpProviderForServer(name)
  const endpointProvider = Object.values(MCP_PROVIDERS).find(
    item => item.url === url,
  )
  if (endpointProvider && endpointProvider !== provider) {
    throw new TypeError(
      `MCP provider URL requires its registered server name ${endpointProvider.serverName}`,
    )
  }
  if (provider && url !== provider.url) {
    throw new TypeError(
      `MCP provider ${name} requires its registered HTTPS URL`,
    )
  }
  return provider
}

export function parseMcpHttpAuthentication(
  name: string,
  server: Readonly<Record<string, unknown>>,
): McpHttpAuthentication {
  const provider = resolveMcpProviderEndpoint(name, server['url'])
  assertMcpUrlHasNoCredentials(server['url'])
  const bearerTokenEnv = parseMcpAuthorizationEnv(provider, server['headers'])
  assertMcpConfigHasNoCredentials(
    { ...server, headers: undefined },
    { location: name },
  )
  const oauth = parseMcpPublicOAuth(server['oauth'])
  const registeredOAuth = provider?.clients.claude
  if (
    registeredOAuth?.kind === 'oauth' &&
    (oauth?.clientId !== registeredOAuth.clientId ||
      oauth?.callbackPort !== registeredOAuth.callbackPort ||
      oauth?.callbackUrl !== registeredOAuth.callbackUrl)
  ) {
    throw new TypeError(
      `MCP provider ${name} requires its registered public OAuth metadata`,
    )
  }
  if (provider?.auth === 'api-key' && oauth !== undefined) {
    throw new TypeError(
      `MCP provider ${name} uses an API key environment reference`,
    )
  }
  return {
    ...(bearerTokenEnv === undefined ? {} : { bearerTokenEnv }),
    ...(oauth === undefined ? {} : { oauth }),
  }
}

function assertMcpUrlHasNoCredentials(value: unknown): void {
  if (typeof value !== 'string') {
    throw new TypeError('MCP URL must be a string')
  }
  const url = new URL(value)
  if (url.username || url.password || url.hash) {
    throw new TypeError('MCP URL cannot contain credentials or a fragment')
  }
  assertMcpConfigHasNoCredentials(Object.fromEntries(url.searchParams))
}
