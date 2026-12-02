/**
 * @file Canonical MCP configuration and generated native client paths.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { sharedTemplateBasePath } from '../util.mts'

export const MCP_CONFIG_REL = '.mcp.json'
export const CODEX_MCP_CONFIG_REL = '.codex/config.toml'
export const CODEX_MCP_HOOKS_REL = '.codex/hooks.json'
export const OPENCODE_MCP_ADAPTER_REL = 'opencode.json'

export type McpConfigRelativePath =
  | typeof MCP_CONFIG_REL
  | typeof CODEX_MCP_CONFIG_REL
  | typeof CODEX_MCP_HOOKS_REL
  | typeof OPENCODE_MCP_ADAPTER_REL

export function mcpConfigFilePath(
  root: string,
  relative: McpConfigRelativePath,
): string {
  return path.join(root, relative)
}

export function canonicalMcpConfigPath(repoRoot: string): string {
  const template = mcpConfigFilePath(
    sharedTemplateBasePath(repoRoot),
    MCP_CONFIG_REL,
  )
  return existsSync(template)
    ? template
    : mcpConfigFilePath(repoRoot, MCP_CONFIG_REL)
}
