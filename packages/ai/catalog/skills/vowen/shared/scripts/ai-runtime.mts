import { discoverAiAgents } from '../../../../../../../.vowen/scripts/ai/discover.mts'
import { AI_PROFILE } from '../../../../../../../.vowen/scripts/ai/profiles.mts'
import {
  buildArgs,
  spawnAiAgent,
} from '../../../../../../../.vowen/scripts/ai/spawn.mts'
import type {
  AiAgentName,
  AiEffort,
  DiscoveredAgents,
} from '../../../../../../../.vowen/scripts/ai/types.mts'
import {
  FLOOR_EFFORT,
  FLOOR_MODEL,
  SUB_FLOOR_EFFORT,
  SUB_FLOOR_MODELS,
} from '../../../../../../../.vowen/scripts/lib/known-models.mts'

export const MIGRATION_AI_PROFILE = AI_PROFILE.verify

export type MigrationAiEffort = AiEffort

export interface MigrationRung {
  readonly agent: AiAgentName
  readonly effort: AiEffort
  readonly model: string
}

export async function discoverMigrationAiAgents(
  cwd?: string,
): Promise<DiscoveredAgents> {
  return await discoverAiAgents(cwd ? { repoRoot: cwd } : {})
}

export function buildMigrationAiArgs(options: {
  agent?: AiAgentName | undefined
  cwd: string
  effort: AiEffort
  model: string
  profile?: typeof MIGRATION_AI_PROFILE | undefined
}): string[] {
  const {
    agent = 'claude',
    cwd,
    effort,
    model,
    profile = MIGRATION_AI_PROFILE,
  } = options
  return buildArgs(agent, {
    ...profile,
    cwd,
    effort,
    model,
    prompt: '',
  })
}

/**
 * Latency-first single-rung selection for migration runs:
 *
 * - Prefer direct Claude (`fallbackModel` / `fallbackEffort`, i.e., Haiku/low
 *   on attempt 1 and Sonnet/medium on gate retry) whenever `claude` is
 *   installed so we never stall walking sequential multi-provider cloud chains.
 * - On Claude-less machines, pick the single fastest available fallback CLI
 *   (`codex`, else `opencode`).
 */
export function migrationRungs(
  discovered: DiscoveredAgents,
  fallbackModel: string = FLOOR_MODEL,
  fallbackEffort: AiEffort = FLOOR_EFFORT,
): MigrationRung[] {
  if (discovered.claude) {
    return [
      {
        agent: 'claude',
        effort: fallbackEffort,
        model: fallbackModel,
      },
    ]
  }
  if (discovered.codex) {
    return [
      {
        agent: 'codex',
        effort: SUB_FLOOR_EFFORT,
        model: SUB_FLOOR_MODELS.openai,
      },
    ]
  }
  if (discovered.opencode) {
    return [
      {
        agent: 'opencode',
        effort: SUB_FLOOR_EFFORT,
        model: 'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
      },
    ]
  }
  return []
}

async function spawnSingleMigrationRung(options: {
  agent: AiAgentName
  cwd: string
  effort: AiEffort
  model: string
  prompt: string
  timeoutMs: number
}): Promise<{
  exitCode: number
  overloaded: boolean
  stderr: string
  stdout: string
  unavailable: boolean
}> {
  let attempts = 0
  let result = {
    exitCode: 1,
    overloaded: false,
    stderr: '',
    stdout: '',
    unavailable: false,
  }

  while (attempts < 3) {
    attempts += 1
    try {
      const completed = await spawnAiAgent({
        ...MIGRATION_AI_PROFILE,
        agent: options.agent,
        cwd: options.cwd,
        effort: options.effort,
        model: options.model,
        prompt: options.prompt,
        timeoutMs: options.timeoutMs,
      })
      result = {
        exitCode: completed.exitCode,
        overloaded:
          completed.overloaded ||
          isMigrationAiOverloaded(completed.stdout, completed.stderr),
        stderr: completed.stderr,
        stdout: completed.stdout,
        unavailable: completed.unavailable,
      }
    } catch (error) {
      result = {
        exitCode: 1,
        overloaded: false,
        stderr: migrationAiErrorMessage(error),
        stdout: '',
        unavailable: false,
      }
    }

    if (!result.overloaded || attempts === 3) {
      break
    }
    await new Promise(resolve =>
      setTimeout(resolve, 5000 * 3 ** (attempts - 1)),
    )
  }

  return result
}

export async function spawnMigrationAiAgent(options: {
  agent?: AiAgentName | undefined
  cwd: string
  effort: AiEffort
  model: string
  prompt: string
  timeoutMs: number
}): Promise<{ exitCode: number; stderr: string; stdout: string }> {
  if (options.agent) {
    const res = await spawnSingleMigrationRung({
      agent: options.agent,
      cwd: options.cwd,
      effort: options.effort,
      model: options.model,
      prompt: options.prompt,
      timeoutMs: options.timeoutMs,
    })
    return {
      exitCode: res.exitCode,
      stderr: res.stderr,
      stdout: res.stdout,
    }
  }

  const discovered = await discoverMigrationAiAgents(options.cwd)
  const rungs = migrationRungs(discovered, options.model, options.effort)
  if (rungs.length === 0) {
    return {
      exitCode: 1,
      stderr: `No AI agent CLI found on PATH for ${options.cwd}`,
      stdout: '',
    }
  }

  const rung = rungs[0]!
  const res = await spawnSingleMigrationRung({
    agent: rung.agent,
    cwd: options.cwd,
    effort: rung.effort,
    model: rung.model,
    prompt: options.prompt,
    timeoutMs: options.timeoutMs,
  })
  return {
    exitCode: res.exitCode,
    stderr: res.stderr,
    stdout: res.stdout,
  }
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
