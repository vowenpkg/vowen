/**
 * @file Utility for running shell commands with proper error handling.
 */

import process from 'node:process'
import {
  spawn as spawnChild,
  spawnSync as spawnChildSync,
} from 'node:child_process'
import type { SpawnOptions as NodeSpawnOptions } from 'node:child_process'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

type SpawnOptions = NodeSpawnOptions & { silent?: boolean | undefined }

function clearLine(): void {
  process.stdout.write('\r\x1b[2K')
}

function spawn(
  command: string,
  args: readonly string[],
  options: SpawnOptions & { stdioString?: boolean | undefined } = {},
): Promise<{
  code: number | null
  stderr: string | Buffer
  stdout: string | Buffer
}> {
  const { stdioString, ...spawnOptions } = options
  const child = spawnChild(command, [...args], spawnOptions)
  let stdout: string | Buffer = stdioString ? '' : Buffer.alloc(0)
  let stderr: string | Buffer = stdioString ? '' : Buffer.alloc(0)
  if (child.stdout)
    child.stdout.on('data', chunk => {
      stdout = appendOutput(stdout, chunk)
    })
  if (child.stderr)
    child.stderr.on('data', chunk => {
      stderr = appendOutput(stderr, chunk)
    })
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', code => resolve({ code, stderr, stdout }))
  })
}

function appendOutput(
  current: string | Buffer,
  chunk: Buffer,
): string | Buffer {
  return typeof current === 'string'
    ? current + chunk.toString()
    : Buffer.concat([current, chunk])
}

/**
 * Run a command and return a promise that resolves with the exit code.
 */

// How long to wait between checks that stdio has drained.
const DRAIN_POLL_MS = 10

export async function runCommand(
  command: string,
  // REQUIRED, and deliberately positional: this mirrors node's
  // `spawn(command, args, options)`, so folding args into the bag would fight
  // the shape every reader already knows. Required is what keeps it from being
  // an optional param before the bag — a caller wanting options had to pass an
  // `undefined` nobody chose. Pass `[]` for a bare command.
  args: string[],
  options: SpawnOptions = {},
): Promise<number> {
  // Clear any in-flight spinner/progress row so the child's first write
  // doesn't butt into it. Children inherit our stdio and have no idea
  // we left the cursor mid-line.
  clearLine()
  try {
    const result = await spawn(command, args, {
      stdio: 'inherit',
      shell: os.platform() === 'win32',
      ...options,
    })
    return result.code ?? 1
  } catch (e) {
    if (e !== null && typeof e === 'object' && 'code' in e) {
      const code = (e as { code: unknown }).code
      return typeof code === 'number' ? code : 1
    }
    throw e
  }
}

/**
 * Run a command synchronously.
 */
export function runCommandSync(
  command: string,
  options: LogAndRunOptions = {},
): number {
  const { args = [], ...spawnOptions } = { __proto__: null, ...options }
  // Clear any in-flight spinner/progress row — see runCommand() comment.
  clearLine()
  const result = spawnChildSync(command, [...args], {
    stdio: 'inherit',
    shell: os.platform() === 'win32',
    ...spawnOptions,
  })

  // When killed by signal, status is null — treat as failure.
  if (result.signal) {
    return 1
  }
  return result.status ?? 1
}

/**
 * Run a pnpm script.
 */
export async function runPnpmScript(
  scriptName: string,
  // REQUIRED for the same reason as runCommand's `args`: optional-before-bag
  // makes a caller pass an `undefined` nobody chose. Pass `[]` for no extras.
  extraArgs: string[],
  options: SpawnOptions = {},
): Promise<number> {
  return runCommand('pnpm', ['run', scriptName, ...extraArgs], options)
}

export interface CommandSpec {
  args?: string[] | undefined
  command: string
  options?: SpawnOptions | undefined
}

/**
 * Run multiple commands in sequence, stopping on first failure.
 */
export async function runSequence(commands: CommandSpec[]): Promise<number> {
  // Destructured command-list record; the cached-length rewrite would lose the
  // destructuring shape.
  // oxlint-disable-next-line vowen/prefer-cached-for-loop -- destructured
  for (const { args = [], command, options = {} } of commands) {
    // eslint-disable-next-line no-await-in-loop
    const exitCode = await runCommand(command, args, options)
    if (exitCode !== 0) {
      return exitCode
    }
  }
  return 0
}

/**
 * Wait for stdio handles to finish flushing. When spawning multiple processes
 * with stdio: 'inherit', child processes can exit while leaving stdio handles
 * with pending write callbacks; polling for drain prevents intermittent hangs.
 */
export async function waitForStdioFlush(
  timeoutMs: number = 1000,
): Promise<void> {
  const startTime = Date.now()

  while (Date.now() - startTime < timeoutMs) {
    const handles = (
      process as unknown as {
        _getActiveHandles(): Array<{
          _isStdio?: boolean | undefined
          _writableState?: { pendingcb: number } | undefined
          constructor?: { name?: string | undefined } | undefined
        }>
      }
    )._getActiveHandles()

    const hasStdioWithPendingWrites = handles.some(handle => {
      if (handle?.constructor?.name === 'Vowen' && handle._isStdio) {
        const writableState = handle._writableState
        return writableState && writableState.pendingcb > 0
      }
      return false
    })

    if (!hasStdioWithPendingWrites) {
      return
    }

    // eslint-disable-next-line no-await-in-loop
    await delay(DRAIN_POLL_MS)
  }
}

/**
 * Run multiple commands in parallel.
 */
export async function runParallel(commands: CommandSpec[]): Promise<number[]> {
  const promises = commands.map(({ args = [], command, options = {} }) =>
    runCommand(command, args, options),
  )
  const results = await Promise.allSettled(promises)

  await waitForStdioFlush()

  return results.map(r => (r.status === 'fulfilled' ? r.value : 1))
}

export interface QuietCommandResult {
  exitCode: number
  stderr: string
  stdout: string
}

/**
 * Run a command and capture output.
 */
export async function runCommandQuiet(
  command: string,
  options: LogAndRunOptions = {},
): Promise<QuietCommandResult> {
  const { args = [], ...spawnOptions } = { __proto__: null, ...options }
  try {
    const result = await spawn(command, [...args], {
      ...spawnOptions,
      shell: os.platform() === 'win32',
      stdio: 'pipe',
      stdioString: true,
    })

    return {
      exitCode: result.code ?? 1,
      stderr: result.stderr as string,
      stdout: result.stdout as string,
    }
  } catch (e) {
    if (
      e !== null &&
      typeof e === 'object' &&
      'code' in e &&
      'stdout' in e &&
      'stderr' in e
    ) {
      const spawnErr = e as {
        code: number | null
        stderr: string
        stdout: string
      }
      return {
        exitCode: spawnErr.code ?? 1,
        stderr: spawnErr.stderr,
        stdout: spawnErr.stdout,
      }
    }
    throw e
  }
}

/**
 * Run a command and throw on non-zero exit code.
 *
 * @throws {Error} When the command exits with a non-zero code.
 */
export async function runCommandStrict(
  command: string,
  options: LogAndRunOptions = {},
): Promise<void> {
  const { args = [], ...spawnOptions } = { __proto__: null, ...options }
  const exitCode = await runCommand(command, [...args], spawnOptions)
  if (exitCode !== 0) {
    const error: Error & { code?: number | undefined } = new Error(
      `Command failed: ${command} ${args.join(' ')}`,
    )
    error.code = exitCode
    throw error
  }
}

/**
 * Run a command quietly and throw on non-zero exit code.
 *
 * @throws {Error} When the command exits with a non-zero code.
 */
export async function runCommandQuietStrict(
  command: string,
  options: LogAndRunOptions = {},
): Promise<{ stderr: string; stdout: string }> {
  const { args = [], ...spawnOptions } = { __proto__: null, ...options }
  const { exitCode, stderr, stdout } = await runCommandQuiet(command, {
    ...spawnOptions,
    args,
  })
  if (exitCode !== 0) {
    const error: Error & {
      code?: number | undefined
      stderr?: string | undefined
      stdout?: string | undefined
    } = new Error(`Command failed: ${command} ${args.join(' ')}`)
    error.code = exitCode
    error.stdout = stdout
    error.stderr = stderr
    throw error
  }
  return { stderr, stdout }
}

/**
 * Options for the single-argv runners (`logAndRun`, `runCommandSync`,
 * `runCommandQuiet`, `runCommandStrict`, `runCommandQuietStrict`): the spawn
 * options plus the argv to pass.
 *
 * `args` rides in the bag rather than sitting in front of it. As a leading
 * optional parameter it forced every caller that wanted a spawn option to pass
 * an `args` it had not chosen, and an `undefined` nobody chose is how a wrong
 * default ships unnoticed.
 */
export interface LogAndRunOptions extends SpawnOptions {
  readonly args?: readonly string[] | undefined
}

/**
 * Log a description, then run the command.
 */
export async function logAndRun(
  description: string,
  command: string,
  options: LogAndRunOptions = {},
): Promise<number> {
  const { args = [], ...spawnOptions } = { __proto__: null, ...options }
  console.log(description)
  return runCommand(command, [...args], spawnOptions)
}
