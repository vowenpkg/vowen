import { isPlainObject } from '../../objects/plain-object.mts'
import { compareStr } from '../../sorts/strings.mts'
import { VOWEN_ENV } from '../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/env.mts'

import {
  assertMcpConfigHasNoCredentials,
  findMcpProviderForServer,
  parseMcpHttpAuthentication,
} from '../providers.mts'
import type {
  McpClient,
  McpHttpRegistration,
  McpPublicOAuth,
} from '../providers.mts'

export type PortableMcpServer =
  | {
      args: string[]
      command: string
      env?: Record<string, string> | undefined
      kind: 'stdio'
    }
  | McpHttpRegistration

export type PortableMcpServers = Readonly<Record<string, PortableMcpServer>>

const OPENCODE_COMMAND_INDENT = ' '.repeat(6)
const OPENCODE_COMMAND_ITEM_INDENT = ' '.repeat(8)

function clientMcpServers(
  servers: PortableMcpServers,
  client: McpClient,
): Array<[string, PortableMcpServer]> {
  return Object.entries(sortRecord(servers)).filter(
    ([name]) =>
      findMcpProviderForServer(name)?.clients[client].kind !==
      'registration-unavailable',
  )
}

function compactOpenCodeCommandArrays(
  text: string,
  servers: PortableMcpServers,
): string {
  let result = text
  const items = Object.values(servers)
  for (let i = 0, { length } = items; i < length; i += 1) {
    const server = items[i]!
    if (server.kind !== 'stdio') {
      continue
    }
    const command = [server.command, ...server.args]
    const compact = `${OPENCODE_COMMAND_INDENT}"command": [${command.map(value => JSON.stringify(value)).join(', ')}]`
    if (compact.length > 80) {
      continue
    }
    const expanded = [
      `${OPENCODE_COMMAND_INDENT}"command": [`,
      ...command.map(
        (value, index) =>
          `${OPENCODE_COMMAND_ITEM_INDENT}${JSON.stringify(value)}${index + 1 < command.length ? ',' : ''}`,
      ),
      `${OPENCODE_COMMAND_INDENT}]`,
    ].join('\n')
    result = result.replace(expanded, () => compact)
  }
  return result
}

function nativeMcpOAuth(
  client: McpClient,
  name: string,
  server: McpHttpRegistration,
): McpPublicOAuth | undefined {
  if (client === 'claude') {
    return server.oauth
  }
  const support = findMcpProviderForServer(name)?.clients[client]
  if (support?.kind !== 'oauth') {
    return server.oauth
  }
  if (!support.clientId && !support.callbackPort && !support.callbackUrl) {
    return undefined
  }
  return {
    ...(support.clientId === undefined ? {} : { clientId: support.clientId }),
    ...(support.callbackPort === undefined
      ? {}
      : { callbackPort: support.callbackPort }),
    ...(support.callbackUrl === undefined
      ? {}
      : { callbackUrl: support.callbackUrl }),
  }
}

function openCodeMcpOAuth(
  name: string,
  server: McpHttpRegistration,
): Record<string, unknown> | undefined {
  const oauth = nativeMcpOAuth('opencode', name, server)
  if (!oauth) {
    return undefined
  }
  return {
    ...(oauth.clientId === undefined ? {} : { client_id: oauth.clientId }),
    ...(oauth.callbackPort === undefined
      ? {}
      : { callback_port: oauth.callbackPort }),
    ...(oauth.callbackUrl === undefined
      ? {}
      : { redirect_uri: oauth.callbackUrl }),
  }
}

function nativeMcpOAuthFields(
  client: McpClient,
  name: string,
  server: McpHttpRegistration,
): { oauth?: McpPublicOAuth | Record<string, unknown> | undefined } {
  const oauth =
    client === 'opencode'
      ? openCodeMcpOAuth(name, server)
      : nativeMcpOAuth(client, name, server)
  return oauth === undefined ? {} : { oauth }
}

export function createOpenCodeMcpConfig(servers: PortableMcpServers): {
  $schema: string
  mcp: { servers: Record<string, unknown> }
} {
  const entries: Record<string, unknown> = {}
  for (const [name, server] of clientMcpServers(servers, 'opencode')) {
    entries[name] =
      server.kind === 'http'
        ? {
            codemode: false,
            disabled: false,
            type: 'remote',
            url: server.url,
            ...nativeMcpOAuthFields('opencode', name, server),
            ...(server.bearerTokenEnv === undefined
              ? {}
              : {
                  headers: {
                    Authorization: `Bearer {env:${server.bearerTokenEnv}}`,
                  },
                  oauth: false,
                }),
          }
        : {
            command: [server.command, ...server.args],
            disabled: false,
            environment: { ...server.env, VOWEN_MCP_CLIENT: 'opencode' },
            type: 'local',
            codemode: false,
          }
  }
  return {
    $schema: 'https://opencode.ai/config.json',
    mcp: { servers: entries },
  }
}

export function formatOpenCodeMcpConfig(
  config: Record<string, unknown>,
  servers: PortableMcpServers,
): string {
  const rendered = JSON.stringify(config, undefined, 2)
  return `${compactOpenCodeCommandArrays(rendered, servers)}\n`
}

/**
 * Parse and validate the one committed MCP authority.
 */
export function parseCanonicalMcpConfig(text: string): PortableMcpServers {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('Canonical .mcp.json must contain valid JSON')
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed['mcpServers'])) {
    throw new Error('Canonical .mcp.json must contain an mcpServers object')
  }
  assertMcpConfigHasNoCredentials({ ...parsed, mcpServers: undefined })

  const servers: Record<string, PortableMcpServer> = {}
  for (const [name, rawServer] of Object.entries(parsed['mcpServers'])) {
    servers[name] = parseCanonicalMcpServer(name, rawServer)
  }
  return sortRecord(servers)
}

function parseCanonicalMcpServer(
  name: string,
  rawServer: unknown,
): PortableMcpServer {
  if (!isPlainObject(rawServer)) {
    throw new Error(`MCP server ${name} must be an object`)
  }
  if (rawServer['type'] === 'http') {
    const url = rawServer['url']
    if (typeof url !== 'string' || url.length === 0) {
      throw new Error(`HTTP MCP server ${name} must have a URL`)
    }
    return {
      kind: 'http',
      url,
      ...parseMcpHttpAuthentication(name, rawServer),
    }
  }
  assertMcpConfigHasNoCredentials(rawServer, { location: name })
  const command = rawServer['command']
  if (typeof command !== 'string' || command.length === 0) {
    throw new Error(`stdio MCP server ${name} must have a command`)
  }
  const env = parseMcpServerEnvironment(name, rawServer['env'])
  return {
    args: parseStringArray(rawServer['args'] ?? [], `${name}.args`),
    command,
    ...(env === undefined ? {} : { env }),
    kind: 'stdio',
  }
}

function parseMcpServerEnvironment(
  name: string,
  env: unknown,
): Record<string, string> | undefined {
  if (env === undefined) {
    return undefined
  }
  if (
    !isPlainObject(env) ||
    Object.values(env).some(value => typeof value !== 'string')
  ) {
    throw new Error(`MCP server ${name}.env must contain string values`)
  }
  return { ...env } as Record<string, string>
}

function parseStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new Error(`MCP server ${field} must be an array of strings`)
  }
  return [...value]
}

function appendCodexHttpMcpConfig(
  lines: string[],
  name: string,
  key: string,
  server: Extract<PortableMcpServer, { kind: 'http' }>,
): void {
  lines.push(`url = ${tomlString(server.url)}`)
  if (findMcpProviderForServer(name)?.auth === 'oauth') {
    lines.push(`auth = ${tomlString('oauth')}`)
  }
  if (server.bearerTokenEnv) {
    lines.push(`bearer_token_env_var = ${tomlString(server.bearerTokenEnv)}`)
  }
  const oauth = nativeMcpOAuth('codex', name, server)
  if (!oauth?.clientId && !oauth?.callbackPort && !oauth?.callbackUrl) {
    return
  }
  lines.push('', `[mcp_servers.${key}.oauth]`)
  if (oauth.clientId) {
    lines.push(`client_id = ${tomlString(oauth.clientId)}`)
  }
  if (oauth.callbackPort) {
    lines.push(`callback_port = ${oauth.callbackPort}`)
  }
  if (oauth.callbackUrl) {
    lines.push(`callback_url = ${tomlString(oauth.callbackUrl)}`)
  }
}

function appendCodexStdioMcpConfig(
  lines: string[],
  key: string,
  server: Extract<PortableMcpServer, { kind: 'stdio' }>,
): void {
  lines.push(`command = ${tomlString(server.command)}`)
  lines.push(...tomlStringArray(server.args))
  lines.push('', `[mcp_servers.${key}.env]`)
  const env = { ...server.env, VOWEN_MCP_CLIENT: 'codex' }
  for (const [envName, value] of Object.entries(sortRecord(env))) {
    lines.push(`${tomlKey(envName)} = ${tomlString(value)}`)
  }
}

/**
 * Render the trusted-project `.codex/config.toml` telemetry, shell-env, and MCP
 * settings.
 */
export function renderCodexMcpConfig(servers: PortableMcpServers): string {
  const lines = [
    '# Generated by .vowen/scripts/mcp/config.mts from Vowen defaults and ../.mcp.json when present.',
    '# Vowen telemetry lockdown and shell environment are generated from VOWEN_ENV.',
    '# OAuth credentials stay in Codex user storage; do not add them here.',
    '',
    '[analytics]',
    'enabled = false',
    '',
    '[feedback]',
    'enabled = false',
    '',
    '[shell_environment_policy.set]',
    ...VOWEN_ENV.map(
      knob => `${tomlKey(knob.name)} = ${tomlString(knob.value)}`,
    ),
  ]
  for (const [name, server] of clientMcpServers(servers, 'codex')) {
    const key = /^[\w-]+$/.test(name) ? name : tomlString(name)
    lines.push('', `[mcp_servers.${key}]`)
    if (server.kind === 'http') {
      appendCodexHttpMcpConfig(lines, name, key, server)
    } else {
      appendCodexStdioMcpConfig(lines, key, server)
    }
  }
  return `${lines.join('\n')}\n`
}

export function renderOpenCodeMcpConfig(servers: PortableMcpServers): string {
  return formatOpenCodeMcpConfig(createOpenCodeMcpConfig(servers), servers)
}

function sortRecord<T>(record: Readonly<Record<string, T>>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record).toSorted(([left], [right]) =>
      compareStr(left, right),
    ),
  )
}

function tomlString(value: string): string {
  return JSON.stringify(value)
}

function tomlKey(value: string): string {
  return /^[A-Za-z0-9_-]+$/.test(value) ? value : tomlString(value)
}

function tomlStringArray(values: readonly string[]): string[] {
  const compact = JSON.stringify(values)
  if (`args = ${compact}`.length <= 80) {
    return [`args = ${compact}`]
  }
  return ['args = [', ...values.map(value => `  ${tomlString(value)},`), ']']
}
