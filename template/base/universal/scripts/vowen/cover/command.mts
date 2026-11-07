import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { spawn as spawnCoverageChild } from 'node:child_process'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { performance } from 'node:perf_hooks'
import process from 'node:process'

import { installChildTeardown } from '../process/lifecycle.mts'

import type { SuiteResult } from './run.mts'

export function terminateCoverageProcess(
  pid: number,
  options: { platform?: NodeJS.Platform | undefined } = {},
): void {
  const { platform = process.platform } = {
    __proto__: null,
    ...options,
  } as typeof options
  if (pid <= 1) {
    return
  }
  if (platform === 'win32') {
    const result = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      timeout: 1000,
      windowsHide: true,
    })
    if (result.error) {
      throw result.error
    }
    return
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw error
    }
  }
}

export async function runCoverageCommand(
  command: string,
  args: string[],
  config: {
    cwd: string
    env?: NodeJS.ProcessEnv | undefined
    timeoutMs?: number | undefined
  },
): Promise<SuiteResult> {
  if (config.timeoutMs !== undefined && config.timeoutMs <= 0) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: '[cover] Coverage deadline exhausted.\n',
      timedOut: true,
    }
  }
  return new Promise(resolve => {
    const startedAt = performance.now()
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let drainTimer: ReturnType<typeof setTimeout> | undefined
    const child = spawnCoverageChild(command, args, {
      cwd: config.cwd,
      env: config.env,
      detached: !isWin32(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const teardownHandlers = new Map<string, (...args: unknown[]) => void>()
    installChildTeardown({
      abort: () => {
        if (child.pid) {
          terminateCoverageProcess(child.pid)
        }
      },
      on: (event, handler) => {
        teardownHandlers.set(event, handler)
        process.once(event, handler)
      },
    })
    const finish = (code: number | null): void => {
      if (settled) {
        return
      }
      settled = true
      for (const [event, handler] of teardownHandlers) {
        process.removeListener(event, handler)
      }
      clearTimeout(timer)
      clearTimeout(drainTimer)
      resolve({
        exitCode: timedOut ? 1 : (code ?? 1),
        stdout,
        stderr,
        ...(timedOut ? { timedOut } : {}),
      })
    }
    child.stdout.on('data', chunk => {
      stdout += String(chunk)
    })
    child.stderr.on('data', chunk => {
      stderr += String(chunk)
    })
    child.once('error', error => {
      stderr += `${error.message}\n`
      finish(1)
    })
    child.once('close', (code, signal) => {
      if (signal !== null && !settled) {
        stderr +=
          `\n[cover] Coverage command terminated. Where: child PID ${child.pid ?? 'unavailable'}. ` +
          `Saw: ${signal}${timedOut ? ' after the coverage deadline' : ''}; wanted a normal exit. ` +
          'Fix: inspect preceding diagnostics and process teardown logs.\n'
      }
      finish(code)
    })
    if (config.timeoutMs !== undefined) {
      timer = setTimeout(() => {
        timedOut = true
        stderr +=
          `[cover] Coverage deadline exceeded. Where: child PID ${child.pid ?? 'unavailable'}. ` +
          `Saw: ${Math.round(performance.now() - startedAt)}ms elapsed at the configured ${config.timeoutMs}ms deadline; wanted the process tree to exit within its allowance. ` +
          'Fix: inspect the retained budget report and preceding test output.\n'
        drainTimer = setTimeout(() => {
          child.stdout.destroy()
          child.stderr.destroy()
          finish(1)
        }, 1000)
        try {
          if (child.pid) {
            terminateCoverageProcess(child.pid)
          }
        } catch (error) {
          stderr += `Coverage process cleanup failed: ${String(error)}\n`
        }
      }, config.timeoutMs)
    }
  })
}
