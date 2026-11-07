#!/usr/bin/env node

import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'

import { whichSync } from '@fleet/lib-stable/exe/path/which'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { installChildTeardown } from '../../process/lifecycle.mts'
import { runMain } from '../../process/main/run.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import type { ScriptResult } from '../../process/script-result.mts'

export const ONE_PASSWORD_MCP_APP =
  '/Applications/1Password.app/Contents/MacOS/onepassword-mcp'

function defaultOnePasswordCandidates(): string[] {
  const found = whichSync('1password-mcp', { nothrow: true })
  return [
    ...(process.platform === 'darwin' ? [ONE_PASSWORD_MCP_APP] : []),
    ...(typeof found === 'string' ? [found] : []),
  ]
}

export function resolveOnePasswordMcp(
  options: {
    root?: string | undefined
    candidates?: readonly string[] | undefined
  } = {},
): string | undefined {
  const root = realpathSync(options.root ?? REPO_ROOT)
  const candidates = options.candidates ?? defaultOnePasswordCandidates()
  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate)) {
      continue
    }
    try {
      const command = realpathSync(candidate)
      const relative = normalizePath(path.relative(root, command))
      if (
        relative === '' ||
        (!relative.startsWith('../') && !path.isAbsolute(relative)) ||
        !statSync(command).isFile()
      ) {
        continue
      }
      accessSync(command, constants.X_OK)
      return command
    } catch {
      continue
    }
  }
  return undefined
}

export async function launchOnePasswordMcp(command: string): Promise<number> {
  const result = await spawn(command, [], {
    shell: false,
    stdio: 'inherit',
    throws: false,
  })
  return typeof result.code === 'number' ? result.code : 1
}

export interface OnePasswordMcpDependencies {
  resolve(): string | undefined
  launch(command: string): Promise<number>
}

export async function main(
  options: {
    args?: readonly string[] | undefined
    dependencies?: OnePasswordMcpDependencies | undefined
  } = {},
): Promise<ScriptResult> {
  const args = options.args ?? process.argv.slice(2)
  const dependencies = options.dependencies ?? {
    resolve: resolveOnePasswordMcp,
    launch: launchOnePasswordMcp,
  }
  const { values } = parseArgs({
    args: [...args],
    options: {
      json: { type: 'boolean' },
      status: { type: 'boolean' },
    },
  })
  const command = dependencies.resolve()
  const data = {
    available: command !== undefined,
    authentication: 'unchecked',
    command,
  }
  if (!command) {
    throw new Error(
      '1Password MCP is unavailable. Where: the installed desktop app or PATH.\n' +
        'Saw: no executable outside this repository; wanted the official local MCP server.\n' +
        'Fix: install 1Password, enable its local MCP server and MCP client integration, then restart your client.',
    )
  }
  if (values.json || values.status) {
    return { exitCode: 0, data }
  }
  return { exitCode: await dependencies.launch(command) }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'Launch the installed 1Password Environments MCP server.',
  help: 'Usage: pnpm run mcp:1password [--status] [--json]\nStatus and JSON check installation only. Normal execution passes MCP directly to the desktop app. Enable Settings > Labs > MCP Server and Settings > Developer > Integrate with MCP clients. Approve access in 1Password. Secret values remain in 1Password; vault-item import uses setup:ci:local.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  installChildTeardown()
  runMain(() => main(), SCRIPT_META)
}
