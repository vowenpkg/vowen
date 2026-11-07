/**
 * @file Write adapters from the keel-canonical Claude `.mcp.json` shape to
 *   project-local Codex and OpenCode configs.
 *   Credentials never belong in the canonical or generated project files; each
 *   client owns OAuth state in its user data directory.
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { isMainModule } from '../process/is-main-module.mts'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'
import { writeScriptStdout } from '../process/script-output.mts'
import { renderCodexHooksConfig } from '../setup/codex/run.mts'
export { renderCodexHooksConfig } from '../setup/codex/run.mts'
import {
  canonicalMcpConfigPath,
  CODEX_MCP_CONFIG_REL,
  CODEX_MCP_HOOKS_REL,
  mcpConfigFilePath,
  OPENCODE_MCP_ADAPTER_REL,
} from '../paths/mcp/config.mts'
import {
  createOpenCodeMcpConfig,
  formatOpenCodeMcpConfig,
  parseCanonicalMcpConfig,
  renderCodexMcpConfig,
} from './config/util.mts'
import type { PortableMcpServers } from './config/util.mts'

export {
  parseCanonicalMcpConfig,
  renderCodexMcpConfig,
  renderOpenCodeMcpConfig,
} from './config/util.mts'
export type { PortableMcpServer, PortableMcpServers } from './config/util.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { McpConfigRelativePath } from '../paths/mcp/config.mts'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

function main(): void {
  writeMcpClientConfigs(REPO_ROOT)
  writeScriptStdout('Generated .codex/config.toml and opencode.json.\n')
}

export function readCanonicalMcpConfig(repoRoot: string): PortableMcpServers {
  return parseCanonicalMcpConfig(
    readFileSync(canonicalMcpConfigPath(repoRoot), 'utf8'),
  )
}

// The Codex project adapters. Generated-untracked, like every MCP adapter the
// keel emits: setup-generated per-repo + gitignored, never a tracked cascade
// file. `opencode.json` is
// written the same way, from the same `.mcp.json` authority — it is a
// projection, not a source. Single authority: `writeCodexAdapters` iterates
// this, `findMcpClientConfigIssues` reads it for the drift check, and the
// `ai-adapters-are-generated` gate asserts every entry is gitignored. Keep
// in lock-step with the `/.codex/` gitignore entry
// (scripts/repo/commit-cascade/checks/gitignore-keel-block.mts). See
// docs/vowen/agents.md/release-vs-cascade.md.
export interface CodexAdapter {
  readonly path: McpConfigRelativePath
  readonly render: (servers: PortableMcpServers) => string
}

export const CODEX_ADAPTERS: readonly CodexAdapter[] = [
  { path: CODEX_MCP_CONFIG_REL, render: renderCodexMcpConfig },
  { path: CODEX_MCP_HOOKS_REL, render: () => renderCodexHooksConfig() },
]

export const CODEX_ADAPTER_PATHS: readonly string[] = CODEX_ADAPTERS.map(
  adapter => adapter.path,
)

/**
 * Write the Codex project adapters into `repoRoot`'s LIVE tree. Generated-
 * untracked, gitignored, regenerated at setup — so they land at the repo root,
 * never `template/base/universal`, they are not a cascade source, and never
 * committed.
 */
export function writeCodexAdapters(
  repoRoot: string,
  servers: PortableMcpServers,
): void {
  for (let i = 0, { length } = CODEX_ADAPTERS; i < length; i += 1) {
    const adapter = CODEX_ADAPTERS[i]!
    const dest = mcpConfigFilePath(repoRoot, adapter.path)
    mkdirSync(path.dirname(dest), { recursive: true })
    writeGeneratedConfigIfChanged(dest, adapter.render(servers))
  }
}

export function writeCodexHookConfig(repoRoot: string): void {
  const dest = mcpConfigFilePath(repoRoot, CODEX_MCP_HOOKS_REL)
  mkdirSync(path.dirname(dest), { recursive: true })
  writeThroughMirrorLock(dest, renderCodexHooksConfig())
}

function writeGeneratedConfigIfChanged(dest: string, content: string): void {
  if (existsSync(dest) && readFileSync(dest, 'utf8') === content) {
    return
  }
  writeThroughMirrorLock(dest, content)
}

/**
 * Regenerate the project MCP adapters from `.mcp.json`.
 *
 * The SOURCE is read from `configRoot` — `template/base/universal` in the
 * keel, the repo root in a member — because that is where the canonical
 * `.mcp.json` lives. Every OUTPUT lands in the repo-root LIVE tree,
 * generated-untracked and gitignored.
 *
 * `opencode.json` lands at the repo root, never beside its source in
 * `template/base/universal`: a generated per-repo alias inside the cascade
 * source makes the keel carry a copy no member wants, and leaves a fresh
 * clone with none at the root, where the harness actually reads it.
 */
export function writeMcpClientConfigs(repoRoot: string): void {
  const servers = readCanonicalMcpConfig(repoRoot)
  writeCodexAdapters(repoRoot, servers)
  const configPath = mcpConfigFilePath(repoRoot, OPENCODE_MCP_ADAPTER_REL)
  const existing: unknown = existsSync(configPath)
    ? JSON.parse(readFileSync(configPath, 'utf8'))
    : {}
  if (!isPlainObject(existing)) {
    throw new TypeError(
      'Cannot update opencode.json: expected an object. Fix the existing config before regenerating MCP servers.',
    )
  }
  if (Object.hasOwn(existing, 'mcp') && !isPlainObject(existing['mcp'])) {
    throw new TypeError(
      `OpenCode MCP settings are invalid. Where: ${configPath}. Saw: a non-object mcp member; wanted an object. Fix: replace mcp with an object before regenerating MCP servers.`,
    )
  }
  const generated = createOpenCodeMcpConfig(servers)
  writeGeneratedConfigIfChanged(
    configPath,
    formatOpenCodeMcpConfig(
      {
        ...generated,
        ...existing,
        mcp: generated.mcp,
      },
      servers,
    ),
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'regenerates the Codex and OpenCode MCP client configs from the canonical .mcp.json',
  help: 'Usage: pnpm run gen:mcp:config\nRegenerates .codex/config.toml and opencode.json from .mcp.json.',
  json: 'result',
}

if (
  path.basename(fileURLToPath(import.meta.url)) === 'config.mts' &&
  isMainModule(import.meta.url)
) {
  runMain(() => main(), SCRIPT_META)
}
