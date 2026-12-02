import { readTypeSafeLoopbackCapability } from '../balancer/loopback-auth.mts'
import { TYPESAFE_LOCAL_BASE_URL } from '../balancer/typesafe/client.mts'
import {
  readTypeSafeResponse,
  TYPESAFE_JUDGMENT_PREFIX,
} from '../balancer/typesafe/protocol.mts'
import { JudgmentError } from './errors.mts'
import { JUDGMENT_PROFILES, JUDGMENT_RESPONSE_LIMIT_BYTES } from './policy.mts'
import { createJudgmentService } from './service.mts'
import type {
  JudgmentEvaluationOptions,
  JudgmentQuestions,
  JudgmentRequest,
  JudgmentTransport,
} from './types.mts'

export interface JudgmentClientOptions {
  readonly fetch?: typeof globalThis.fetch | undefined
  readonly readCapability?: (() => Promise<string | undefined>) | undefined
}

function withSignal<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason)
  }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    operation.then(
      value => {
        signal.removeEventListener('abort', abort)
        resolve(value)
      },
      error => {
        signal.removeEventListener('abort', abort)
        reject(error)
      },
    )
  })
}

export function createLoopbackJudgmentClient(
  options: JudgmentClientOptions = {},
) {
  return async function runJudgment<Questions extends JudgmentQuestions>(
    request: JudgmentRequest<Questions>,
    evaluation: JudgmentEvaluationOptions = {},
  ) {
    if (evaluation.signal?.aborted) {
      throw new JudgmentError('aborted')
    }
    const profile = JUDGMENT_PROFILES[request.profile]
    if (profile === undefined) {
      throw new JudgmentError('invalid_request')
    }
    const controller = new AbortController()
    const timeout = setTimeout(
      () => controller.abort(new JudgmentError('timed_out')),
      profile.deadlineMs,
    )
    timeout.unref?.()
    const abort = () =>
      controller.abort(
        evaluation.signal?.reason ?? new JudgmentError('aborted'),
      )
    evaluation.signal?.addEventListener('abort', abort, { once: true })
    try {
      const capability = await withSignal(
        (options.readCapability ?? readTypeSafeLoopbackCapability)(),
        controller.signal,
      )
      if (capability === undefined) {
        return {
          __proto__: null,
          code: 'unconfigured' as const,
          ok: false as const,
          status: 'unconfigured' as const,
        }
      }
      const transport: JudgmentTransport = async metadata => {
        const response = await (options.fetch ?? globalThis.fetch)(
          `${TYPESAFE_LOCAL_BASE_URL}${TYPESAFE_JUDGMENT_PREFIX}/${metadata.profile}`,
          {
            body: metadata.body,
            cache: 'no-store',
            headers: {
              authorization: `Bearer ${capability}`,
              'content-type': 'application/json',
              'x-vowen-judgment-provenance': metadata.provenance,
              'x-vowen-judgment-revision': metadata.revision,
            },
            method: 'POST',
            redirect: 'error',
            signal: metadata.signal,
          },
        )
        const body = await readTypeSafeResponse(
          response,
          JUDGMENT_RESPONSE_LIMIT_BYTES,
        )
        return {
          __proto__: null,
          body,
          headers: response.headers,
          status: response.status,
        }
      }
      return await createJudgmentService({ budget: false, transport })(
        request,
        {
          signal: controller.signal,
        },
      )
    } catch (error) {
      if (controller.signal.aborted) {
        const reason = controller.signal.reason
        throw reason instanceof JudgmentError
          ? reason
          : new JudgmentError(
              evaluation.signal?.aborted ? 'aborted' : 'timed_out',
            )
      }
      throw error
    } finally {
      clearTimeout(timeout)
      evaluation.signal?.removeEventListener('abort', abort)
    }
  }
}

const defaultJudgmentClient = createLoopbackJudgmentClient()

export function evaluateJudgment<Questions extends JudgmentQuestions>(
  request: JudgmentRequest<Questions>,
  options?: JudgmentEvaluationOptions | undefined,
) {
  return defaultJudgmentClient(request, options)
}
