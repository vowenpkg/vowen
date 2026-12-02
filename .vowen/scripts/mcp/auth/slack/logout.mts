import { getScriptLogger } from '../../../process/script-output.mts'
import { runMcpCommand } from '../../connection/process.mts'

export async function signOutOfSlack(
  client: string,
  command: string,
  cwd: string,
  timeoutMs: number,
): Promise<number> {
  const result = await runMcpCommand(
    { command, args: ['mcp', 'logout', 'feet-slack'] },
    { cwd, timeoutMs },
  )
  if (result.outcome !== 'completed' || result.code !== 0) {
    getScriptLogger().fail(
      `Slack logout failed through ${client}. Run \`pnpm mcp slack\` to inspect the native connection.`,
    )
    return result.code && result.code > 0 ? result.code : 1
  }
  getScriptLogger().log(`Logged out of hosted Slack MCP in ${client}.`)
  return 0
}
