#!/usr/bin/env node
/**
 * @file Recover this repo's committed MCP stdio servers when stale processes
 *   block reconnects. The command scopes matching roots by cwd, includes their
 *   captured descendants, records their listen addresses, terminates only those
 *   process identities, and verifies the addresses are released.
 */

import { joinAnd } from '@fleet/lib-stable/arrays/join'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { isMainModule } from '../process/is-main-module.mts'
import { REPO_ROOT } from '../paths.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import { parseCanonicalMcpConfig } from './config.mts'
import { MCP_CONFIG_REL, mcpConfigFilePath } from '../paths/mcp/config.mts'
import {
  collectAncestorPids,
  collectWithDescendants,
  killProcesses,
  readCwds,
  readListenEndpoints,
  readProcessTable,
  verifyReleasedEndpoints,
} from './reset-process.mts'

import type { PortableMcpServers } from './config.mts'
import type { ProcessEntry } from './reset-process.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import type { ScriptResult } from '../process/script-result.mts'

const logger = getScriptLogger()

const GENERIC_RUNNERS = new Set([
  'bash',
  'bun',
  'deno',
  'env',
  'node',
  'npm',
  'npx',
  'pnpm',
  'pnpx',
  'sh',
  'tsx',
  'yarn',
])

const RUNNER_SUBCOMMANDS = new Set(['dlx', 'exec', 'run', 'x'])

export function deriveServerSignatures(
  servers: PortableMcpServers,
  repoRoot: string,
): Map<string, string[]> {
  const signatures = new Map<string, string[]>()
  const entries = Object.entries(servers)
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const { 0: name, 1: server } = entries[i]!
    if (server.kind !== 'stdio') {
      continue
    }
    const tokens = new Set<string>()
    const commandBase = path.basename(server.command)
    if (!GENERIC_RUNNERS.has(commandBase)) {
      tokens.add(commandBase)
    }
    for (let j = 0, argCount = server.args.length; j < argCount; j += 1) {
      const arg = server.args[j]!
      if (arg.startsWith('-') || RUNNER_SUBCOMMANDS.has(arg)) {
        continue
      }
      const normalizedArg = normalizePath(arg)
      tokens.add(normalizedArg)
      if (normalizedArg.includes('/') && !path.isAbsolute(normalizedArg)) {
        tokens.add(path.resolve(repoRoot, normalizedArg))
      }
      if (normalizedArg.endsWith('.sh')) {
        continue
      }
      break
    }
    if (tokens.size > 0) {
      signatures.set(name, [...tokens])
    }
  }
  return signatures
}

export function selectCandidates(
  entries: readonly ProcessEntry[],
  signatures: readonly string[],
  excluded: ReadonlySet<number>,
): ProcessEntry[] {
  return entries.filter(entry => {
    if (excluded.has(entry.pid)) {
      return false
    }
    if (entry.command.includes('mcp/reset')) {
      return false
    }
    return signatures.some(signature => entry.command.includes(signature))
  })
}

function selectRepoScopedProcesses(
  candidates: readonly ProcessEntry[],
  repoRoot: string,
): ProcessEntry[] {
  const cwds = readCwds(candidates.map(candidate => candidate.pid))
  const ours: ProcessEntry[] = []
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const candidate = candidates[i]!
    const cwd = cwds.get(candidate.pid)?.[0]
    if (cwd === repoRoot || cwd?.startsWith(`${repoRoot}${path.sep}`)) {
      ours.push(candidate)
    } else {
      logger.warn(
        `Skipping pid ${candidate.pid} (cwd ${cwd ?? 'unreadable'} is outside this repo): ${candidate.command.slice(0, 100)}`,
      )
    }
  }
  return ours
}

export async function main(): Promise<void | ScriptResult> {
  const args = getScriptArgs()
  const unknown = args.find(arg => arg !== '--dry-run')
  if (unknown !== undefined) {
    throw new Error(
      `Invalid reset argument. Where: mcp:reset. Saw: ${JSON.stringify(unknown)}; wanted --dry-run or no arguments. Fix: run pnpm run mcp:reset --help.`,
    )
  }
  const dryRun = args.includes('--dry-run')
  const servers = parseCanonicalMcpConfig(
    readFileSync(mcpConfigFilePath(REPO_ROOT, MCP_CONFIG_REL), 'utf8'),
  )
  const signaturesByServer = deriveServerSignatures(servers, REPO_ROOT)
  const signatures = [...signaturesByServer.values()].flat()
  logger.info(`Servers: ${joinAnd([...signaturesByServer.keys()]) || '(none)'}`)

  const entries = readProcessTable()
  const excluded = collectAncestorPids(entries, process.pid)
  const candidates = selectCandidates(entries, signatures, excluded)
  const ours = selectRepoScopedProcesses(candidates, REPO_ROOT)

  if (ours.length === 0) {
    logger.success('No stale MCP processes for this repo.')
    return
  }

  const killSet = collectWithDescendants(
    entries,
    new Set(ours.map(entry => entry.pid)),
  )
  const killEntries = entries.filter(entry => killSet.has(entry.pid))
  const endpointsByPid = readListenEndpoints([...killSet])
  const heldEndpoints = [
    ...new Map(
      [...endpointsByPid.values()]
        .flat()
        .map(endpoint => [endpoint.address, endpoint] as const),
    ).values(),
  ]

  const verb = dryRun ? 'Would kill' : 'Killing'
  const displayed = dryRun ? killEntries : ours
  for (let i = 0, { length } = displayed; i < length; i += 1) {
    const entry = displayed[i]!
    logger.info(`${verb} pid ${entry.pid}: ${entry.command.slice(0, 120)}`)
  }
  const descendantCount = killSet.size - ours.length
  if (descendantCount > 0) {
    logger.info(`Including ${descendantCount} descendant process(es).`)
  }

  if (dryRun) {
    return {
      exitCode: 0,
      data: {
        roots: ours.map(entry => entry.pid),
        processes: killEntries.map(entry => entry.pid),
        endpoints: heldEndpoints.map(endpoint => endpoint.address),
      },
    }
  }

  const unkillable = await killProcesses(killEntries)
  if (unkillable.length > 0) {
    throw new Error(
      `Could not kill pid(s) ${joinAnd(unkillable.map(String))}. They remain alive; expected the captured processes to exit. Stop them manually, then retry.`,
    )
  }

  verifyReleasedEndpoints(heldEndpoints)

  logger.success(
    `Killed ${killSet.size} process(es). Reconnect in the client (/mcp in Claude Code).`,
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    "kills this repo's stale .mcp.json stdio server trees and frees their ports",
  help: `Usage: pnpm run mcp:reset [--dry-run] [--json]\n--dry-run lists selected process trees without sending signals.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
