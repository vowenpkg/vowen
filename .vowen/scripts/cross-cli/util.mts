import { existsSync } from 'node:fs'
import path from 'node:path'

export const AGENT_TOOL_NAMES: Readonly<Record<string, string>> = {
  apply_patch: 'apply_patch',
  Bash: 'Bash',
  Edit: 'Edit',
  edit_file: 'Edit',
  exec_command: 'Bash',
  'functions.exec_command': 'Bash',
  'functions.request_user_input': 'AskUserQuestion',
  'functions.request_user_input_async': 'AskUserQuestion',
  local_shell: 'Bash',
  multi_replace_file_content: 'Edit',
  Read: 'Read',
  read_file: 'Read',
  replace_file_content: 'Edit',
  request_user_input: 'AskUserQuestion',
  request_user_input_async: 'AskUserQuestion',
  run_command: 'Bash',
  shell: 'Bash',
  unified_exec: 'Bash',
  view_file: 'Read',
  Write: 'Write',
  write_file: 'Write',
  write_to_file: 'Write',
}

export const CODEX_TOOL_NAMES: Readonly<Record<string, string>> =
  AGENT_TOOL_NAMES

export function findAdapterRoot(from: string): string {
  let current = path.resolve(from)
  for (let hops = 0; hops < 64; hops += 1) {
    if (existsSync(path.join(current, '.git'))) {
      return current
    }
    const parent = path.dirname(current)
    if (parent === current) {
      return path.resolve(from)
    }
    current = parent
  }
  return path.resolve(from)
}

function objectInput(input: unknown): Record<string, unknown> {
  return typeof input === 'object' && input !== null
    ? (input as Record<string, unknown>)
    : {}
}

export function normalizeToolInput(
  toolName: string,
  input: unknown,
): Record<string, unknown> {
  if (toolName === 'apply_patch' && typeof input === 'string') {
    return { input }
  }
  const source = objectInput(input)
  if (toolName === 'Bash') {
    const command =
      source['command'] ?? source['cmd'] ?? source['CommandLine']
    return {
      ...source,
      ...(command === undefined ? {} : { command }),
      ...(source['workdir'] === undefined ? {} : { cwd: source['workdir'] }),
    }
  }
  if (toolName === 'Edit' || toolName === 'Read' || toolName === 'Write') {
    const filePath =
      source['file_path'] ??
      source['path'] ??
      source['Path'] ??
      source['TargetFile']
    const content =
      source['content'] ?? source['Content'] ?? source['CodeContent']
    const newString = source['new_string'] ?? source['Replacement']
    return {
      ...source,
      ...(filePath === undefined ? {} : { file_path: filePath }),
      ...(content === undefined ? {} : { content }),
      ...(newString === undefined ? {} : { new_string: newString }),
    }
  }
  if (toolName === 'apply_patch') {
    return {
      ...source,
      ...(source['patch'] === undefined ? {} : { input: source['patch'] }),
    }
  }
  return source
}

export function normalizeToolWorkingDir(
  baseCwd: string,
  toolName: string,
  input: Readonly<Record<string, unknown>>,
): string {
  const cwd = toolName === 'Bash' ? input['cwd'] : undefined
  return typeof cwd === 'string' && cwd ? path.resolve(baseCwd, cwd) : baseCwd
}

export function normalizeToolName(rawName: string): string {
  if (rawName.startsWith('mcp__')) {
    return rawName
  }
  return CODEX_TOOL_NAMES[rawName] ?? rawName
}
