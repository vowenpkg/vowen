import { spawn as spawnChildProcess } from 'node:child_process'
import type { SpawnOptions } from 'node:child_process'

import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import { resolveSanitizedExecutable } from '@fleet/lib-stable/exe/path/sanitize'
import { killProcessTree } from '@fleet/lib-stable/process/spawn/kill-tree'

export interface AdminPushTrackingTransaction {
  repoRoot: string
  ref: string
  previousSha: string
  sourceSha: string
  inspectPrepared(): boolean
}

export type AdminPushTrackingCommit = 'failed' | 'preserved' | 'updated'

// Full SHA-1 or SHA-256 object IDs exclude command-protocol delimiters.
const TRACKING_SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu

function spawnTrackingProcess(
  command: string,
  args: readonly string[],
  config: SpawnOptions,
) {
  const child = spawnChildProcess(command, args, {
    ...config,
    detached: !isWin32(),
  })
  child.once('error', () => child.stdin?.destroy())
  return child
}

export async function commitAdminPushTrackingRef(
  config: AdminPushTrackingTransaction,
  options?:
    | {
        spawnProcess?: typeof spawnTrackingProcess | undefined
        timeoutMs?: number | undefined
      }
    | undefined,
): Promise<AdminPushTrackingCommit> {
  const opts = { __proto__: null, ...options }
  if (
    !config.ref.startsWith('refs/remotes/origin/') ||
    /\s/u.test(config.ref) ||
    !TRACKING_SHA_PATTERN.test(config.previousSha) ||
    !TRACKING_SHA_PATTERN.test(config.sourceSha)
  ) {
    return 'failed'
  }
  const resolved = resolveSanitizedExecutable('git', {
    env: safeProcessEnv(),
    untrustedFallback: 'shadowBins',
    untrustedRoot: config.repoRoot,
  })
  if (!resolved.binPath) {
    return 'failed'
  }
  const grouped = !isWin32()
  const spawnProcess = opts.spawnProcess ?? spawnTrackingProcess
  return new Promise(resolve => {
    const child = spawnProcess(
      resolved.binPath!,
      ['update-ref', '--no-deref', '--stdin'],
      {
        cwd: config.repoRoot,
        env: resolved.env,
        detached: grouped,
        shell: false,
        stdio: ['pipe', 'pipe', 'ignore'],
      },
    )
    let completed = false
    let failed = false
    let terminating = false
    let committing = false
    let phase: 'start' | 'prepare' | 'finish' = 'start'
    let output = ''
    let escalation: ReturnType<typeof setTimeout> | undefined
    const timeout = opts.timeoutMs ?? 5000
    const deadline = Date.now() + timeout
    const timer = setTimeout(terminate, timeout)

    function finish(status: AdminPushTrackingCommit): void {
      if (completed) {
        return
      }
      completed = true
      clearTimeout(timer)
      clearTimeout(escalation)
      resolve(status)
    }

    function terminate(): void {
      if (completed || terminating) {
        return
      }
      terminating = true
      failed = true
      child.stdin?.destroy()
      if (child.pid !== undefined) {
        killProcessTree(child.pid, { detached: grouped, signal: 'SIGTERM' })
      }
      escalation = setTimeout(() => {
        if (child.pid !== undefined) {
          killProcessTree(child.pid, { detached: grouped, signal: 'SIGKILL' })
        }
        child.stdout?.destroy()
        child.unref()
        finish('failed')
      }, 250)
    }

    child.once('error', () => finish('failed'))
    child.once('close', code => {
      finish(
        failed ? 'failed' : committing && code === 0 ? 'updated' : 'preserved',
      )
    })
    child.stdin?.on('error', terminate)
    function inspectPrepared(): void {
      try {
        committing = config.inspectPrepared()
        if (Date.now() >= deadline) {
          failed = true
          committing = false
        }
        child.stdin?.end(committing ? 'commit\n' : 'abort\n')
      } catch {
        failed = true
        child.stdin?.end('abort\n')
      }
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      if (completed || terminating) {
        return
      }
      output += chunk.toString('utf8')
      if (output.length > 4096) {
        terminate()
        return
      }
      let newline: number
      while ((newline = output.indexOf('\n')) !== -1) {
        const line = output.slice(0, newline)
        output = output.slice(newline + 1)
        if (phase === 'start' && line === 'start: ok') {
          phase = 'prepare'
        } else if (phase === 'prepare' && line === 'prepare: ok') {
          phase = 'finish'
          inspectPrepared()
        } else if (
          phase !== 'finish' ||
          (line !== 'abort: ok' && line !== 'commit: ok')
        ) {
          terminate()
        }
      }
    })
    child.stdin?.write(
      `start\nupdate ${config.ref} ${config.sourceSha} ${config.previousSha}\nprepare\n`,
    )
  })
}
