import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { commandsFor, parseCommands } from '../_shared/shell/command.mts'
import { taskScopeIsLimited } from '../_shared/task-scope.mts'

export function runsBroadVerification(command: string, depth = 0): boolean {
  if (depth < 4) {
    for (const entry of parseCommands(command)) {
      if (!['bash', 'sh', 'zsh'].includes(entry.binary)) {
        continue
      }
      const position = entry.args.findIndex(arg => /^-[a-z]*c[a-z]*$/.test(arg))
      const nested = position >= 0 ? entry.args[position + 1] : undefined
      if (nested && runsBroadVerification(nested, depth + 1)) {
        return true
      }
    }
  }
  return commandsFor(command, 'pnpm').some(({ args }) => {
    let offset = 0
    while (args[offset]?.startsWith('-')) {
      const option = args[offset]
      offset += ['--dir', '-C', '--filter', '-F'].includes(option ?? '') ? 2 : 1
    }
    if (args[offset] === 'run') {
      offset += 1
    }
    const scriptArgs = args.slice(offset)
    const { 0: script } = scriptArgs
    return (
      script === 'cover' ||
      script === 'ci:fix' ||
      script === 'ci:gates' ||
      (['test', 'check', 'fix', 'lint'].includes(script ?? '') &&
        scriptArgs.includes('--all'))
    )
  })
}

export const check = bashGuard((command, payload) => {
  if (
    !runsBroadVerification(command) ||
    !taskScopeIsLimited(payload?.transcript_path)
  ) {
    return undefined
  }
  return block(
    'task-scope-guard: broad verification exceeds your explicit task scope.\nFix: run focused checks; report unrelated failures. Expand verification when you request it.',
  )
})

export const hook = defineHook({
  bypass: [],
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  scope: 'convention',
  type: 'guard',
})

void runHook(hook, import.meta.url)
