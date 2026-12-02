import { rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { discoverAiAgents } from '../ai/discover.mts'
import { AI_PROFILE } from '../ai/profiles.mts'
import { buildArgs, spawnAiAgent } from '../ai/spawn.mts'
import { AI_TIER } from '../ai/tier.mts'
import type { AiAgentName, AiEffort } from '../ai/types.mts'
import { spawn } from '../process/child-process.mts'

export { AI_PROFILE, AI_TIER, buildArgs, discoverAiAgents, spawn, spawnAiAgent }
export type { AiAgentName, AiEffort }

export function isSpawnError(value: unknown): value is Error & {
  code?: number | string
  errno?: number | string
  syscall?: string
  stdout?: string | Buffer
  stderr?: string | Buffer
} {
  if (!(value instanceof Error)) {
    return false
  }
  const error = value as Error & Record<string, unknown>
  return (
    (Object.hasOwn(error, 'code') && error.code !== undefined) ||
    (Object.hasOwn(error, 'errno') && error.errno !== undefined) ||
    (Object.hasOwn(error, 'syscall') && typeof error.syscall === 'string')
  )
}

export async function pickAgent(
  requested: AiAgentName | undefined,
  cwd: string,
): Promise<AiAgentName> {
  const agents = await discoverAiAgents({ repoRoot: cwd })
  if (requested && requested in agents) {
    return requested
  }
  if (requested) {
    throw new Error(`Requested AI agent "${requested}" is not on PATH.`)
  }
  for (const agent of ['claude', 'codex', 'opencode', 'gemini'] as const) {
    if (agent in agents) {
      return agent
    }
  }
  throw new Error(`No AI agent CLI on PATH for ${cwd}.`)
}

export function safeDeleteTempDirectory(directory: string): Promise<void> {
  if (
    path.dirname(directory) !== os.tmpdir() ||
    !path.basename(directory).startsWith('aiah-lint-patch-')
  ) {
    return Promise.reject(
      new Error('Refusing to delete an unowned temporary directory'),
    )
  }
  return rm(directory, { force: true, recursive: true })
}
