import { spawn as spawnChild } from 'node:child_process'

interface SpawnOptions {
  readonly cwd?: string
  readonly shell?: boolean
  readonly stdio?: 'ignore' | 'inherit' | 'pipe'
  readonly stdioString?: boolean
  readonly throws?: boolean
}

interface SpawnResult {
  readonly code: number | null
  readonly exitCode: number | null
  readonly signal: NodeJS.Signals | null
  readonly stdout: string | Buffer
  readonly stderr: string | Buffer
}

export async function spawn(
  command: string,
  args: readonly string[],
  options: SpawnOptions = {},
): Promise<SpawnResult> {
  const {
    cwd,
    shell = false,
    stdio = 'pipe',
    stdioString = true,
    throws = true,
  } = options
  const child = spawnChild(command, [...args], { cwd, shell, stdio })
  const stdout: Buffer[] = []
  const stderr: Buffer[] = []
  child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk))
  child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk))

  const result = await new Promise<SpawnResult>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => {
      const output = (chunks: Buffer[]) =>
        stdioString ? Buffer.concat(chunks).toString() : Buffer.concat(chunks)
      const settled = {
        code,
        exitCode: code,
        signal,
        stdout: output(stdout),
        stderr: output(stderr),
      }
      if (throws && (code !== 0 || signal !== null)) {
        const error = Object.assign(
          new Error(`${command} exited with ${signal ?? code}`),
          {
            ...settled,
            cmd: command,
            args: [...args],
          },
        )
        reject(error)
      } else {
        resolve(settled)
      }
    })
  })
  return result
}
