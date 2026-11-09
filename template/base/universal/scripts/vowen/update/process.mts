import { spawn as spawnChild } from 'node:child_process'
import type { SpawnOptions, StdioOptions } from 'node:child_process'

export interface UpdateSpawnOptions extends SpawnOptions {
  readonly stdioString?: boolean | undefined
  readonly throws?: boolean | undefined
}

export interface UpdateSpawnResult {
  readonly code: number | null
  readonly exitCode: number | null
  readonly signal: NodeJS.Signals | null
  readonly stdout: string | Buffer
  readonly stderr: string | Buffer
}

export async function spawn(
  command: string,
  args: readonly string[],
  options: UpdateSpawnOptions = {},
): Promise<UpdateSpawnResult> {
  const { stdioString, throws, ...spawnOptions } = options
  const stdio = spawnOptions.stdio ?? 'pipe'
  const child = spawnChild(command, [...args], {
    ...spawnOptions,
    stdio: stdio as StdioOptions,
  })
  const stdout: Buffer[] = []
  const stderr: Buffer[] = []
  child.stdout?.on('data', chunk => stdout.push(Buffer.from(chunk)))
  child.stderr?.on('data', chunk => stderr.push(Buffer.from(chunk)))
  return await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => {
      const out = Buffer.concat(stdout)
      const err = Buffer.concat(stderr)
      const result = {
        code,
        exitCode: code,
        signal,
        stdout: stdioString !== false ? out.toString() : out,
        stderr: stdioString !== false ? err.toString() : err,
      }
      if ((code !== 0 || signal !== null) && throws !== false) {
        const error = Object.assign(
          new Error(`${command} exited with ${signal ?? code}`),
          {
            ...result,
            cmd: command,
            args: [...args],
          },
        )
        reject(error)
        return
      }
      resolve(result)
    })
  })
}
