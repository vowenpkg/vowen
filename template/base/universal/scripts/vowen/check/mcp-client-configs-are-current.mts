#!/usr/bin/env node
import { getScriptLogger } from '../process/script-output.mts'
/**
 * @file Fail-closed parity gate for MCP client adapters. `.mcp.json` is the
 *   single committed authority; `.codex/config.toml` and `opencode.json` are
 *   generated projections and may never carry credentials.
 */

import { existsSync, readFileSync } from 'node:fs'
import process from 'node:process'
import { isDeepStrictEqual } from 'node:util'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import { debugNs } from '@fleet/lib-stable/debug/output'

import { isMainModule } from '../process/is-main-module.mts'
import {
  CODEX_ADAPTERS,
  parseCanonicalMcpConfig,
  renderOpenCodeMcpConfig,
} from '../mcp/config.mts'
import type { PortableMcpServers } from '../mcp/config.mts'
import { MCP_RECOMMENDATIONS } from '../mcp/recommendations.mts'
import { REPO_ROOT } from '../paths.mts'
import { runMain } from '../process/main/run.mts'
import {
  canonicalMcpConfigPath,
  mcpConfigFilePath,
  OPENCODE_MCP_ADAPTER_REL,
} from '../paths/mcp/config.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export function main(): void {
  const issues = findMcpClientConfigIssues(REPO_ROOT)
  if (issues.length === 0) {
    debugNs(
      'keel:check',
      '[mcp-client-configs-are-current] Codex and OpenCode configs match .mcp.json.',
    )
    return
  }
  logger.fail(
    [
      '[mcp-client-configs-are-current] generated MCP client config drift:',
      ...issues.map(issue => `  - ${issue}`),
      'Fix: run `pnpm run gen:mcp:config` to regenerate Codex and OpenCode configs. Edit `.mcp.json` only to change canonical servers.',
    ].join('\n'),
  )
  process.exitCode = 1
}

/**
 * Return every missing, invalid, or stale committed MCP surface.
 */
export function findMcpClientConfigIssues(repoRoot: string): string[] {
  const canonicalPath = canonicalMcpConfigPath(repoRoot)
  if (!existsSync(canonicalPath)) {
    return ['.mcp.json is missing.']
  }

  let servers: PortableMcpServers
  try {
    servers = parseCanonicalMcpConfig(readFileSync(canonicalPath, 'utf8'))
  } catch (error) {
    return [`.mcp.json is invalid: ${errorMessage(error)}`]
  }

  const issues: string[] = []
  for (const recommendation of MCP_RECOMMENDATIONS) {
    for (const serverName of recommendation.serverNames) {
      if (!servers[serverName]) {
        issues.push(
          `${serverName} is recommended by Keel MCP but missing from .mcp.json.`,
        )
      }
    }
  }
  // `.codex/*` is generated-untracked (repo-root LIVE tree, gitignored,
  // regenerated at setup — never committed). An ABSENT root copy is fine (setup
  // recreates it); a PRESENT-but-stale copy is flagged so a hand-edit is caught.
  // Iterates the CODEX_ADAPTERS authority so the render logic lives in one place.
  for (let i = 0, { length } = CODEX_ADAPTERS; i < length; i += 1) {
    const adapter = CODEX_ADAPTERS[i]!
    const filePath = mcpConfigFilePath(repoRoot, adapter.path)
    if (
      existsSync(filePath) &&
      readFileSync(filePath, 'utf8') !== adapter.render(servers)
    ) {
      issues.push(`${adapter.path} is drifted from .mcp.json.`)
    }
  }
  // `opencode.json` is generated-untracked
  // projections, same contract as `.codex/*`: regenerated at setup:mcp and
  // built into the release bundle by make-publish-bundle. An ABSENT copy is
  // fine, setup recreates it; a PRESENT-but-stale copy is flagged so a
  // hand-edit is caught.
  const openCodePath = mcpConfigFilePath(repoRoot, OPENCODE_MCP_ADAPTER_REL)
  if (existsSync(openCodePath)) {
    let matches = false
    try {
      const actual = JSON.parse(readFileSync(openCodePath, 'utf8'))
      const expected = JSON.parse(renderOpenCodeMcpConfig(servers))
      matches = isDeepStrictEqual(actual?.mcp, expected.mcp)
    } catch {
      // Malformed JSON is drift; preserve it for the operator to repair.
    }
    if (!matches) {
      issues.push('opencode.json is drifted from .mcp.json.')
    }
  }
  return issues
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks generated MCP client configs (Codex and OpenCode) match the canonical .mcp.json',
  help: 'Usage: node scripts/vowen/check/mcp-client-configs-are-current.mts',
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
