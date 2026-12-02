import { discoverAiAgents } from '../../../../../../../.vowen/scripts/ai-lint-fix/runtime.mts'
import { spawn } from '../../../../../../../.vowen/scripts/process/child-process.mts'

import type { AiEffort } from '../../../../../../../.vowen/scripts/ai-lint-fix/runtime.mts'

const VERIFY_ALLOW = [
  'Bash(git status:*)',
  'Bash(git diff:*)',
  'Bash(git log:*)',
  'Bash(node:*)',
  'Bash(pnpm run:*)',
  'Bash(pnpm test:*)',
] as const

export const MIGRATION_AI_PROFILE = {
  allow: VERIFY_ALLOW,
  disallow: ['Agent', 'WebFetch', 'WebSearch'],
  permissionMode: 'acceptEdits',
  tools: ['Bash', 'Edit', 'Glob', 'Grep', 'Read', 'Write'],
} as const

export type MigrationAiEffort = AiEffort

export function discoverMigrationAiAgents() {
  return discoverAiAgents()
}

export function buildMigrationAiArgs(options: {
  cwd: string
  effort: AiEffort
  model: string
  profile?: typeof MIGRATION_AI_PROFILE
}): string[] {
  const { cwd, effort, model, profile = MIGRATION_AI_PROFILE } = options
  return [
    '--print',
    '--permission-mode',
    profile.permissionMode,
    '--add-dir',
    cwd,
    '--model',
    model,
    '--effort',
    effort,
    '--allowedTools',
    ...profile.tools,
    ...profile.allow,
    '--disallowedTools',
    ...profile.disallow,
  ]
}

export async function spawnMigrationAiAgent(options: {
  cwd: string
  effort: AiEffort
  model: string
  prompt: string
  timeoutMs: number
}): Promise<{ exitCode: number; stderr: string; stdout: string }> {
  const args = buildMigrationAiArgs(options)
  let attempts = 0
  let result = { exitCode: 1, stderr: '', stdout: '' }

  while (attempts < 3) {
    attempts += 1
    try {
      const child = spawn('claude', args, {
        cwd: options.cwd,
        stdio: 'pipe',
        stdioString: true,
        throws: false,
        timeout: options.timeoutMs,
      })
      child.process.stdin?.end(options.prompt)
      const completed = await child
      result = {
        exitCode: completed.code ?? 0,
        stderr: String(completed.stderr ?? ''),
        stdout: String(completed.stdout ?? ''),
      }
    } catch (error) {
      const spawnError = error as {
        code?: number | null
        stderr?: unknown
        stdout?: unknown
      }
      result = {
        exitCode: typeof spawnError.code === 'number' ? spawnError.code : 1,
        stderr: String(spawnError.stderr ?? migrationAiErrorMessage(error)),
        stdout: String(spawnError.stdout ?? ''),
      }
    }

    if (
      !isMigrationAiOverloaded(result.stdout, result.stderr) ||
      attempts === 3
    ) {
      break
    }
    await new Promise(resolve =>
      setTimeout(resolve, 5000 * 3 ** (attempts - 1)),
    )
  }

  return result
}

export function isMigrationAiOverloaded(
  stdout: string,
  stderr: string,
): boolean {
  const pattern = /API Error: 529|Overloaded/i
  return pattern.test(stdout) || pattern.test(stderr)
}

function migrationAiErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message || 'Unknown error'
  }
  if (error === null || error === undefined) {
    return 'Unknown error'
  }
  const message = String(error)
  return message === '' || message === '[object Object]'
    ? 'Unknown error'
    : message
}
