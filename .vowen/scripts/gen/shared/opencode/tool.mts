export const TOOL_NAMES: Readonly<Record<string, string>> = {
  bash: 'Bash',
  edit: 'Edit',
  execute: 'Bash',
  glob: 'Glob',
  grep: 'Grep',
  patch: 'apply_patch',
  question: 'AskUserQuestion',
  read: 'Read',
  shell: 'Bash',
  skill: 'Skill',
  subagent: 'Task',
  task: 'Task',
  webfetch: 'WebFetch',
  write: 'Write',
}

// Map OpenCode's `<server>_<tool>` to the guard name `mcp__<server>__<tool>`.
export function resolveToolName(tool: string): string | undefined {
  const mapped = TOOL_NAMES[tool]
  if (mapped !== undefined) {
    return mapped
  }
  if (!/^vowen-[a-z0-9-]+_[A-Za-z0-9-]+$/.test(tool)) {
    return undefined
  }
  return `mcp__${tool.replace('_', '__')}`
}

export function toClaudeCodeArgs(
  tool: string,
  input: unknown,
): Record<string, unknown> | undefined {
  if (typeof input !== 'object' || input === null) {
    return undefined
  }
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    const snake = key.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`)
    out[snake] = value
  }
  if (
    (tool === 'edit' || tool === 'read' || tool === 'write') &&
    out['path'] !== undefined
  ) {
    out['file_path'] = out['path']
  }
  if ((tool === 'bash' || tool === 'shell') && out['workdir'] !== undefined) {
    out['cwd'] = out['workdir']
  }
  if (tool === 'patch' && out['patch'] !== undefined) {
    out['input'] = out['patch']
  }
  if (tool === 'execute' && out['code'] !== undefined) {
    out['command'] = out['code']
  }
  return out
}
