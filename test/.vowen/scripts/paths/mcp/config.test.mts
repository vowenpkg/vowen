import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import {
  CODEX_MCP_CONFIG_REL,
  CODEX_MCP_HOOKS_REL,
  MCP_CONFIG_REL,
  OPENCODE_MCP_ADAPTER_REL,
  canonicalMcpConfigPath,
  mcpConfigFilePath,
} from '../../../../../.vowen/scripts/paths/mcp/config.mts'

test('exports MCP relative config path constants and joins paths', () => {
  assert.equal(MCP_CONFIG_REL, '.mcp.json')
  assert.equal(CODEX_MCP_CONFIG_REL, '.codex/config.toml')
  assert.equal(CODEX_MCP_HOOKS_REL, '.codex/hooks.json')
  assert.equal(OPENCODE_MCP_ADAPTER_REL, 'opencode.json')

  assert.equal(
    mcpConfigFilePath('/tmp/repo', CODEX_MCP_CONFIG_REL),
    path.join('/tmp/repo', '.codex/config.toml'),
  )
})

test('canonicalMcpConfigPath prefers template config when present and falls back to repo root', t => {
  const repoRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-config-'))
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }))

  assert.equal(
    canonicalMcpConfigPath(repoRoot),
    path.join(repoRoot, '.mcp.json'),
  )

  const templateDir = path.join(repoRoot, 'template', 'base', 'universal')
  mkdirSync(templateDir, { recursive: true })
  const templateConfig = path.join(templateDir, '.mcp.json')
  writeFileSync(templateConfig, '{}\n')

  assert.equal(canonicalMcpConfigPath(repoRoot), templateConfig)
})
