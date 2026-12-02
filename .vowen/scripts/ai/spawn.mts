import { spawn } from '../process/child-process.mts'
import { discoverAiAgents } from './discover.mts'
import type {
  AiAgentName,
  AgentSpawnResult,
  SpawnAiAgentOptions,
} from './types.mts'

export function isAdaptiveOnlyModel(model: string): boolean {
  return (
    /\b(?:fable|mythos)\b/i.test(model) ||
    /claude-(?:fable|mythos)/i.test(model)
  )
}

export function buildArgs(
  agent: AiAgentName,
  options: SpawnAiAgentOptions,
): string[] {
  if (agent === 'codex') {
    const sandbox =
      options.permissionMode === 'plan' ? 'read-only' : 'workspace-write'
    const args = ['--sandbox', sandbox, '--ask-for-approval', 'never', 'exec']
    if (options.model) {
      args.push('--model', options.model)
    }
    if (options.effort) {
      const effort = options.effort === 'max' ? 'xhigh' : options.effort
      args.push('-c', `model_reasoning_effort=${effort}`)
    }
    args.push('--ephemeral')
    if (options.extraArgs) {
      args.push(...options.extraArgs)
    }
    args.push('-')
    return args
  }
  if (agent === 'opencode') {
    const args = ['run']
    if (options.model) {
      args.push('--model', options.model)
    }
    if (options.extraArgs) {
      args.push(...options.extraArgs)
    }
    return args
  }
  const args = baseArgs(agent, options)
  addDirectories(args, agent, options)
  addModelAndEffort(args, agent, options)
  addTools(args, agent, options)
  if (agent === 'gemini' && options.permissionMode === 'plan') {
    args.push('--read-only')
  }
  if (options.extraArgs) {
    args.push(...options.extraArgs)
  }
  return args
}

function baseArgs(agent: AiAgentName, options: SpawnAiAgentOptions): string[] {
  if (agent === 'claude') {
    return [
      '--print',
      '--permission-mode',
      options.permissionMode,
      '--add-dir',
      options.cwd,
    ]
  }
  return ['--no-interactive', '--workspace', options.cwd]
}

function addDirectories(
  args: string[],
  agent: AiAgentName,
  options: SpawnAiAgentOptions,
): void {
  if (agent !== 'claude') {
    return
  }
  for (const dir of options.addDirs ?? []) {
    args.push('--add-dir', dir)
  }
}

function addModelAndEffort(
  args: string[],
  agent: AiAgentName,
  options: SpawnAiAgentOptions,
): void {
  if (options.model) {
    args.push('--model', options.model)
  }
  if (
    options.effort &&
    agent === 'claude' &&
    !isAdaptiveOnlyModel(options.model ?? '')
  ) {
    args.push('--effort', options.effort)
  }
}

function addTools(
  args: string[],
  agent: AiAgentName,
  options: SpawnAiAgentOptions,
): void {
  const allowed = [...options.tools, ...(options.allow ?? [])]
  if (allowed.length) {
    const flag = agent === 'claude' ? '--allowedTools' : '--allowed-tools'
    args.push(flag, ...(agent === 'claude' ? allowed : [allowed.join(',')]))
  }
  if (options.disallow.length) {
    const flag = agent === 'claude' ? '--disallowedTools' : '--denied-tools'
    args.push(
      flag,
      ...(agent === 'claude' ? options.disallow : [options.disallow.join(',')]),
    )
  }
}

export async function spawnAiAgent(
  options: SpawnAiAgentOptions,
): Promise<AgentSpawnResult> {
  const agents = await discoverAiAgents({ repoRoot: options.cwd })
  const agent = chooseAgent(options.agent, agents)
  const executable = agents[agent]
  if (!executable) {
    throw new Error(`AI agent CLI not found: ${agent}`)
  }
  const start = Date.now()
  try {
    const child = spawn(executable, buildArgs(agent, options), {
      cwd: options.cwd,
      ...(options.env ? { env: { ...process.env, ...options.env } } : {}),
      stdio: 'pipe',
      throws: false,
      timeout: options.timeoutMs,
    })
    child.process.stdin?.end(options.prompt)
    const result = await child
    const stderr = String(result.stderr)
    return {
      attempts: 1,
      durationMs: Date.now() - start,
      exitCode: result.code ?? 1,
      overloaded: /overloaded|529/i.test(stderr),
      stderr,
      stdout: String(result.stdout),
      unavailable: /unavailable|selected model/i.test(stderr),
    }
  } catch (error) {
    return {
      attempts: 1,
      durationMs: Date.now() - start,
      exitCode: 1,
      overloaded: false,
      stderr: error instanceof Error ? error.message : String(error),
      stdout: '',
      unavailable: false,
    }
  }
}

function chooseAgent(
  requested: AiAgentName | undefined,
  agents: Awaited<ReturnType<typeof discoverAiAgents>>,
): AiAgentName {
  if (requested) {
    return requested
  }
  for (const name of ['claude', 'codex', 'opencode', 'gemini'] as const) {
    if (agents[name]) {
      return name
    }
  }
  return 'claude'
}
