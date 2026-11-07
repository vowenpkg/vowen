export type JsonRecord = Record<string, unknown>

export type ToolCall = {
  callIndex: number
  id: string
  localId: string
  name: string
  pinned: boolean
  result: JsonRecord
  resultIndex: number
  resultText: string
}

export type IndexedToolCall = { call: ToolCall; index: number }

export interface JevCompactionOptions {
  readonly cooldownMs?: number | undefined
  readonly evaluate?: JevJudgmentEvaluator | undefined
  readonly maxConcurrency?: number | undefined
  readonly maxCooldownEntries?: number | undefined
  readonly now?: (() => number) | undefined
  readonly signal?: AbortSignal | undefined
}

export type JevJudgmentEvaluator = (
  state: JsonRecord,
  calls: IndexedToolCall[],
  signal: AbortSignal,
) => Promise<JsonRecord>

export type JevCompactor = (
  parsed: Record<string, unknown>,
) => Promise<Record<string, unknown>>
