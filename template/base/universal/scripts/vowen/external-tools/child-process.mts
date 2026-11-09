import { spawn as spawnChild } from 'node:child_process'

import type { SpawnOptions } from 'node:child_process'

export interface ChildResult {
  code: number
  stdout: string
  stderr: string
}

export function spawn(
  command: string,
  args: readonly string[],
  options: SpawnOptions & { timeout?: number | undefined } = {},
): Promise<ChildResult> {
  const { timeout, ...spawnOptions } = options
  return new Promise((resolve, reject) => {
    const child = spawnChild(command, [...args], {
      ...spawnOptions,
      stdio: spawnOptions.stdio ?? 'pipe',
    })
    let stdout = ''
    let stderr = ''
    let timer: NodeJS.Timeout | undefined
    if (timeout !== undefined) {
      timer = setTimeout(() => child.kill('SIGTERM'), timeout)
    }
    child.stdout?.setEncoding('utf8').on('data', chunk => {
      stdout += chunk
    })
    child.stderr?.setEncoding('utf8').on('data', chunk => {
      stderr += chunk
    })
    child.once('error', error => {
      if (timer) clearTimeout(timer)
      reject(error)
    })
    child.once('close', (code, signal) => {
      if (timer) clearTimeout(timer)
      const result = { code: code ?? 1, stdout, stderr }
      if (code === 0) {
        resolve(result)
      } else {
        const error = Object.assign(
          new Error(
            signal
              ? `${command} terminated by signal ${signal}`
              : `${command} exited with code ${code}`,
          ),
          result,
          { signal },
        )
        reject(error)
      }
    })
  })
}
