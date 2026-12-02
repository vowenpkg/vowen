import type { EvaluateJudgment } from '../typed-judgment/service.mts'

export interface SearchAction {
  readonly id: string
  readonly tool: 'find_files' | 'grep' | 'multi_grep'
  readonly query: string
  readonly patterns?: readonly string[] | undefined
}

export interface SearchEvidence {
  readonly path: string
  readonly line?: number | undefined
  readonly text: string
}

export interface SearchBackend {
  search(
    action: SearchAction,
    options: { signal: AbortSignal },
  ): Promise<readonly SearchEvidence[]>
  close(): Promise<void>
}

export interface CodeSearchInput {
  readonly query: string
  readonly root: string
  readonly signal?: AbortSignal | undefined
  readonly allowSend: boolean
}

export interface CodeSearchDependencies {
  readonly backend: SearchBackend
  readonly evaluate?: EvaluateJudgment | undefined
}

export interface CodeSearchResult {
  readonly status: 'ok' | 'partial' | 'aborted' | 'timed_out' | 'error'
  readonly strategy: 'jev' | 'fallback'
  readonly fallbackReason?: string | undefined
  readonly actions: readonly SearchAction[]
  readonly evidence: readonly SearchEvidence[]
  readonly errors: readonly string[]
  readonly rounds: number
}
