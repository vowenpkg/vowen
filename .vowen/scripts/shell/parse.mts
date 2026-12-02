import { parse as shellParse } from 'shell-quote'

export type ParseEntry =
  | string
  | { op: string }
  | { comment: string }
  | { glob: string }

/**
 * Tokenize a shell command while preserving operators and comments.
 */
export function parseShell(
  command: string,
  env?: Record<string, string> | ((key: string) => string | undefined),
): ParseEntry[] {
  return shellParse(command, env) as ParseEntry[]
}
