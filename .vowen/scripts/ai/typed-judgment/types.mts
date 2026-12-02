export type JudgmentJson =
  | boolean
  | null
  | number
  | string
  | JudgmentJson[]
  | { [key: string]: JudgmentJson }

export interface NoulQuestion {
  readonly criteria?:
    | { readonly false: string; readonly true: string }
    | undefined
  readonly instructions: string
  readonly statePaths: readonly string[]
  readonly type: 'noul'
}

export interface ChoiceQuestion<
  Criteria extends Readonly<{ [label: string]: string }>,
> {
  readonly criteria: Criteria
  readonly instructions: string
  readonly openSet?: true | undefined
  readonly statePaths: readonly string[]
  readonly type: 'choice'
}

export interface ScoreLevel {
  readonly label: string
  readonly score: number
  readonly situation: string
}

export interface ScoreQuestion<Levels extends readonly ScoreLevel[]> {
  readonly instructions: string
  readonly levels: Levels
  readonly statePaths: readonly string[]
  readonly type: 'score'
}

export type JudgmentQuestion =
  | ChoiceQuestion<Readonly<{ [label: string]: string }>>
  | NoulQuestion
  | ScoreQuestion<readonly ScoreLevel[]>

declare const judgmentQuestionKeyBrand: unique symbol
export type JudgmentQuestionKey = string & {
  readonly [judgmentQuestionKeyBrand]: true
}
export type JudgmentQuestions = Readonly<
  Record<JudgmentQuestionKey, JudgmentQuestion>
>

export interface NoulAnswer {
  readonly probability: number
  readonly type: 'noul'
}

export interface ChoiceAnswer<Label extends string = string> {
  readonly choice: Label
  readonly confidence: number
  readonly probabilities: Readonly<Record<Label, number>>
  readonly type: 'choice'
}

export interface ScoreAnswer<Label extends string = string> {
  readonly confidence: number
  readonly score: number
  readonly type: 'score'
  readonly weights: Readonly<Record<Label, number>>
}

export type JudgmentAnswer<Question extends JudgmentQuestion> =
  Question extends NoulQuestion
    ? NoulAnswer
    : Question extends ChoiceQuestion<infer Criteria>
      ? ChoiceAnswer<Extract<keyof Criteria, string>>
      : Question extends ScoreQuestion<infer Levels>
        ? ScoreAnswer<Levels[number]['label']>
        : never

export type JudgmentAnswers<Questions extends JudgmentQuestions> = {
  readonly [Key in keyof Questions]: JudgmentAnswer<
    Extract<Questions[Key], JudgmentQuestion>
  >
}

export type JudgmentProfileName =
  | 'compaction-v1'
  | 'explicit-v1'
  | 'hook-v1'
  | 'routing-v1'

export type JudgmentProvenance = 'compaction' | 'explicit' | 'hook' | 'routing'

export interface JudgmentRequest<Questions extends JudgmentQuestions> {
  readonly profile: JudgmentProfileName
  readonly provenance: JudgmentProvenance
  readonly questions: Questions
  readonly revision: string
  readonly state: unknown
}

export interface JudgmentUsage {
  readonly inputTokens: number
  readonly outputTokens: number
}

export interface JudgmentReceipt {
  readonly costStatus: 'unavailable'
  readonly model: string
  readonly providerRequestId?: string | undefined
  readonly usage: JudgmentUsage
  readonly usageStatus: 'provider-reported' | 'reconciled'
}

export interface JudgmentSuccess<Questions extends JudgmentQuestions> {
  readonly answers: JudgmentAnswers<Questions>
  readonly ok: true
  readonly receipt: JudgmentReceipt
}

export interface JudgmentUnavailable {
  readonly code: JudgmentErrorCode
  readonly ok: false
  readonly requestId?: string | undefined
  readonly retryAfterMs?: number | undefined
  readonly status:
    | 'cooldown'
    | 'disabled'
    | 'refused'
    | 'unavailable'
    | 'unconfigured'
}

export type JudgmentResult<Questions extends JudgmentQuestions> =
  | JudgmentSuccess<Questions>
  | JudgmentUnavailable

export type JudgmentErrorCode =
  | 'aborted'
  | 'budget_exhausted'
  | 'disabled'
  | 'invalid_request'
  | 'invalid_response'
  | 'provider_unavailable'
  | 'refused'
  | 'timed_out'
  | 'unconfigured'

export interface JudgmentProfile {
  readonly deadlineMs: number
  readonly maxAttempts: 1
  readonly maxQuestions: number
  readonly maxStateBytes: number
}

export interface JudgmentEvaluationOptions {
  readonly signal?: AbortSignal | undefined
}

export interface JudgmentProviderResponse {
  readonly body: Uint8Array
  readonly headers: Headers
  readonly status: number
}

export interface JudgmentTransportRequest {
  readonly body: string
  readonly profile: JudgmentProfileName
  readonly provenance: JudgmentProvenance
  readonly revision: string
  readonly signal: AbortSignal
}

export type JudgmentTransport = (
  request: JudgmentTransportRequest,
) => Promise<JudgmentProviderResponse>
