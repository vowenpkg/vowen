import type { JudgmentErrorCode } from './types.mts'

export class JudgmentError extends Error {
  readonly code: JudgmentErrorCode
  readonly dispatchStarted?: boolean | undefined
  readonly requestId?: string | undefined
  readonly retryAfterMs?: number | undefined

  constructor(
    code: JudgmentErrorCode,
    options: {
      readonly requestId?: string | undefined
      readonly retryAfterMs?: number | undefined
      readonly dispatchStarted?: boolean | undefined
    } = {},
  ) {
    super(code)
    this.name = 'JudgmentError'
    this.code = code
    this.dispatchStarted = options.dispatchStarted
    this.requestId = options.requestId
    this.retryAfterMs = options.retryAfterMs
  }
}

export function sanitizeJudgmentRequestId(
  value: string | null | undefined,
): string | undefined {
  if (value === null || value === undefined) {
    return undefined
  }
  const bounded = value.slice(0, 128)
  return /^[a-zA-Z0-9._:-]+$/u.test(bounded) ? bounded : undefined
}
