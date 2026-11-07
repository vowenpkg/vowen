import type { McpToolResult } from '../protocol.mts'

export type KeelScriptRunner = (
  script: string,
  args?: string[] | undefined,
) => Promise<McpToolResult>
