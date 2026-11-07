export type CommentAccuracy =
  | 'contradicted'
  | 'insufficient-context'
  | 'not-checkable'
  | 'supported'
export type CommentUsefulness =
  | 'adds-context'
  | 'required-metadata'
  | 'restates-code'
  | 'uncertain'

export interface CommentUnit {
  readonly attachment:
    | 'block'
    | 'declaration'
    | 'file'
    | 'statement'
    | 'uncertain'
  readonly column: number
  readonly endColumn: number
  readonly endLine: number
  readonly endOffset: number
  readonly extraction: 'ast' | 'fallback'
  readonly kind: 'block' | 'doc' | 'line'
  readonly language: string
  readonly line: number
  readonly offset: number
  readonly path: string
  readonly protected: boolean
  readonly snapshotHash: string
  readonly symbol?: string | undefined
  readonly text: string
}

export interface CommentCandidate {
  readonly accuracy: CommentAccuracy
  readonly contradictionProbability: number
  readonly evidence: readonly string[]
  readonly model?: string | undefined
  readonly sufficientContextProbability: number
  readonly unit: CommentUnit
  readonly usefulness: CommentUsefulness
  readonly usefulnessProbability: number
  readonly usage?:
    | { readonly input: number; readonly output: number }
    | undefined
  readonly verified: boolean
}
