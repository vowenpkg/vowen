#!/usr/bin/env node
/**
 * @file Configure and authenticate keel MCP services through native clients.
 */

import process from 'node:process'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { parseArgs } from 'node:util'

import { whichSync } from '@fleet/lib-stable/exe/path/which'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { installChildTeardown } from '../process/lifecycle.mts'
import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import { runMain } from '../process/main/run.mts'
import { readCanonicalMcpConfig, writeMcpClientConfigs } from './config.mts'
import { runMcpCommand } from './connection/process.mts'
import { resolveMcpClientIdentity } from './client.mts'
import { connectMcpService } from './connection/service.mts'
import { openMcpAuthorizationUrl } from './connection/open-url.mts'
import { signInToSlack } from './auth/slack/login.mts'
import { signOutOfSlack } from './auth/slack/logout.mts'
import {
  findMcpProviderNameForServer,
  getMcpProvider,
  MCP_CLIENTS,
  MCP_PROVIDER_NAMES,
} from './providers.mts'

import type { McpClient, McpProviderName } from './providers.mts'
import type { McpConnectionStatus } from './connection/state.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import type { ScriptResult } from '../process/script-result.mts'

export interface McpConnectArguments {
  selection?: string | undefined
  reauthenticate?: boolean | undefined
  client: McpClient
  providers: readonly McpProviderName[]
  connect: boolean
  timeoutMs: number
}

export interface McpConnectParseOptions {
  defaultClient?: McpClient | undefined
}

export interface McpConnectResult extends ScriptResult {
  readonly data: readonly McpConnectionStatus[]
}

function resolveMcpProviderSelection(
  selection: string,
): readonly McpProviderName[] {
  if (selection === 'all') {
    return MCP_PROVIDER_NAMES
  }
  const serverProvider = findMcpProviderNameForServer(selection)
  if (serverProvider) {
    return [serverProvider]
  }
  const providerName = MCP_PROVIDER_NAMES.find(name => name === selection)
  if (providerName !== undefined) {
    return [providerName]
  }
  throw new Error(
    'Invalid MCP provider. Where: command arguments. Expected a registered server, provider name, or all. Fix: select one registered provider.',
  )
}

export function resolveDefaultMcpClient(
  env: Readonly<Record<string, string | undefined>> = process.env,
): McpClient {
  const client = resolveMcpClientIdentity(env)
  if (!client) {
    throw new Error(
      'MCP client detection failed. Where: active harness environment. Saw no unique client; wanted one active harness. Fix: run pnpm mcp from the intended client session.',
    )
  }
  return client
}

export function resolveMcpClientCommand(client: McpClient): string | undefined {
  const command = whichSync(client, { nothrow: true })
  return typeof command === 'string' ? command : undefined
}

function parseMcpClient(value: string | undefined): McpClient | undefined {
  if (value === undefined) {
    return undefined
  }
  const client = MCP_CLIENTS.find(candidate => candidate === value)
  if (client === undefined) {
    throw new Error(
      `Invalid MCP client. Where: command arguments. Expected ${MCP_CLIENTS.join(', ')}. Fix: select one supported client with --client.`,
    )
  }
  return client
}

export function parseMcpConnectArguments(
  argv: readonly string[],
  options: McpConnectParseOptions = {},
): McpConnectArguments {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      client: { type: 'string' },
      status: { type: 'boolean', default: false },
      refresh: { type: 'boolean', default: false },
      json: { type: 'boolean' },
    },
  })
  const requestedClient = parseMcpClient(values.client)
  const client =
    requestedClient ?? options.defaultClient ?? resolveDefaultMcpClient()
  const provider = positionals[0] ?? 'all'
  const providers = resolveMcpProviderSelection(provider)
  const connect = !values.status
  if (values.status && values.refresh) {
    throw new Error('--refresh cannot be used with --status.')
  }
  if (positionals.length > 1) {
    throw new Error(
      'Invalid MCP provider. Where: command arguments. Expected one registered provider or all. Fix: select one provider.',
    )
  }
  return {
    client,
    providers,
    selection: provider,
    reauthenticate: values.refresh,
    connect,
    timeoutMs: 180_000,
  }
}

export function connectionResultsAreReady(
  results: readonly McpConnectionStatus[],
): boolean {
  return results.every(result => {
    if (
      result.state === 'authenticated' ||
      result.state === 'connected' ||
      result.state === 'credential-present'
    ) {
      return true
    }
    return (
      result.state === 'configured' &&
      getMcpProvider(result.provider).auth === 'api-key'
    )
  })
}

export function resolveMcpServerNameForSelection(
  servers: Readonly<Record<string, unknown>>,
  provider: McpProviderName,
  options: { selection?: string | undefined } = {},
): string | undefined {
  const { selection } = options
  const providerServer = getMcpProvider(provider).serverName
  const names =
    selection === provider
      ? [providerServer]
      : [
          ...new Set([
            ...(selection
              ? [
                  selection,
                  ...(selection.startsWith('keel-')
                    ? []
                    : [`keel-${selection}`]),
                ]
              : []),
            providerServer,
          ]),
        ]
  return names.find(name => Object.hasOwn(servers, name))
}

export async function connectMcpServices(
  args: McpConnectArguments,
): Promise<McpConnectResult> {
  const servers = readCanonicalMcpConfig(REPO_ROOT)
  const connections = args.providers.map(provider => {
    const selection = args.selection === 'all' ? undefined : args.selection
    const serverName = resolveMcpServerNameForSelection(servers, provider, {
      selection,
    })
    if (serverName === undefined) {
      throw Object.assign(
        new Error(
          `MCP server ${JSON.stringify(selection ?? provider)} not found. Where: .mcp.json. Expected a configured server. Fix: add the server to .mcp.json or run pnpm mcp with a registered name.`,
        ),
        { code: 'MCP_SERVER_NOT_FOUND', serverName: selection ?? provider },
      )
    }
    return {
      __proto__: null,
      provider,
      serverName,
      server: servers[serverName],
    }
  })
  const supportedProviders = args.providers.filter(
    provider =>
      getMcpProvider(provider).clients[args.client].kind !==
      'registration-unavailable',
  )
  if (args.connect && supportedProviders.length > 0) {
    writeMcpClientConfigs(REPO_ROOT)
  }
  const command = resolveMcpClientCommand(args.client)
  const results = []
  for (const { provider, serverName, server } of connections) {
    if (args.connect) {
      getScriptLogger().log(
        `Connecting ${provider} through ${args.client} with ai:drive.`,
      )
    }
    const result = await connectMcpService(
      {
        ...args,
        provider,
        serverName,
        cwd: REPO_ROOT,
        registration: server?.kind === 'http' ? server : undefined,
      },
      {
        command,
        env: process.env,
        run: runMcpCommand,
        openUrl: openMcpAuthorizationUrl,
      },
    )
    results.push(result)
    getScriptLogger().log(
      `${result.provider} (${result.client}): ${result.state}. ${result.next}`,
    )
  }
  const ready = connectionResultsAreReady(results)
  return { exitCode: ready ? 0 : 1, data: results }
}

async function disconnectMcpService(
  args: McpConnectArguments,
): Promise<McpConnectResult> {
  const command = resolveMcpClientCommand(args.client)
  if (!command) {
    throw new Error(
      `Native MCP client ${args.client} is unavailable. Where: pnpm mcp slack logout. Saw no client executable; wanted the selected client. Fix: install ${args.client} or select an installed client with --client.`,
    )
  }
  return {
    exitCode: await signOutOfSlack(
      args.client,
      command,
      REPO_ROOT,
      args.timeoutMs,
    ),
    data: [],
  }
}

export async function main(): Promise<McpConnectResult> {
  const scriptArgs = getScriptArgs()
  const [selection, operation, ...flags] = scriptArgs
  if (operation === 'login' || operation === 'logout') {
    const selectedProvider = selection ?? 'slack'
    const args = parseMcpConnectArguments([selectedProvider, ...flags])
    if (selectedProvider !== 'slack' && selectedProvider !== 'feet-slack') {
      throw new Error(
        `Unsupported MCP auth provider ${JSON.stringify(selectedProvider)}. Where: pnpm mcp ${operation}. Saw a provider without an explicit auth operation; wanted slack. Fix: use \`pnpm mcp slack ${operation}\`.`,
      )
    }
    if (operation === 'login') {
      if (!(await signInToSlack())) {
        return { exitCode: 1, data: [] }
      }
      return await connectMcpServices({
        ...args,
        connect: true,
        reauthenticate: true,
      })
    }
    return await disconnectMcpService(args)
  }
  const args = parseMcpConnectArguments(scriptArgs)
  if (
    args.connect &&
    !args.reauthenticate &&
    !getEnvValue('CI') &&
    (args.selection === 'feet-slack' || args.selection === 'slack')
  ) {
    if (!(await signInToSlack())) {
      return { exitCode: 1, data: [] }
    }
    return await connectMcpServices({ ...args, reauthenticate: true })
  }
  return await connectMcpServices(args)
}

const SCRIPT_META: ScriptMeta = {
  describe: 'Connects keel providers through the selected native MCP client.',
  help: `Usage: pnpm mcp [provider|keel-server|all] [--client codex|opencode|claude] [--refresh] [--json]
       pnpm mcp slack
       pnpm mcp slack login
       pnpm mcp slack logout

Provider aliases such as slack and notion resolve to their configured keel server.
For Slack, slack selects feet-slack; keel-slack selects the local server.
Slack login opens Sigil first for attended sign-in, then resumes native Slack OAuth.
Slack logout clears the native hosted Slack MCP credential.
The active client is detected automatically when one harness is present.
From a terminal, pass --client explicitly. Valid native sessions are reused. Native
clients refresh stored credentials automatically and this command authenticates
only when needed. Use --refresh only after a tool reports an authentication
error. Use pnpm run mcp:status for read-only status. Run a read-only tool to
verify service access.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  installChildTeardown()
  runMain(() => main(), SCRIPT_META)
}
