import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export async function spawn(
  command: string,
  args: readonly string[],
  options: {
    env?: NodeJS.ProcessEnv | undefined
    stdioString?: boolean | undefined
    throws?: boolean | undefined
    timeout?: number | undefined
  } = {},
): Promise<{
  code: number
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
}> {
  try {
    const result = await execFileAsync(command, [...args], {
      env: options.env,
      encoding: options.stdioString === false ? 'buffer' : 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: options.timeout,
      killSignal: 'SIGTERM',
    })
    return {
      code: 0,
      signal: null,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
    }
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & {
      code?: number | string
      signal?: NodeJS.Signals | null
      stdout?: string | Buffer
      stderr?: string | Buffer
    }
    if (options.throws !== false) {
      throw error
    }
    return {
      code: typeof failure.code === 'number' ? failure.code : -1,
      signal: failure.signal ?? null,
      stdout: failure.stdout?.toString() ?? '',
      stderr: failure.stderr?.toString() ?? '',
    }
  }
}
