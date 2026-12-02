export const AGENT_REPLY_WORD_LIMITS = Object.freeze({
  final: 180,
  progress: 60,
  status: 120,
} as const)

export type AgentReplyProfile = keyof typeof AGENT_REPLY_WORD_LIMITS

export const AGENT_REPLY_BUDGET_PROMPT = [
  `Default reply budgets: progress ${AGENT_REPLY_WORD_LIMITS.progress} words; status ${AGENT_REPLY_WORD_LIMITS.status} words; routine final ${AGENT_REPLY_WORD_LIMITS.final} words.`,
  'Explicit requests for detail override these defaults. Preserve material facts, limitations, and uncertainty even when they require more words.',
  'These budgets are guidance until the adapter supplies a trustworthy reply profile. Do not infer a profile or enforce a budget against combined turn text.',
].join(' ')

export const MAX_INLINE_PROSE_WORDS = 60
