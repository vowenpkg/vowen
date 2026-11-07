import process from 'node:process'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { Logger } from '@fleet/lib-stable/logger'

import type { StdioOptions } from 'node:child_process'

const logger = getDefaultLogger()

export function getScriptArgs(
  options: { argv?: readonly string[] | undefined } = {},
): string[] {
  const argv = options.argv ?? process.argv.slice(2)
  return argv.filter(arg => arg !== '--json')
}

export function getScriptLogger(
  options: { argv?: readonly string[] | undefined } = {},
): Logger {
  const argv = options.argv ?? process.argv.slice(2)
  return argv.includes('--json')
    ? new Logger({ stdout: process.stderr, stderr: process.stderr })
    : logger
}

export function scriptStdio(
  stdio: StdioOptions,
  options: { argv?: readonly string[] | undefined } = {},
): StdioOptions {
  const argv = options.argv ?? process.argv.slice(2)
  if (!argv.includes('--json')) {
    return stdio
  }
  if (stdio === 'inherit') {
    return ['inherit', 2, 'inherit']
  }
  if (
    Array.isArray(stdio) &&
    (stdio[1] === 'inherit' || stdio[1] === 1 || stdio[1] === process.stdout)
  ) {
    return stdio.map((stream, index) => (index === 1 ? 2 : stream))
  }
  return stdio
}

export function writeScriptStderr(
  ...args: Parameters<typeof process.stderr.write>
): boolean {
  const stream = process.stderr
  return stream.write(...args)
}

export function writeScriptStdout(
  ...args: Parameters<typeof process.stdout.write>
): boolean {
  const stream = process.argv.includes('--json')
    ? process.stderr
    : process.stdout
  return stream.write(...args)
}
