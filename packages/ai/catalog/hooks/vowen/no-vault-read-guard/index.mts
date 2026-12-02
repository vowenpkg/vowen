import { block, defineHook, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { readCommand } from '../_shared/payload.mts'
import { commandsFor } from '../_shared/shell/command.mts'

const CUA_EVALUATORS = new Set([
  'cua_repl.js',
  'mcp__cua_repl__js',
  'mcp__cua_repl.js',
])

const SHELL_TOOLS = new Set([
  'Bash',
  'exec_command',
  'functions.exec_command',
  'local_shell',
  'shell',
  'unified_exec',
])

export function hasVaultInvocation(command: string, depth = 0): boolean {
  if (depth > 8 || commandsFor(command, 'op').length > 0) {
    return true
  }
  // Treat vault references combined with shell expansion as ambiguous, even inside quoted text.
  if (/\bop\b/.test(command) && /`|\$\(/.test(command)) {
    return true
  }
  for (const shell of ['bash', 'dash', 'ksh', 'sh', 'zsh']) {
    for (const invocation of commandsFor(command, shell)) {
      const commandFlag = invocation.args.findIndex(
        // Shell option clusters can combine command evaluation with login or interactive mode.
        argument => /^-[a-z]*c[a-z]*$/.test(argument),
      )
      if (commandFlag !== -1) {
        for (
          let index = commandFlag + 1, { length } = invocation.args;
          index < length;
          index += 1
        ) {
          const nested = invocation.args[index]!
          if (hasVaultInvocation(nested, depth + 1)) {
            return true
          }
        }
      }
    }
  }
  return false
}

export function checkVaultRead(payload: ToolCallPayload): GuardResult {
  if (CUA_EVALUATORS.has(payload.tool_name ?? '')) {
    return block(
      'no-vault-read-guard: computer-use evaluation can expose vault previews before filtering.\n' +
        'fix: use a reviewed credential helper or attended sign-in. The reset tool remains available.',
    )
  }
  if (!SHELL_TOOLS.has(payload.tool_name ?? '')) {
    return undefined
  }
  const command = readCommand(payload)
  if (typeof command !== 'string') {
    return block(
      'no-vault-read-guard: the shell command is unavailable for credential-access checks.\n' +
        'fix: supply a valid shell command through the supported adapter.',
    )
  }
  try {
    if (!hasVaultInvocation(command)) {
      return undefined
    }
  } catch {
    return block(
      'no-vault-read-guard: the shell command could not be checked for credential access.\n' +
        'fix: use a reviewed vowen credential helper.',
    )
  }
  return block(
    'no-vault-read-guard: direct 1Password CLI access can expose credential values or note previews.\n' +
      'fix: use a reviewed vowen credential helper for metadata or protected injection.',
  )
}

export const hook = defineHook({
  check: checkVaultRead,
  event: 'PreToolUse',
  global: true,
  type: 'guard',
})

void runHook(hook, import.meta.url)
