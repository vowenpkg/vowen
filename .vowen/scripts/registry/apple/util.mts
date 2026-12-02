import { spawn } from 'node:child_process'
import process from 'node:process'

export function isAttendedAppleSession(): boolean {
  return process.platform === 'darwin' && process.stdin.isTTY === true
}

export interface ApplePrivateCommandOptions {
  input?: string | undefined
  timeoutMs?: number | undefined
}

export async function runApplePrivateCommand(
  cmd: string,
  args: string[],
  cwd: string,
  options: ApplePrivateCommandOptions = {},
): Promise<{ code: number; stdout: string }> {
  const { input, timeoutMs = 30_000 } = options
  try {
    const child = spawn(cmd, args, {
      cwd,
      stdio: ['pipe', 'ignore', 'pipe'],
      timeout: timeoutMs,
    })
    child.stdin?.on('error', () => undefined)
    if (input === undefined) {
      child.stdin?.end()
    } else {
      child.stdin?.end(input)
    }
    const code = await new Promise<number>(resolve => {
      child.once('error', () => resolve(1))
      child.once('close', exitCode => resolve(exitCode === 0 ? 0 : 1))
    })
    return { code, stdout: '' }
  } catch {
    return { code: 1, stdout: '' }
  }
}
