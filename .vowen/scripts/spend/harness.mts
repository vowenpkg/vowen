import process from 'node:process'

export type SpendHarness = 'codex' | 'claude' | 'unknown'

export function detectSpendHarness(
  options: {
    env?: NodeJS.ProcessEnv | undefined
    harness?: SpendHarness | undefined
  } = {},
): SpendHarness {
  const env = options.env ?? process.env
  const explicit = options.harness
  if (explicit) {
    return explicit
  }
  if (env['CODEX_THREAD_ID'] || env['CODEX_INTERNAL_ORIGINATOR']) {
    return 'codex'
  }
  if (env['CLAUDECODE'] === '1' || env['CLAUDE_CODE_ENTRYPOINT']) {
    return 'claude'
  }
  return 'unknown'
}

export function parseSpendHarness(value: unknown): SpendHarness | undefined {
  if (
    value === undefined ||
    value === 'codex' ||
    value === 'claude' ||
    value === 'unknown'
  ) {
    return value
  }
  throw new Error(
    'Spend context is invalid. Where: --harness. Saw: unsupported harness; wanted codex, claude, or unknown. Fix: select the active harness.',
  )
}
