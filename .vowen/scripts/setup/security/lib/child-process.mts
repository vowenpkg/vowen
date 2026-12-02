import {
  spawn as nodeSpawn,
  spawnSync as nodeSpawnSync,
  type StdioOptions,
} from 'node:child_process'

interface SpawnResult {
  code: number
  exitCode: number
  stdout: string | Buffer
  stderr: string | Buffer
}

export function spawn(
  command: string,
  args: readonly string[],
  options: {
    env?: NodeJS.ProcessEnv
    stdio?: StdioOptions
  } = {},
): Promise<SpawnResult> {
  return new Promise((resolve, reject) => {
    const child = nodeSpawn(command, [...args], {
      ...options,
      stdio: options.stdio ?? 'pipe',
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk))
    child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk))
    child.once('error', error => {
      reject(enhanceSpawnError(error, command, args))
    })
    child.once('close', (code, signal) => {
      const output = stripTerminalCodes(Buffer.concat(stdout).toString())
      const errorOutput = stripTerminalCodes(Buffer.concat(stderr).toString())
      if (code !== 0) {
        const error = enhanceSpawnError(
          Object.assign(new Error('command failed'), {
            code,
            signal,
            stdout: output,
            stderr: errorOutput,
          }),
          command,
          args,
        ) as Error & {
          code: number | null
          signal: NodeJS.Signals | null
          stdout: string
          stderr: string
        }
        error.stdout = output
        error.stderr = errorOutput
        reject(error)
        return
      }
      resolve({ code: 0, exitCode: 0, stdout: output, stderr: errorOutput })
    })
  })
}

export function spawnSync(
  command: string,
  args: readonly string[],
  options: {
    input?: string
    shell?: boolean
    stdio?: StdioOptions
  } = {},
): ReturnType<typeof nodeSpawnSync> {
  const result = nodeSpawnSync(command, [...args], {
    ...options,
    encoding: 'utf8',
  })
  if (typeof result.stdout === 'string') {
    result.stdout = stripTerminalCodes(result.stdout).trim()
  }
  if (typeof result.stderr === 'string') {
    result.stderr = stripTerminalCodes(result.stderr).trim()
  }
  return result
}

function enhanceSpawnError(
  error: Error,
  command: string,
  args: readonly string[],
): Error & { cmd: string; args: readonly string[] } {
  const commandArgs = args.join(' ')
  const formattedArgs = commandArgs
    ? ` ${commandArgs.length < 100 ? commandArgs : `${commandArgs.slice(0, 97)}...`}`
    : ''
  const spawnError = error as Error & {
    code?: string | number | null
    signal?: NodeJS.Signals | null
    stderr?: string
    cmd?: string
    args?: readonly string[]
  }
  const status = spawnError.signal
    ? ` (terminated by ${spawnError.signal})`
    : spawnError.code !== undefined
      ? ` (exit code ${spawnError.code})`
      : ''
  const firstErrorLine = spawnError.stderr?.trim().split(/\r?\n/u)[0] ?? ''
  const formattedError = firstErrorLine
    ? `\n${firstErrorLine.length < 200 ? firstErrorLine : `${firstErrorLine.slice(0, 197)}...`}`
    : ''
  error.message = `Command failed: ${command}${formattedArgs}${status}${formattedError}`
  spawnError.cmd = command
  spawnError.args = args
  return spawnError as Error & { cmd: string; args: readonly string[] }
}

function stripTerminalCodes(value: string): string {
  return value.replace(/\x1B\[[0-?]*[ -/]*[@-~]/gu, '')
}
