#!/usr/bin/env node
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { BIN_DIR, resolveReal } from '../lib/bootstrap-common.mts'
import {
  PURL_GUARD_SHIM_COMMANDS,
  posixPurlGuardShimLines,
  purlGuardBinaryPath,
  purlGuardSentinel,
  windowsPurlGuardShimLines,
} from '../../../../packages/vowen-purl-guard/shims.mts'
import { installActionPurlGuardBinary } from '../../../../packages/vowen-purl-guard/action/setup.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'

export const meta: ScriptMeta = {
  describe: 'Install vowen-purl-guard (vpg) shims into ~/.vowen/bin.',
  help: 'Usage: node .vowen/scripts/setup/vpg/shims.mts [--install-runtime-only] [--json]',
  json: 'result',
  intents: ['install vpg shims', 'setup vowen purl guard shims'],
}

export {
  PURL_GUARD_SHIM_COMMANDS,
  posixPurlGuardShimLines,
  purlGuardBinaryPath,
  purlGuardSentinel,
  windowsPurlGuardShimLines,
}

const DEFAULT_RUNTIME_ROOT = path.join(
  process.env.HOME ?? process.env.USERPROFILE ?? '',
  '.vowen',
  '_vowen',
)
export interface PurlGuardRuntimeOptions {
  readonly runtimeRoot?: string
  readonly platform?: NodeJS.Platform
  readonly architecture?: string
  readonly glibc?: boolean
  readonly windows?: boolean
  readonly fetch?: typeof fetch
}

export async function installPurlGuardRuntime(
  options: PurlGuardRuntimeOptions = {},
): Promise<string> {
  const windows = options.windows ?? process.platform === 'win32'
  const platform = options.platform ?? (windows ? 'win32' : process.platform)
  const runtimeRoot = options.runtimeRoot ?? DEFAULT_RUNTIME_ROOT
  const destination = purlGuardBinaryPath(runtimeRoot, windows)
  await installActionPurlGuardBinary({
    destination,
    platform,
    architecture: options.architecture ?? process.arch,
    glibc:
      options.glibc ??
      Boolean(process.report?.getReport().header.glibcVersionRuntime),
    fetch: options.fetch,
  })
  return destination
}

export async function writePurlGuardShims(
  options: {
    readonly binDir?: string
    readonly runtimeRoot?: string
    readonly commands?: readonly string[]
    readonly resolve?: (command: string) => string
    readonly windows?: boolean
    readonly platform?: NodeJS.Platform
    readonly architecture?: string
    readonly glibc?: boolean
    readonly fetch?: typeof fetch
  } = {},
): Promise<readonly string[]> {
  const binDir = options.binDir ?? BIN_DIR
  const runtimeRoot = options.runtimeRoot ?? path.dirname(binDir)
  const commands = options.commands ?? PURL_GUARD_SHIM_COMMANDS
  const windows = options.windows ?? process.platform === 'win32'
  const resolve = options.resolve ?? resolveReal
  const proxy = purlGuardBinaryPath(runtimeRoot, windows)
  await mkdir(binDir, { recursive: true, mode: 0o700 })
  const written: string[] = []
  for (const command of commands) {
    const real = resolve(command)
    const filename = path.join(binDir, windows ? `${command}.cmd` : command)
    const lines = real
      ? windows
        ? windowsPurlGuardShimLines(command, real, proxy)
        : posixPurlGuardShimLines(command, real, proxy)
      : windows
        ? [
            '@echo off',
            `echo Vowen PURL Guard: ${command} is not installed. 1>&2`,
            'exit /b 127',
          ]
        : [
            '#!/bin/bash',
            'echo "Vowen PURL Guard: package manager is not installed." >&2',
            'exit 127',
          ]
    await writeFile(filename, `${lines.join(windows ? '\r\n' : '\n')}\n`, {
      mode: 0o700,
    })
    if (!windows) await chmod(filename, 0o755)
    written.push(filename)
  }
  return written
}

export async function setupPurlGuardShims(
  options: {
    readonly runtimeRoot?: string
    readonly binDir?: string
    readonly resolve?: (command: string) => string
    readonly windows?: boolean
    readonly platform?: NodeJS.Platform
    readonly architecture?: string
    readonly glibc?: boolean
    readonly fetch?: typeof fetch
  } = {},
): Promise<readonly string[]> {
  const runtimeRoot =
    options.runtimeRoot ?? path.dirname(options.binDir ?? BIN_DIR)
  const windows = options.windows ?? process.platform === 'win32'
  await installPurlGuardRuntime({ ...options, runtimeRoot, windows })
  return await writePurlGuardShims({ ...options, runtimeRoot })
}

export function argumentValue(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  const value = index < 0 ? undefined : process.argv[index + 1]
  return value && !value.startsWith('--') ? value : undefined
}

if (isMainModule(import.meta.url)) {
  runMain(async () => {
    try {
      if (process.argv.includes('--install-runtime-only')) {
        await installPurlGuardRuntime({
          runtimeRoot: argumentValue('--runtime-root'),
          platform: argumentValue('--platform') as NodeJS.Platform | undefined,
          architecture: argumentValue('--architecture'),
          glibc:
            argumentValue('--glibc') === undefined
              ? undefined
              : argumentValue('--glibc') === 'true',
          windows:
            argumentValue('--windows') === undefined
              ? undefined
              : argumentValue('--windows') === 'true',
        })
      } else {
        await setupPurlGuardShims()
      }
      return 0
    } catch (error) {
      throw new Error(
        `Vowen PURL Guard setup failed: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
  }, meta)
}
