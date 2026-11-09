import { spawn } from 'node:child_process'
import process from 'node:process'

import type { WorktreeCommand, WorktreeCommandResult } from './safety.mts'

const WORKTREE_PROBE_TIMEOUT_MS = 5000
const WORKTREE_COMMIT_TIMEOUT_MS = 120_000
export const MAX_WORKTREE_SWEEP_BUDGET_MS = 900_000
export const WORKTREE_REMOVAL_RECOVERY_RESERVE_MS = 30_000
const GIT_ENV = {
  __proto__: null,
  GIT_NO_LAZY_FETCH: '1',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0',
} as {
  GIT_NO_LAZY_FETCH: '1'
  GIT_OPTIONAL_LOCKS: '0'
  GIT_TERMINAL_PROMPT: '0'
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRemovalCommand(args: readonly string[]): boolean {
  return args[0] === 'worktree' && args[1] === 'remove'
}

function isRecoveryCommand(args: readonly string[]): boolean {
  return args[0] === 'checkout-index' && args.includes('--stdin')
}

function isCommitCommand(args: readonly string[]): boolean {
  return args[0] === 'commit'
}

function worktreeCommandTimeout(
  args: readonly string[],
  command: string,
  remaining: number,
): number {
  if (command !== 'git') {
    return Math.min(WORKTREE_PROBE_TIMEOUT_MS, remaining)
  }
  if (isRemovalCommand(args)) {
    return remaining - WORKTREE_REMOVAL_RECOVERY_RESERVE_MS
  }
  if (isCommitCommand(args)) {
    return Math.min(WORKTREE_COMMIT_TIMEOUT_MS, remaining)
  }
  return isRecoveryCommand(args)
    ? remaining
    : Math.min(WORKTREE_PROBE_TIMEOUT_MS, remaining)
}

function worktreeCommandFailure(error: unknown): WorktreeCommandResult {
  const failure = error as
    | { code?: unknown | undefined; stderr?: unknown | undefined }
    | null
    | undefined
  return {
    __proto__: null,
    code: typeof failure?.code === 'number' ? failure.code : 1,
    stderr:
      failure?.stderr !== undefined
        ? String(failure.stderr)
        : errorMessage(error),
    stdout: '',
  } as WorktreeCommandResult
}

async function executeWorktreeCommand(
  args: readonly string[],
  cwd: string,
  command: string,
  deadline: number,
  input: string | undefined,
): Promise<WorktreeCommandResult> {
  const remaining = deadline - Date.now()
  const removal = command === 'git' && isRemovalCommand(args)
  if (
    remaining <= 0 ||
    (removal && remaining <= WORKTREE_REMOVAL_RECOVERY_RESERVE_MS)
  ) {
    return {
      __proto__: null,
      code: 1,
      stderr: removal
        ? 'worktree removal skipped: recovery budget unavailable'
        : 'worktree sweep budget exhausted',
      stdout: '',
    } as WorktreeCommandResult
  }
  try {
    const timeout = worktreeCommandTimeout(args, command, remaining)
    const running = await new Promise<{
      code: number | null
      stderr: Buffer
      stdout: Buffer
    }>((resolve, reject) => {
      const child = spawn(command, [...args], {
        cwd,
        env: command === 'git' ? { ...process.env, ...GIT_ENV } : undefined,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      const stdout: Buffer[] = []
      const stderr: Buffer[] = []
      let timedOut = false
      child.stdout?.on('data', chunk => stdout.push(Buffer.from(chunk)))
      child.stderr?.on('data', chunk => stderr.push(Buffer.from(chunk)))
      const timer = setTimeout(() => {
        timedOut = true
        child.kill('SIGTERM')
      }, timeout)
      child.once('error', error => {
        clearTimeout(timer)
        reject(error)
      })
      child.once('close', code => {
        clearTimeout(timer)
        if (timedOut) {
          reject(
            Object.assign(new Error('Process timed out'), {
              code: 'ETIMEDOUT',
              stderr: Buffer.concat(stderr),
            }),
          )
          return
        }
        resolve({
          code,
          stderr: Buffer.concat(stderr),
          stdout: Buffer.concat(stdout),
        })
      })
      if (input !== undefined) {
        child.stdin?.end(input)
      } else {
        child.stdin?.end()
      }
    })
    return {
      __proto__: null,
      code: running.code ?? 1,
      stderr: String(running.stderr),
      stdout: String(running.stdout),
    } as WorktreeCommandResult
  } catch (error) {
    return worktreeCommandFailure(error)
  }
}

export function createWorktreeCommand(deadline: number): WorktreeCommand {
  return (args, cwd, command = 'git', input) =>
    executeWorktreeCommand(args, cwd, command, deadline, input)
}
