// Vowen utility: argument-array subprocesses; never invokes a shell.
import { spawnSync } from 'node:child_process'
export function run(command, args = [], options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    ...options,
    shell: false,
  })
  if (result.error) {
    throw result.error
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} failed (${result.signal || result.status}): ${result.stderr || result.stdout || ''}`,
    )
  }
  return result.stdout
}
