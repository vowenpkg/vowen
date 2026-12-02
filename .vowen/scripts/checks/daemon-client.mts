/**
 * @file Thin Unix-socket client for `vowen-checkd`. When the persistent warm
 *   check daemon is listening on `.cache/vowen/checkd.sock`, forwards read-only
 *   check requests over the socket (~2ms overhead) so warm worker threads,
 *   V8 JIT code, virtual FS caches, and `.git/index` stay hot across runs.
 *   Fails open (`undefined`) on any socket error so `check.mts` falls back to
 *   local execution seamlessly.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const CHECK_DAEMON_SOCK_REL = '.cache/vowen/checkd.sock'
const DAEMON_SERVER_PATH = fileURLToPath(
  new URL('./daemon-server.mts', import.meta.url),
)

export interface DaemonRunResponse {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

export function checkDaemonSocketPath(repoRoot: string): string {
  return path.join(repoRoot, CHECK_DAEMON_SOCK_REL)
}

function connectAndQuery(
  socketPath: string,
  payload: string,
): Promise<DaemonRunResponse | undefined> {
  return new Promise(resolve => {
    let settled = false
    const finish = (value: DaemonRunResponse | undefined): void => {
      if (!settled) {
        settled = true
        resolve(value)
      }
    }
    const client = net.createConnection({ path: socketPath })
    let buffer = ''
    client.setTimeout(120_000)
    client.on('connect', () => {
      client.write(`${payload}\n`)
    })
    client.on('data', chunk => {
      buffer += chunk.toString('utf8')
      const nl = buffer.indexOf('\n')
      if (nl >= 0) {
        const line = buffer.slice(0, nl)
        client.end()
        try {
          const parsed = JSON.parse(line) as Partial<DaemonRunResponse>
          if (
            typeof parsed.exitCode === 'number' &&
            typeof parsed.stdout === 'string' &&
            typeof parsed.stderr === 'string'
          ) {
            finish({
              exitCode: parsed.exitCode,
              stdout: parsed.stdout,
              stderr: parsed.stderr,
            })
            return
          }
        } catch {
          // Malformed response — fail open to local execution.
        }
        finish(undefined)
      }
    })
    client.on('timeout', () => {
      client.destroy()
      finish(undefined)
    })
    client.on('error', () => {
      finish(undefined)
    })
    client.on('close', () => {
      finish(undefined)
    })
  })
}

async function ensureDaemonStarted(repoRoot: string): Promise<boolean> {
  const sock = checkDaemonSocketPath(repoRoot)
  if (existsSync(sock)) {
    return true
  }
  try {
    const child = spawn(process.execPath, [DAEMON_SERVER_PATH], {
      cwd: repoRoot,
      detached: true,
      stdio: 'ignore',
    })
    child.unref()
  } catch {
    return false
  }
  const deadline = Date.now() + 2500
  while (Date.now() < deadline) {
    if (existsSync(sock)) {
      return true
    }
    // Poll briefly until the newly spawned daemon binds its socket.
    // eslint-disable-next-line no-await-in-loop -- bounded startup wait
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  return existsSync(sock)
}

export async function tryRunViaCheckDaemon(config: {
  readonly repoRoot: string
  readonly argv: readonly string[]
  readonly autoStart: boolean
  readonly noCache: boolean
  readonly debug: string | undefined
  readonly vowenDebug: string | undefined
}): Promise<DaemonRunResponse | undefined> {
  const { autoStart, argv, debug, noCache, repoRoot, vowenDebug } = config
  const sock = checkDaemonSocketPath(repoRoot)
  if (!existsSync(sock)) {
    if (!autoStart) {
      return undefined
    }
    const started = await ensureDaemonStarted(repoRoot)
    if (!started) {
      return undefined
    }
  }
  const payload = JSON.stringify({
    argv,
    noCache,
    debug,
    vowenDebug,
  })
  const first = await connectAndQuery(sock, payload)
  if (first) {
    return first
  }
  if (!autoStart) {
    return undefined
  }
  const restarted = await ensureDaemonStarted(repoRoot)
  return restarted ? connectAndQuery(sock, payload) : undefined
}
