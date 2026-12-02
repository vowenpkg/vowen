/**
 * @file Register an explicitly selected project MCP server through Claude's
 *   native local scope.
 */

import { readFileSync } from 'node:fs'

import { parseCanonicalMcpConfig } from '../config.mts'
import { mcpProcessState, nativeMcpState } from '../connection/state.mts'
import { getMcpProvider } from '../providers.mts'
import { MCP_CONFIG_REL, mcpConfigFilePath } from '../../paths/mcp/config.mts'

import type {
  McpConnectionDependencies,
  McpConnectionRequest,
} from '../connection/service.mts'
import type { McpConnectionState } from '../connection/state.mts'
import type { McpProviderName } from '../providers.mts'
import type { McpCommandResult } from '../connection/process.mts'

function nativeField(output: string, field: string): string | undefined {
  const prefix = `  ${field}: `
  const lines = output.split(/\r?\n/u).filter(line => line.startsWith(prefix))
  return lines.length === 1 ? lines[0]!.slice(prefix.length) : undefined
}

export function claudeMcpRegistrationMatches(
  providerName: McpProviderName,
  output: string,
  scope: 'local' | 'project',
  options: { serverName?: string | undefined } = {},
): boolean {
  const serverName =
    options.serverName ?? getMcpProvider(providerName).serverName
  const provider = getMcpProvider(providerName)
  const oauth = provider.clients.claude
  if (oauth.kind !== 'oauth') {
    return false
  }
  const metadata = [
    ...(oauth.clientId ? ['client_id configured'] : []),
    ...(oauth.callbackPort ? [`callback_port ${oauth.callbackPort}`] : []),
  ].join(', ')
  const expectedScope =
    scope === 'local'
      ? 'Local config (private to you in this project)'
      : 'Project config (shared via .mcp.json)'
  return (
    output.trimStart().split(/\r?\n/u)[0] === `${serverName}:` &&
    nativeField(output, 'Scope') === expectedScope &&
    nativeField(output, 'Type') === 'http' &&
    nativeField(output, 'URL') === provider.url &&
    nativeField(output, 'OAuth') === (metadata || undefined)
  )
}

export function planClaudeMcpLocalRegistration(
  providerName: McpProviderName,
  canonicalText: string,
  nativeOutput: string,
  options: { serverName?: string | undefined } = {},
): string[] | undefined {
  const serverName =
    options.serverName ?? getMcpProvider(providerName).serverName
  if (
    !claudeMcpRegistrationMatches(providerName, nativeOutput, 'project', {
      serverName,
    })
  ) {
    return undefined
  }
  const provider = getMcpProvider(providerName)
  const oauth = provider.clients.claude
  if (oauth.kind !== 'oauth') {
    return undefined
  }
  if (nativeMcpState(nativeOutput, serverName) !== 'approval-required') {
    return undefined
  }
  const server = parseCanonicalMcpConfig(canonicalText)[serverName]
  if (server?.kind !== 'http' || server.url !== provider.url) {
    return undefined
  }
  return [
    'mcp',
    'add',
    '--scope',
    'local',
    '--transport',
    'http',
    ...(oauth.clientId ? ['--client-id', oauth.clientId] : []),
    ...(oauth.callbackPort
      ? ['--callback-port', String(oauth.callbackPort)]
      : []),
    serverName,
    provider.url,
  ]
}

function readProjectMcpConfig(cwd: string): string | undefined {
  try {
    const text = readFileSync(mcpConfigFilePath(cwd, MCP_CONFIG_REL), 'utf8')
    parseCanonicalMcpConfig(text)
    return text
  } catch {
    return undefined
  }
}

function runClaudeRegistrationCommand(
  args: string[],
  request: McpConnectionRequest,
  deps: McpConnectionDependencies,
): Promise<McpCommandResult> {
  return deps.run(
    { command: deps.command!, args },
    {
      cwd: request.cwd,
      timeoutMs: Math.min(request.timeoutMs, 15_000),
      signal: deps.signal,
    },
  )
}

async function addClaudeMcpServer(
  args: string[],
  request: McpConnectionRequest,
  deps: McpConnectionDependencies,
): Promise<McpConnectionState> {
  const added = await runClaudeRegistrationCommand(args, request, deps)
  const stopped = mcpProcessState(added)
  if (stopped) {
    return stopped
  }
  if (added.code !== 0) {
    return 'failed'
  }
  const provider = getMcpProvider(request.provider)
  const after = await runClaudeRegistrationCommand(
    ['mcp', 'get', request.serverName ?? provider.serverName],
    request,
    deps,
  )
  const afterStopped = mcpProcessState(after)
  if (afterStopped) {
    return afterStopped
  }
  if (
    after.code !== 0 ||
    !claudeMcpRegistrationMatches(request.provider, after.stdout, 'local', {
      serverName: request.serverName,
    })
  ) {
    return 'failed'
  }
  const state = nativeMcpState(
    after.stdout,
    request.serverName ?? provider.serverName,
  )
  return ['connected', 'authenticated', 'authentication-required'].includes(
    state,
  )
    ? state
    : 'failed'
}

export async function registerClaudeMcpProjectServer(
  request: McpConnectionRequest,
  deps: McpConnectionDependencies,
): Promise<McpConnectionState | undefined> {
  if (!request.connect || request.client !== 'claude' || !deps.command) {
    return undefined
  }
  if (getMcpProvider(request.provider).auth !== 'oauth') {
    return undefined
  }
  const canonicalText = readProjectMcpConfig(request.cwd)
  if (canonicalText === undefined) {
    return undefined
  }
  const provider = getMcpProvider(request.provider)
  const before = await runClaudeRegistrationCommand(
    ['mcp', 'get', request.serverName ?? provider.serverName],
    request,
    deps,
  )
  const beforeStopped = mcpProcessState(before)
  if (beforeStopped) {
    return beforeStopped
  }
  if (before.code !== 0) {
    return 'failed'
  }
  const args = planClaudeMcpLocalRegistration(
    request.provider,
    canonicalText,
    before.stdout,
    { serverName: request.serverName },
  )
  if (args === undefined) {
    return undefined
  }
  return await addClaudeMcpServer(args, request, deps)
}
