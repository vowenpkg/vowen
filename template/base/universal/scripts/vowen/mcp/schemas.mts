#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { KEEL_CACHE_DIR, nodeModulesBinPath, REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import {
  getScriptArgs,
  getScriptLogger,
  scriptStdio,
} from '../process/script-output.mts'
import { parseCanonicalMcpConfig } from './config.mts'
import { envWithNodeOnPath } from './util.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { PortableMcpServers } from './config.mts'

const DEFAULT_SCHEMA_SERVERS = ['keel', 'keel-slack']
const logger = getScriptLogger()

export function selectMcpSchemaTargets(
  servers: PortableMcpServers,
  names: readonly string[],
): string[] {
  const selected = names.length
    ? names
    : DEFAULT_SCHEMA_SERVERS.filter(name => servers[name])
  if (!selected.length) {
    throw new Error(
      'No local MCP schema targets found. Select a configured server by name.',
    )
  }
  return [...new Set(selected)].map(name => {
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(name)) {
      throw new Error(
        `Invalid MCP server name: ${name}. Use a configured alphanumeric name.`,
      )
    }
    const server = servers[name]
    if (!server) {
      throw new Error(
        `Unknown MCP server: ${name}. Select a name from .mcp.json.`,
      )
    }
    if (!names.length && server.kind !== 'stdio') {
      throw new Error(
        `MCP server ${name} is remote. Select it explicitly to read its schemas.`,
      )
    }
    return name
  })
}

export function buildMcpSchemaArgs(
  mode: 'save' | 'check',
  name: string,
  configPath: string,
  snapshot: string,
): string[] {
  return [
    mode === 'save' ? 'introspect' : 'check',
    name,
    '--config',
    configPath,
    '--timeout',
    '10000',
    ...(mode === 'save'
      ? ['--out', snapshot, '--json']
      : ['--against', snapshot]),
  ]
}

export function mcpSchemaSpawnOptions(mode: 'save' | 'check') {
  return {
    __proto__: null,
    cwd: REPO_ROOT,
    env: envWithNodeOnPath(),
    localTimeout: 30_000,
    stdio: scriptStdio(
      mode === 'save' ? ['ignore', 'ignore', 'inherit'] : 'inherit',
    ),
  }
}

export async function main(): Promise<void> {
  const [mode, ...names] = getScriptArgs()
  if (mode !== 'check' && mode !== 'save') {
    throw new Error(
      'Invalid MCP schema command. Use mcp:schemas:save or mcp:schemas:check followed by optional server names.',
    )
  }
  const configPath = path.join(REPO_ROOT, '.mcp.json')
  const servers = parseCanonicalMcpConfig(readFileSync(configPath, 'utf8'))
  const targets = selectMcpSchemaTargets(servers, names)
  const snapshotDir = path.join(KEEL_CACHE_DIR, 'mcp-schemas')
  mkdirSync(snapshotDir, { recursive: true })
  for (const name of targets) {
    const snapshot = path.join(snapshotDir, `${name}.json`)
    if (mode === 'check' && !existsSync(snapshot)) {
      throw new Error(
        `Missing MCP schema snapshot for ${name}. Run pnpm run mcp:schemas:save ${name} first.`,
      )
    }
    await spawn(
      nodeModulesBinPath('mcp-tada'),
      buildMcpSchemaArgs(mode, name, configPath, snapshot),
      mcpSchemaSpawnOptions(mode),
    )
    logger.info(`${name}: MCP schema ${mode} completed`)
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'saves MCP tool schemas locally or compares current schemas with the saved copy',
  help: `Usage: pnpm run mcp:schemas:save [server ...]
       pnpm run mcp:schemas:check [server ...]

save writes JSON snapshots to .cache/vowen/mcp-schemas/<server>.json.
check compares current schemas with those saved snapshots. Neither calls tools.
Snapshots belong to this repository and are not tracked by Git.

Defaults to keel and keel-slack. Browser and remote servers
require explicit names from .mcp.json. Remote servers use their existing access configuration;
these commands do not start login flows. Snapshots stay in the keel cache.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
