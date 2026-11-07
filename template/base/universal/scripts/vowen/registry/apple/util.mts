import process from 'node:process'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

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
    child.process.stdin?.on('error', () => undefined)
    if (input === undefined) {
      child.process.stdin?.end()
    } else {
      child.process.stdin?.end(input)
    }
    await child
    return { code: 0, stdout: '' }
  } catch {
    return { code: 1, stdout: '' }
  }
}
