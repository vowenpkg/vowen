import { parse as shellQuoteParse } from 'shell-quote'

export type ParseEntry =
  | string
  | { op: string }
  | { comment: string }
  | { glob: string }
  | null

export function parseShell(
  command: string,
  env?: Record<string, string> | ((key: string) => string | undefined),
): ParseEntry[] {
  return shellQuoteParse(command, env) as ParseEntry[]
}
