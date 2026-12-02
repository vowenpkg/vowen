#!/usr/bin/env node
/**
 * @file Launch the fff MCP server (fast, frecency-ranked file search) from the
 *   vowen rack, proxying stdio through untouched.
 *   WHY A LAUNCHER RATHER THAN `"command": "fff-mcp"`. The binary is racked at
 *   `~/.vowen/_vowen/bin`, which is on the OPERATOR's interactive PATH
 *   and nowhere else. An MCP client spawns its servers with a sanitized
 *   environment, so a bare command name resolves in a terminal and fails under
 *   the client — silently. The server never starts and the tools simply do not
 *   appear, which reads as "the integration is broken" rather than "the binary
 *   was not on the spawn PATH". Diagnosed exactly that way: `fff-mcp` answered
 *   `initialize` and `tools/list` correctly by hand while the `fff` namespace
 *   stayed empty.
 *   The absolute path cannot go in `.mcp.json` directly: its argv does not
 *   expand `$HOME`, the same constraint the playwright launcher documents, and
 *   a literal `/Users/<user>/…` in a synced file is a personal path on a
 *   vowen-shared surface.
 *   `node` is the right entry point because it is already proven to resolve
 *   under the client: the `vowen` server launches that way and
 *   register fine, while the bare-command server did not.
 *   stdio is INHERITED, never piped. MCP is JSON-RPC over stdin/stdout, so the
 *   child must own the real descriptors; piping would add a buffering layer
 *   between the client and the server for no reason and risk truncating a
 *   message at exit.
 */

import { getScriptArgs, scriptStdio } from '../../process/script-output.mts'
import { spawn } from '../../process/child-process.mts'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { isMainModule } from '../../process/is-main-module.mts'
import { installChildTeardown } from '../../process/lifecycle.mts'
import { runMain } from '../../process/main/run.mts'
import { envWithNodeOnPath } from '../util.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

export const FFF_CACHED_FILES = 4096
export const FFF_RUNTIME_WORKERS = 2

export function fffMcpArgs(forwarded: readonly string[]): string[] {
  const separator = forwarded.indexOf('--')
  const options = separator === -1 ? forwarded : forwarded.slice(0, separator)
  const defaults = ['--no-update-check', '--no-warmup'].filter(
    option => !options.includes(option),
  )
  return [...defaults, ...forwarded]
}

export function fffMcpEnv(
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return {
    ...envWithNodeOnPath(env),
    FFF_MAX_CACHED_FILES:
      env['FFF_MAX_CACHED_FILES'] ?? String(FFF_CACHED_FILES),
    TOKIO_WORKER_THREADS:
      env['TOKIO_WORKER_THREADS'] ?? String(FFF_RUNTIME_WORKERS),
  }
}

/**
 * Where the vowen racks the binary. A shim, so the version it points at is the
 * rack's business rather than this file's.
 */
export function rackedFffPath(
  options?: { readonly home?: string | undefined } | undefined,
): string {
  const { home = os.homedir() } = {
    __proto__: null,
    ...options,
  } as { home?: string | undefined }
  return path.join(home, '.vowen', '_vowen', 'bin', 'fff-mcp')
}

/**
 * The command to run: the racked shim when it is there, otherwise the bare
 * name so a machine that racks fff elsewhere still works.
 */
export function resolveFffCommand(
  options?:
    | {
        readonly home?: string | undefined
        readonly exists?: ((p: string) => boolean) | undefined
      }
    | undefined,
): string {
  const { exists = existsSync, home = os.homedir() } = {
    __proto__: null,
    ...options,
  } as {
    home?: string | undefined
    exists?: ((p: string) => boolean) | undefined
  }
  const racked = rackedFffPath({ home })
  return exists(racked) ? racked : 'fff-mcp'
}

export async function main(): Promise<number> {
  const command = resolveFffCommand()
  // Everything after the script's own argv is forwarded, so a client that
  // passes server flags keeps working.
  const forwarded = fffMcpArgs(getScriptArgs())
  try {
    const child = spawn(command, forwarded, {
      env: fffMcpEnv(),
      stdio: scriptStdio('inherit'),
      throws: false,
    })
    const result = await child
    return typeof result.code === 'number' ? result.code : 1
  } catch {
    // The server not starting is the whole failure this file exists to prevent,
    // so it is reported rather than swallowed: a silent exit is what made the
    // original breakage look like a client bug.
    process.stderr.write(
      `mcp/fff: could not start the fff MCP server.\n` +
        `  Where: ${command}\n` +
        `  Saw:   the command did not run; wanted an MCP server on stdio.\n` +
        `  Fix:   rack it with the vowen external-tools installer, or put ` +
        `fff-mcp on PATH.\n`,
    )
    return 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'launch the fff MCP server from the vowen rack, proxying stdio to the client',
  help: 'Usage: node .vowen/scripts/mcp/fff/run.mts [server flags…]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  installChildTeardown()
  runMain(() => main(), SCRIPT_META)
}
