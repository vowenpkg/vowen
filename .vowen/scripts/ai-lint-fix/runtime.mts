import { rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { spawn, spawnSync } from '../process/child-process.mts'

export type AiAgentName = 'claude' | 'codex' | 'gemini' | 'opencode'
export type AiEffort = 'high' | 'low' | 'max' | 'medium' | 'xhigh'

export const AI_TIER = {
  haiku: { effort: 'low', model: 'claude-haiku-4-5' },
  sonnet: { effort: 'medium', model: 'claude-sonnet-4-6' },
  opus: { effort: 'high', model: 'claude-opus-4-8' },
} as const

export const AI_PROFILE = {
  edit: {
    allow: [],
    disallow: ['Agent', 'Bash', 'WebFetch', 'WebSearch', 'Write'],
    permissionMode: 'acceptEdits',
    tools: ['Edit', 'Glob', 'Grep', 'Read'],
  },
} as const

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

export function discoverAiAgents():
  | Record<AiAgentName, string>
  | Partial<Record<AiAgentName, string>> {
  const agents: Partial<Record<AiAgentName, string>> = {}
  const windows = process.platform === 'win32'
  for (const agent of ['claude', 'codex', 'gemini', 'opencode'] as const) {
    const result = spawnSync(windows ? 'where' : 'which', [agent], {
      encoding: 'utf8',
    })
    if (result.status === 0 && result.stdout) {
      const bin = String(result.stdout).split(/\r?\n/)[0]?.trim()
      if (bin) {
        agents[agent] = bin
      }
    }
  }
  return agents
}

export async function pickAgent(
  requested: AiAgentName | undefined,
  cwd: string,
): Promise<AiAgentName> {
  const agents = discoverAiAgents()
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

export function buildArgs(
  agent: AiAgentName,
  options: {
    cwd: string
    effort: AiEffort
    model: string
    prompt: string
  },
): string[] {
  switch (agent) {
    case 'claude':
      return [
        '--print',
        '--permission-mode',
        AI_PROFILE.edit.permissionMode,
        '--add-dir',
        options.cwd,
        '--model',
        options.model,
        '--effort',
        options.effort,
        '--allowedTools',
        ...AI_PROFILE.edit.tools,
        '--disallowedTools',
        ...AI_PROFILE.edit.disallow,
      ]
    case 'codex':
      return [
        '--print',
        '--model',
        options.model,
        '-c',
        `model_reasoning_effort=${options.effort === 'max' ? 'xhigh' : options.effort}`,
        '--tools',
        AI_PROFILE.edit.tools.join(','),
        '--disallow-tools',
        AI_PROFILE.edit.disallow.join(','),
        '--cwd',
        options.cwd,
      ]
    case 'gemini':
      return [
        '--no-interactive',
        '--workspace',
        options.cwd,
        '--model',
        options.model,
        '--allowed-tools',
        AI_PROFILE.edit.tools.join(','),
        '--denied-tools',
        AI_PROFILE.edit.disallow.join(','),
      ]
    case 'opencode':
      return [
        '--print',
        '--cwd',
        options.cwd,
        '--model',
        options.model,
        '--tools',
        AI_PROFILE.edit.tools.join(','),
        '--no-tools',
        AI_PROFILE.edit.disallow.join(','),
      ]
  }
}

export async function spawnAiAgent(options: {
  cwd: string
  effort: AiEffort
  env: Readonly<Record<string, string>>
  model: string
  prompt: string
  timeoutMs: number
}): Promise<{ exitCode: number; stderr: string; stdout: string }> {
  const agent = await pickAgent(undefined, options.cwd)
  const args = buildArgs(agent, options)
  let attempts = 0
  let result = { exitCode: 1, stderr: '', stdout: '' }
  while (attempts < 3) {
    attempts += 1
    try {
      const child = spawn(agent, args, {
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
        stdio: 'pipe',
        stdioString: true,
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
      if (isSpawnError(error)) {
        result = {
          exitCode: typeof error.code === 'number' ? error.code : 1,
          stderr: String(error.stderr ?? ''),
          stdout: String(error.stdout ?? ''),
        }
      } else {
        result = { exitCode: 1, stderr: String(error), stdout: '' }
      }
    }
    if (
      !/overloaded/i.test(`${result.stdout}\n${result.stderr}`) ||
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

export function safeDeleteTempDirectory(directory: string): Promise<void> {
  if (
    path.dirname(directory) !== os.tmpdir() ||
    !path.basename(directory).startsWith('odai-lint-patch-')
  ) {
    return Promise.reject(
      new Error('Refusing to delete an unowned temporary directory'),
    )
  }
  return rm(directory, { force: true, recursive: true })
}
