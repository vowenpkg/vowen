import process from 'node:process'

import { spawn } from '@fleet/lib-stable/process/spawn/child'
import type {
  PromiseSpawnResult,
  SpawnOptions,
} from '@fleet/lib-stable/process/spawn/types'

export type McpAuthorizationUrlSpawn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions & { stdio: 'ignore'; stdioString?: true | undefined },
) => PromiseSpawnResult<string>

export interface UrlOpenerDependencies {
  platform?: NodeJS.Platform | undefined
  spawn?: McpAuthorizationUrlSpawn | undefined
}

async function launchUrl(
  command: string,
  args: readonly string[],
  launch: McpAuthorizationUrlSpawn,
): Promise<void> {
  let result: Awaited<PromiseSpawnResult<string>>
  try {
    result = await launch(command, args, {
      stdio: 'ignore',
      timeout: 10_000,
      throws: false,
      windowsHide: true,
    })
  } catch (error) {
    throw new Error(`URL opener could not start (${safeErrorCode(error)}).`)
  }
  if (result.signal !== null) {
    throw new Error(`URL opener received signal ${result.signal}`)
  }
  if (result.code !== 0) {
    throw new Error(
      `URL opener exited with ${typeof result.code === 'number' && Number.isSafeInteger(result.code) ? result.code : 'unknown'}`,
    )
  }
}

function safeErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code
    if (typeof code === 'string' && /^[A-Z0-9_]+$/u.test(code)) {
      return code
    }
  }
  return 'unknown error'
}

function safeLaunchFailure(error: unknown): string {
  if (!(error instanceof Error)) {
    return 'unknown launch error'
  }
  // Keep only the bounded numeric exit code or the explicit unknown sentinel.
  if (/^URL opener exited with (?:-?\d+|unknown)$/u.test(error.message)) {
    return error.message
  }
  if (/^URL opener received signal [A-Z0-9_]+$/u.test(error.message)) {
    return error.message
  }
  const code = error.message.match(
    /^URL opener could not start \(([A-Z0-9_]+)\)\.$/u,
  )
  return code
    ? `URL opener could not start (${code[1]})`
    : 'unknown launch error'
}

export async function openMcpAuthorizationUrl(
  url: string,
  deps: UrlOpenerDependencies = {},
): Promise<void> {
  const platform = deps.platform ?? process.platform
  const launch = deps.spawn ?? spawn
  const invocation =
    platform === 'win32'
      ? { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] }
      : platform === 'darwin'
        ? { command: '/usr/bin/open', args: [url] }
        : { command: 'xdg-open', args: [url] }
  try {
    await launchUrl(invocation.command, invocation.args, launch)
  } catch (defaultBrowserError) {
    const defaultBrowserFailure = safeLaunchFailure(defaultBrowserError)
    if (platform === 'darwin') {
      try {
        await launchUrl('/usr/bin/open', ['-a', 'Google Chrome', url], launch)
        return
      } catch (chromeError) {
        throw new Error(
          `Could not open the MCP authorization page in the browser. Saw: default browser ${defaultBrowserFailure}; Chrome fallback ${safeLaunchFailure(chromeError)}.`,
        )
      }
    }
    throw new Error(
      'Could not open the MCP authorization page in the browser. Saw: the platform browser opener failed.',
    )
  }
}
