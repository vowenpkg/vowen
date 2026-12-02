import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const executeAppleCommand = promisify(execFile)

export interface AppleCaptureOptions {
  maxBytes?: number | undefined
  timeoutMs?: number | undefined
}

export async function captureAppleCommand(
  command: string,
  args: string[],
  cwd: string,
  options: AppleCaptureOptions = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const { maxBytes = 1024 * 1024, timeoutMs = 30_000 } = options
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0 ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0
  ) {
    return { code: 1, stdout: '', stderr: '' }
  }
  try {
    const operation = executeAppleCommand(command, args, {
      cwd,
      encoding: 'utf8',
      killSignal: 'SIGKILL',
      maxBuffer: maxBytes,
      shell: false,
      timeout: timeoutMs,
    })
    operation.child.stdin?.on('error', () => undefined)
    operation.child.stdin?.end()
    const { stdout, stderr } = await operation
    return { code: 0, stdout, stderr }
  } catch {
    return { code: 1, stdout: '', stderr: '' }
  }
}
