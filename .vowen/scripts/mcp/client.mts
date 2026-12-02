import { MCP_CLIENTS } from './providers.mts'
import type { McpClient } from './providers.mts'

export function resolveMcpClientIdentity(
  env: Readonly<Record<string, string | undefined>>,
  clientInfo?: Readonly<Record<string, unknown>> | undefined,
): McpClient | undefined {
  const explicit = env['VOWEN_MCP_CLIENT']
  const explicitClient =
    explicit === undefined
      ? undefined
      : MCP_CLIENTS.find(client => client === explicit)
  if (explicit !== undefined && explicitClient === undefined) {
    throw new Error(
      `Invalid MCP client identity. Where: VOWEN_MCP_CLIENT. Saw ${JSON.stringify(explicit)}; wanted ${MCP_CLIENTS.join(', ')}. Fix: set one supported client identity.`,
    )
  }
  const detected = detectedMcpClients(env, clientInfo)
  if (explicitClient !== undefined) {
    if ([...detected].some(client => client !== explicitClient)) {
      throw new Error(
        'MCP client identity conflict. Where: configured and detected identity. Saw different clients; wanted one client. Fix: make VOWEN_MCP_CLIENT agree with the active MCP client.',
      )
    }
    return explicitClient
  }
  if (detected.size > 1) {
    throw new Error(
      'MCP client detection failed. Where: active harness environment. Saw multiple clients; wanted one client. Fix: run the MCP server from the intended client session.',
    )
  }
  return detected.values().next().value
}

function detectedMcpClients(
  env: Readonly<Record<string, string | undefined>>,
  clientInfo?: Readonly<Record<string, unknown>> | undefined,
): Set<McpClient> {
  const detected = new Set<McpClient>()
  if (env['CODEX_THREAD_ID'] || env['CODEX_INTERNAL_ORIGINATOR']) {
    detected.add('codex')
  }
  if (env['CLAUDECODE'] === '1' || env['CLAUDE_CODE_ENTRYPOINT']) {
    detected.add('claude')
  }
  if (
    env['OPENCODE_CONFIG'] ||
    env['OPENCODE_CONFIG_CONTENT'] ||
    env['OPENCODE_CONFIG_DIR']
  ) {
    detected.add('opencode')
  }
  if (clientInfo) {
    const name = clientInfo['name']
    if (typeof name === 'string') {
      const normalized = name.toLowerCase().replaceAll(/[^a-z0-9]/g, '')
      if (['claude', 'claudecode'].includes(normalized)) {
        detected.add('claude')
      }
      if (['codex', 'openaicodex'].includes(normalized)) {
        detected.add('codex')
      }
      if (['opencode', 'opencodecli'].includes(normalized)) {
        detected.add('opencode')
      }
    }
  }
  return detected
}
