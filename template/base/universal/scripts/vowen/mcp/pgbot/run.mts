#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import process from 'node:process'

import {
  getEnvValue,
  safeProcessEnv,
} from '@fleet/lib-stable/env/rewire'
import { Logger } from '@fleet/lib-stable/logger'
import { getFleetRackToolDir as getKeelRackToolDir } from '@fleet/lib-stable/paths/socket'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { getScriptArgs, scriptStdio } from '../../process/script-output.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

export interface PgbotPin {
  readonly binaryName: string
  readonly version: string
}

export interface PgbotExternalToolsPathOptions {
  readonly metaUrl?: string | undefined
}

export interface PgbotExecutableNameOptions {
  readonly binaryName?: string | undefined
  readonly platform?: NodeJS.Platform | string | undefined
}

export interface ParsePgbotPinOptions {
  readonly manifestPath?: string | undefined
}

export interface PgbotLaunchResult {
  readonly code?: number | null | undefined
  readonly signal?: NodeJS.Signals | string | null | undefined
}

export type PgbotSpawn = (
  command: string,
  args: readonly string[],
  options: {
    readonly env: Record<string, string | undefined>
    readonly stdio: ReturnType<typeof scriptStdio>
    readonly throws: false
  },
) => Promise<PgbotLaunchResult>

function pgbotLogger(): Logger {
  return new Logger({ stdout: process.stderr, stderr: process.stderr })
}

export const PGBOT_TOOL = 'pgbot'

export function pgbotExternalToolsPath(
  options?: PgbotExternalToolsPathOptions | undefined,
): string {
  const opts = { __proto__: null, ...options } as PgbotExternalToolsPathOptions
  const metaUrl = opts.metaUrl ?? import.meta.url
  return fileURLToPath(new URL('../../setup/external-tools.json', metaUrl))
}

export function pgbotExecutableName(
  options?: PgbotExecutableNameOptions | undefined,
): string {
  const opts = { __proto__: null, ...options } as PgbotExecutableNameOptions
  const platform = opts.platform ?? process.platform
  const binaryName = opts.binaryName ?? PGBOT_TOOL
  return platform === 'win32' ? `${binaryName}.exe` : binaryName
}

export function parsePgbotPin(
  text: string,
  options?: ParsePgbotPinOptions | undefined,
): PgbotPin {
  const opts = { __proto__: null, ...options } as ParsePgbotPinOptions
  const manifestPath = opts.manifestPath ?? 'external-tools.json'
  const parsed = JSON.parse(text) as {
    tools?:
      | {
          pgbot?:
            | {
                binaryName?: unknown | undefined
                version?: unknown | undefined
              }
            | undefined
        }
      | undefined
  }
  const pgbot = parsed.tools?.pgbot
  const version = pgbot?.version
  const binaryName = pgbot?.binaryName
  if (
    typeof version !== 'string' ||
    version.length === 0 ||
    typeof binaryName !== 'string' ||
    binaryName.length === 0
  ) {
    throw new Error(
      `pgbot external tool pin is incomplete.\n` +
        `  Where: ${manifestPath} tools.pgbot.\n` +
        '  Saw: missing version or binaryName; wanted strings.\n' +
        '  Fix: add the pgbot pin to setup/external-tools.json.\n',
    )
  }
  return { binaryName, version } satisfies PgbotPin
}

export function readPgbotPin(
  options?:
    | {
        readonly manifestPath?: string | undefined
        readonly readFile?:
          | ((filePath: string, encoding: 'utf8') => string)
          | undefined
      }
    | undefined,
): PgbotPin {
  const opts = { __proto__: null, ...options }
  const manifestPath = opts.manifestPath ?? pgbotExternalToolsPath()
  const readFile = opts.readFile ?? readFileSync
  return parsePgbotPin(readFile(manifestPath, 'utf8'), { manifestPath })
}

export function resolvePgbotExecutable(
  options?:
    | {
        readonly exists?: ((filePath: string) => boolean) | undefined
        readonly platform?: NodeJS.Platform | string | undefined
        readonly pin?: PgbotPin | undefined
        readonly rackToolDir?:
          | ((options: { tool: string; version: string }) => string)
          | undefined
      }
    | undefined,
): string | undefined {
  const opts = { __proto__: null, ...options }
  const pin = opts.pin ?? readPgbotPin()
  const rackToolDir = opts.rackToolDir ?? getKeelRackToolDir
  const platform = opts.platform ?? process.platform
  const exists = opts.exists ?? existsSync
  const executable = path.join(
    rackToolDir({ tool: PGBOT_TOOL, version: pin.version }),
    pgbotExecutableName({ binaryName: pin.binaryName, platform }),
  )
  return exists(executable) ? executable : undefined
}

export function pgbotChildEnv(
  options?:
    | {
        readonly baseEnv?: Record<string, string | undefined> | undefined
        readonly getEnv?: ((key: string) => string | undefined) | undefined
      }
    | undefined,
): Record<string, string | undefined> {
  const opts = { __proto__: null, ...options }
  const env = { ...(opts.baseEnv ?? safeProcessEnv()) }
  const readEnv = opts.getEnv ?? getEnvValue
  const postgresUrl = readEnv('POSTGRES_URL')
  const databaseUrl = readEnv('DATABASE_URL')
  if (postgresUrl !== undefined) {
    env['DATABASE_URL'] = postgresUrl
  } else if (databaseUrl !== undefined) {
    env['DATABASE_URL'] = databaseUrl
  }
  return env
}

export async function launchPgbotMcp(
  options?:
    | {
        readonly env?: Record<string, string | undefined> | undefined
        readonly executable?: string | undefined
        readonly resolveExecutable?: (() => string | undefined) | undefined
        readonly spawnPgbot?: PgbotSpawn | undefined
      }
    | undefined,
): Promise<number> {
  const opts = { __proto__: null, ...options }
  const resolveExecutable = opts.resolveExecutable ?? resolvePgbotExecutable
  const executable = opts.executable ?? resolveExecutable()
  if (!executable) {
    pgbotLogger().error(
      'mcp/pgbot: pgbot is not installed.\n' +
        '  Where: keel rack pgbot pin.\n' +
        '  Saw: missing binary; wanted pgbot installed by setup.\n' +
        '  Fix: run pnpm run setup:pgbot.\n',
    )
    return 1
  }
  try {
    const result = await (opts.spawnPgbot ?? (spawn as PgbotSpawn))(
      executable,
      ['mcp'],
      {
        env: opts.env ?? pgbotChildEnv(),
        stdio: scriptStdio('inherit'),
        throws: false,
      },
    )
    if (typeof result.code === 'number') {
      return result.code
    }
    if (result.signal) {
      pgbotLogger().error(
        'mcp/pgbot: pgbot MCP server stopped by a signal.\n' +
          `  Where: ${executable}\n` +
          `  Saw: signal ${result.signal}; wanted a normal exit.\n` +
          '  Fix: run pnpm run setup:pgbot, then retry the MCP client.\n',
      )
      return 1
    }
    return 0
  } catch {
    pgbotLogger().error(
      'mcp/pgbot: could not start the pgbot MCP server.\n' +
        `  Where: ${executable}\n` +
        '  Saw: launch failed; wanted an MCP server on stdio.\n' +
        '  Fix: run pnpm run setup:pgbot.\n',
    )
    return 1
  }
}

export async function main(
  options?: { readonly argv?: readonly string[] | undefined } | undefined,
): Promise<number> {
  const opts = { __proto__: null, ...options }
  const argv = [...(opts.argv ?? getScriptArgs())]
  if (argv.length > 0) {
    pgbotLogger().error(
      'mcp/pgbot: unsupported server flag.\n' +
        '  Where: launcher argv.\n' +
        '  Saw: an extra argument; wanted no launcher flags.\n' +
        '  Fix: remove the flag from the MCP server config.\n',
    )
    return 2
  }
  return launchPgbotMcp()
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'launches the opt-in pgbot MCP server from the keel rack on stdio',
  help: 'Usage: node scripts/vowen/mcp/pgbot/run.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
