import type { McpToolResult } from '../protocol.mts'

export type VowenScriptRunner = (
  script: string,
  args?: string[] | undefined,
) => Promise<McpToolResult>
