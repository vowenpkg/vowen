import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { parseCommands } from './shell-command.mts'

export interface GhCommand {
  readonly args: readonly string[]
  readonly source: 'environment' | 'sockeye'
}

function binaryName(value: string): string {
  const basename = normalizePath(value).split('/').at(-1) ?? value
  return basename.replace(/\.(?:bat|cjs|cmd|exe|mjs)$/iu, '')
}

function pnpmScriptArgs(args: readonly string[]): GhCommand | undefined {
  let index = 0
  if (args[index] === 'run') {
    index += 1
  } else if (args[index] === 'exec') {
    index += 1
    if (binaryName(args[index] ?? '') !== 'gh') {
      return undefined
    }
    return { args: args.slice(index + 1), source: 'environment' }
  }

  const script = args[index]
  if (script === 'gh') {
    return { args: args.slice(index + 1), source: 'sockeye' }
  }
  return undefined
}

export function parseGhCommands(command: string): GhCommand[] {
  const result: GhCommand[] = []
  for (const segment of parseCommands(command)) {
    if (binaryName(segment.binary) === 'gh') {
      result.push({ args: segment.args, source: 'environment' })
      continue
    }
    if (binaryName(segment.binary) !== 'pnpm') {
      continue
    }
    const invocation = pnpmScriptArgs(segment.args)
    if (invocation) {
      result.push(invocation)
    }
  }
  return result
}
