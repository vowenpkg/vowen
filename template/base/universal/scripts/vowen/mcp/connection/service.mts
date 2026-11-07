/**
 * @file Shared connection and authentication flow for hosted MCP services.
 */

import { getMcpProvider } from '../providers.mts'
import { withBrowserAuthNavigation } from '../../ai/browser/auth-navigation.mts'
import { submitBoundOtpOrAttend } from '../../ai/browser/bridge.mts'
import { mcpBrowserAuthOriginAllowed } from '../../ai/browser/bridge/protocol.mts'
import { registerClaudeMcpProjectServer } from '../claude/registration.mts'
import { codexMcpState, mcpProcessState, nativeMcpState } from './state.mts'

import type {
  McpClient,
  McpHttpRegistration,
  McpProviderName,
} from '../providers.mts'
import type {
  McpCommandConfig,
  McpCommandResult,
  McpFailureDiagnostic,
  McpInvocation,
} from './process.mts'
import type { McpConnectionState, McpConnectionStatus } from './state.mts'

export interface McpConnectionRequest {
  serverName?: string | undefined
  reauthenticate?: boolean | undefined
  provider: McpProviderName
  client: McpClient
  connect: boolean
  timeoutMs: number
  cwd: string
  registration: McpHttpRegistration | undefined
}

export interface McpConnectionDependencies {
  command: string | undefined
  env: Readonly<Record<string, string | undefined>>
  run: (
    invocation: McpInvocation,
    config: McpCommandConfig,
  ) => Promise<McpCommandResult>
  openUrl: (url: string) => void | Promise<void>
  signal?: AbortSignal | undefined
  withBrowserAuth?: typeof withBrowserAuthNavigation | undefined
}

export function mcpStatusArgs(client: McpClient, server: string): string[] {
  if (client === 'codex') {
    return ['mcp', 'list', '--json']
  }
  return client === 'claude' ? ['mcp', 'get', server] : ['mcp', 'list']
}

export function mcpLoginArgs(client: McpClient, server: string): string[] {
  return client === 'opencode'
    ? ['mcp', 'auth', server]
    : ['mcp', 'login', server, '--no-browser']
}

function connectionStatus(
  request: McpConnectionRequest,
  state: McpConnectionState,
  next: string,
  diagnostic?: McpFailureDiagnostic | undefined,
): McpConnectionStatus {
  return {
    provider: request.provider,
    client: request.client,
    server: request.serverName ?? getMcpProvider(request.provider).serverName,
    state,
    next,
    ...(diagnostic === undefined ? {} : { diagnostic }),
  }
}

function serverName(request: McpConnectionRequest): string {
  return request.serverName ?? getMcpProvider(request.provider).serverName
}

function connectCommand(request: McpConnectionRequest): string {
  return `pnpm mcp ${serverName(request)}`
}

function statusCommand(request: McpConnectionRequest): string {
  return `pnpm run mcp:status ${serverName(request)}`
}

async function inspectConnection(
  request: McpConnectionRequest,
  deps: McpConnectionDependencies,
): Promise<McpConnectionState> {
  const server =
    request.serverName ?? getMcpProvider(request.provider).serverName
  const result = await deps.run(
    { command: deps.command!, args: mcpStatusArgs(request.client, server) },
    {
      cwd: request.cwd,
      timeoutMs: Math.min(request.timeoutMs, 15_000),
      signal: deps.signal,
    },
  )
  const stopped = mcpProcessState(result)
  if (stopped) {
    return stopped
  }
  if (result.code !== 0) {
    return 'failed'
  }
  return request.client === 'codex'
    ? codexMcpState(result.stdout, server)
    : nativeMcpState(result.stdout, server)
}

function connectionBlocker(
  request: McpConnectionRequest,
  deps: McpConnectionDependencies,
): McpConnectionStatus | undefined {
  const provider = getMcpProvider(request.provider)
  const support = provider.clients[request.client]
  if (support.kind === 'registration-unavailable') {
    return connectionStatus(
      request,
      'registration-unavailable',
      `Registration is unavailable for ${request.client}. Use a supported native client or the configured local connection.`,
    )
  }
  if (!deps.command) {
    return connectionStatus(
      request,
      'client-unavailable',
      `Install ${request.client}, then run ${connectCommand(request)}.`,
    )
  }
  if (!request.registration) {
    return connectionStatus(
      request,
      'not-configured',
      `Run pnpm run gen:mcp:config, then ${connectCommand(request)}.`,
    )
  }
  return undefined
}

async function inspectConfiguredConnection(
  request: McpConnectionRequest,
  deps: McpConnectionDependencies,
): Promise<{ state: McpConnectionState; registrationStopped: boolean }> {
  const state = await inspectConnection(request, deps)
  if (
    !request.connect ||
    request.client !== 'claude' ||
    state !== 'approval-required'
  ) {
    return { state, registrationStopped: false }
  }
  const registered =
    (await registerClaudeMcpProjectServer(request, deps)) ?? state
  return {
    state: registered,
    registrationStopped: ![
      'connected',
      'authenticated',
      'authentication-required',
    ].includes(registered),
  }
}

async function connectionAccessBlocker(
  request: McpConnectionRequest,
  deps: McpConnectionDependencies,
  state: McpConnectionState,
): Promise<McpConnectionStatus | undefined> {
  if (state === 'not-configured') {
    return connectionStatus(
      request,
      state,
      `Run pnpm run gen:mcp:config, then ${connectCommand(request)}.`,
    )
  }
  const apiKeyEnv = request.registration?.bearerTokenEnv
  if (!apiKeyEnv || deps.env[apiKeyEnv]) {
    return undefined
  }
  if (!['authentication-required', 'configured'].includes(state)) {
    return undefined
  }
  const provider = getMcpProvider(request.provider)
  if (request.connect) {
    try {
      await deps.openUrl(provider.setupUrl)
    } catch {
      return connectionStatus(
        request,
        'failed',
        `Could not open ${provider.setupUrl}. Open it manually, then set ${apiKeyEnv} through the environment or keychain shell bridge.`,
      )
    }
  }
  return connectionStatus(
    request,
    'api-key-required',
    `Set ${apiKeyEnv} through the environment or keychain shell bridge, then reconnect the client.`,
  )
}

function connectionIsReady(
  request: McpConnectionRequest,
  state: McpConnectionState,
): boolean {
  if (
    state === 'authenticated' ||
    state === 'connected' ||
    state === 'credential-present'
  ) {
    return true
  }
  const provider = getMcpProvider(request.provider)
  return (
    provider.auth === 'api-key' &&
    !request.registration?.bearerTokenEnv &&
    state === 'configured'
  )
}

function stoppedConnectionNext(
  state: McpConnectionState,
  request: McpConnectionRequest,
): string {
  if (state === 'approval-required') {
    return `Approve the MCP server in ${request.client}, then run ${connectCommand(request)}.`
  }
  if (state === 'cancelled') {
    return `Native status was cancelled. Retry with ${statusCommand(request)}.`
  }
  if (state === 'timed-out') {
    return `Native status timed out. Retry with ${statusCommand(request)} before authentication.`
  }
  if (state === 'failed') {
    return `Native status failed. Inspect ${request.client}, then retry with ${statusCommand(request)}.`
  }
  return 'Retry when the client is available.'
}

function connectionMustStop({
  state,
  registrationStopped,
}: {
  state: McpConnectionState
  registrationStopped: boolean
}): boolean {
  return (
    registrationStopped ||
    state === 'approval-required' ||
    state === 'cancelled' ||
    state === 'client-unavailable' ||
    state === 'timed-out' ||
    state === 'failed'
  )
}

export async function connectMcpService(
  request: McpConnectionRequest,
  deps: McpConnectionDependencies,
): Promise<McpConnectionStatus> {
  const blocked = connectionBlocker(request, deps)
  if (blocked) {
    return blocked
  }
  const { state, registrationStopped } = await inspectConfiguredConnection(
    request,
    deps,
  )
  const provider = getMcpProvider(request.provider)
  const accessBlocked = await connectionAccessBlocker(request, deps, state)
  if (accessBlocked) {
    return accessBlocked
  }
  const ready = connectionIsReady(request, state)
  if (
    !request.connect ||
    (ready && !request.reauthenticate) ||
    provider.auth === 'api-key'
  ) {
    return connectionStatus(
      request,
      state,
      ready
        ? state === 'credential-present'
          ? 'An OAuth credential is present. This does not verify service access. Run a read-only tool in the client.'
          : 'Run a read-only tool in the client to verify service access.'
        : `Run ${connectCommand(request)} to repair configuration and authenticate.`,
    )
  }
  if (connectionMustStop({ registrationStopped, state })) {
    return connectionStatus(
      request,
      state,
      stoppedConnectionNext(state, request),
    )
  }
  return await authenticateConnection(request, deps)
}

async function authenticateConnection(
  request: McpConnectionRequest,
  deps: McpConnectionDependencies,
): Promise<McpConnectionStatus> {
  const provider = getMcpProvider(request.provider)
  if (request.client === 'opencode') {
    return await authenticateOpenCodeConnection(request, deps, provider)
  }
  const result = await deps.run(
    {
      command: deps.command!,
      args: mcpLoginArgs(request.client, serverName(request)),
    },
    {
      cwd: request.cwd,
      timeoutMs: request.timeoutMs,
      signal: deps.signal,
      authorizationHosts: provider.allowedAuthorizationHosts,
      keepStdinOpen: true,
      terminal: true,
      captureFailureDiagnostics: true,
      openAuthorization: async url => {
        await deps.openUrl(url)
      },
    },
  )
  const stopped = mcpProcessState(result)
  if (stopped) {
    return connectionStatus(
      request,
      stopped,
      `Complete browser consent, then rerun ${connectCommand(request)}. Authentication is not retried automatically.`,
    )
  }
  if (result.code !== 0) {
    const registrationFailure =
      result.diagnostic?.category === 'oauth-registration'
    return connectionStatus(
      request,
      'authentication-required',
      registrationFailure
        ? `The ${request.client} OAuth registration for ${serverName(request)} is missing or incompatible. Provision a registration that supports this client, then follow ${provider.setupUrl}.`
        : `Native login failed. Inspect the ${request.client} OAuth setup for ${serverName(request)} using ${provider.setupUrl}, then retry with ${connectCommand(request)}.`,
      result.diagnostic,
    )
  }
  const state = await inspectConnection(request, deps)
  return connectionStatus(
    request,
    state,
    state === 'authenticated' || state === 'connected'
      ? 'Native login succeeded. Run a read-only tool in the client to verify service access.'
      : state === 'credential-present'
        ? 'An OAuth credential is present. This does not verify service access. Run a read-only tool in the client.'
        : 'Native login finished, but its status check did not confirm service access. Inspect the client, then run mcp:status.',
  )
}

async function authenticateOpenCodeConnection(
  request: McpConnectionRequest,
  deps: McpConnectionDependencies,
  provider: ReturnType<typeof getMcpProvider>,
): Promise<McpConnectionStatus> {
  let verifiedState: McpConnectionState | undefined
  const result = await (deps.withBrowserAuth ?? withBrowserAuthNavigation)(
    `mcp-${request.provider}-login`,
    async openAuthorization =>
      await deps.run(
        {
          command: deps.command!,
          args: mcpLoginArgs(
            request.client,
            request.serverName ?? provider.serverName,
          ),
        },
        {
          cwd: request.cwd,
          timeoutMs: request.timeoutMs,
          signal: deps.signal,
          authorizationHosts: provider.allowedAuthorizationHosts,
          keepStdinOpen: true,
          terminal: true,
          captureFailureDiagnostics: true,
          openAuthorization,
        },
      ),
    {
      authCommand: 'mcp:auth',
      onOpened: async (task, url) => {
        const origin = new URL(url).origin
        if (!mcpBrowserAuthOriginAllowed(request.provider, origin)) {
          throw new Error('MCP_AUTH_ORIGIN_MISMATCH')
        }
        const deadline = Date.now() + Math.min(request.timeoutMs, 120_000)
        do {
          const authorization = await task.action('mcp.oauth-authorize', {
            expectedOrigin: origin,
            provider: request.provider,
          })
          const challenge = authorization['challenge']
          if (typeof challenge === 'string') {
            if (challenge === 'otp') {
              const otp = await submitBoundOtpOrAttend(task)
              if (otp['challenge'] === 'ambiguity') {
                const help = await task.help(
                  'Complete the visible MCP verification code form in the task window.',
                )
                if (help.outcome !== 'completed') {
                  throw new Error('MCP_AUTH_CHALLENGE_INCOMPLETE')
                }
              }
              await new Promise(resolve =>
                setTimeout(
                  resolve,
                  Math.min(500, Math.max(0, deadline - Date.now())),
                ),
              )
              continue
            }
            const help = await task.help(
              challenge === 'permission-delta'
                ? 'Review the changed MCP permissions in the task window and continue only if they are expected.'
                : `Complete the MCP ${challenge} challenge in the task window.`,
            )
            if (help.outcome !== 'completed') {
              throw new Error('MCP_AUTH_CHALLENGE_INCOMPLETE')
            }
            continue
          }
          if (authorization['state'] === 'authorized') {
            return
          }
          await new Promise(resolve =>
            setTimeout(
              resolve,
              Math.min(500, Math.max(0, deadline - Date.now())),
            ),
          )
        } while (Date.now() < deadline)
        throw new Error('MCP_AUTH_CONSENT_TIMEOUT')
      },
      retainOnFailure: async nativeResult => {
        if (nativeResult.outcome === 'completed' && nativeResult.code === 0) {
          try {
            verifiedState = await inspectConnection(request, deps)
          } catch {
            verifiedState = 'failed'
          }
          return !['authenticated', 'connected', 'credential-present'].includes(
            verifiedState,
          )
        }
        return true
      },
    },
  )
  const stopped = mcpProcessState(result)
  if (stopped) {
    return connectionStatus(
      request,
      stopped,
      `Complete browser consent, then rerun ${connectCommand(request)}. Authentication is not retried automatically.`,
    )
  }
  if (result.code !== 0) {
    const registrationFailure =
      result.diagnostic?.category === 'oauth-registration'
    return connectionStatus(
      request,
      'authentication-required',
      registrationFailure
        ? `The ${request.client} OAuth registration for ${request.serverName ?? provider.serverName} is missing or incompatible. Provision a registration that supports this client, then follow ${provider.setupUrl}.`
        : `Native login failed. Inspect the ${request.client} OAuth setup for ${request.serverName ?? provider.serverName} using ${provider.setupUrl}, then retry with ${connectCommand(request)}.`,
      result.diagnostic,
    )
  }
  const state = verifiedState ?? (await inspectConnection(request, deps))
  return connectionStatus(
    request,
    state,
    state === 'authenticated' || state === 'connected'
      ? 'Native login succeeded. Run a read-only tool in the client to verify service access.'
      : state === 'credential-present'
        ? 'An OAuth credential is present. This does not verify service access. Run a read-only tool in the client.'
        : 'Native login finished, but its status check did not confirm service access. Inspect the client, then run mcp:status.',
  )
}
