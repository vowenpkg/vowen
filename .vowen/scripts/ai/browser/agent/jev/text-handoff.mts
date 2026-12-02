import type { BrowserJevNode } from './types.mts'
import { scanSecretValues } from '../../../../../../packages/ai/catalog/hooks/vowen/_shared/token-patterns.mts'

const DESTRUCTIVE_RE =
  /\b(?:delete|destroy|drop|erase|publish|revoke|terminate|transfer)\b/iu

export interface BrowserJevTextPolicy {
  readonly allowDestructivePhrase: boolean
  readonly deadlineMs: number
  readonly maxCharacters: number
}

export type BrowserJevTextGenerator = (
  request: {
    readonly instruction: string
    readonly target: Pick<BrowserJevNode, 'id' | 'name' | 'role'>
  },
  options: { readonly signal: AbortSignal },
) => Promise<unknown>

function textHandoffError(kind: 'invalid' | 'unsafe' | 'unavailable'): Error {
  return new Error(
    `Browser text handoff is ${kind}. Where: bounded text helper. Saw: rejected input or output; wanted one secret-free JSON text value. Fix: use manual text entry.`,
  )
}

function withBrowserJevTextSignal<T>(
  operation: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(textHandoffError('unavailable'))
  }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(textHandoffError('unavailable'))
    signal.addEventListener('abort', abort, { once: true })
    operation.then(
      value => {
        signal.removeEventListener('abort', abort)
        resolve(value)
      },
      () => {
        signal.removeEventListener('abort', abort)
        reject(textHandoffError('unavailable'))
      },
    )
  })
}

function validateBrowserJevTextPolicy(policy: BrowserJevTextPolicy): void {
  if (
    !Number.isSafeInteger(policy.deadlineMs) ||
    policy.deadlineMs < 1 ||
    !Number.isSafeInteger(policy.maxCharacters) ||
    policy.maxCharacters < 1
  ) {
    throw textHandoffError('invalid')
  }
}

function createBrowserJevTextRequest(
  instruction: string,
  target: BrowserJevNode,
): {
  readonly instruction: string
  readonly target: Pick<BrowserJevNode, 'id' | 'name' | 'role'>
} {
  if (scanSecretValues(instruction)) {
    throw textHandoffError('unsafe')
  }
  const request = {
    instruction: instruction.slice(0, 240),
    target: { id: target.id, name: target.name, role: target.role },
  }
  if (scanSecretValues(JSON.stringify(request))) {
    throw textHandoffError('unsafe')
  }
  return request
}

async function requestBrowserJevText(
  generator: BrowserJevTextGenerator,
  request: {
    readonly instruction: string
    readonly target: Pick<BrowserJevNode, 'id' | 'name' | 'role'>
  },
  deadlineMs: number,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(textHandoffError('unavailable')),
    deadlineMs,
  )
  timer.unref?.()
  const abort = () => controller.abort(textHandoffError('unavailable'))
  signal?.addEventListener('abort', abort, { once: true })
  try {
    if (signal?.aborted) {
      throw textHandoffError('unavailable')
    }
    return await withBrowserJevTextSignal(
      Promise.resolve().then(() =>
        generator(request, { signal: controller.signal }),
      ),
      controller.signal,
    )
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

function parseBrowserJevText(
  raw: unknown,
  policy: BrowserJevTextPolicy,
): string {
  const maximumResponseCharacters = Math.min(
    65_536,
    policy.maxCharacters * 6 + 32,
  )
  if (
    typeof raw !== 'string' ||
    raw.length > maximumResponseCharacters ||
    scanSecretValues(raw)
  ) {
    throw textHandoffError('unsafe')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw textHandoffError('invalid')
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Object.keys(parsed).length !== 1 ||
    typeof (parsed as Record<string, unknown>)['text'] !== 'string'
  ) {
    throw textHandoffError('invalid')
  }
  const text = (parsed as { text: string }).text
  if (
    text.length < 1 ||
    text.length > policy.maxCharacters ||
    scanSecretValues(text) ||
    (!policy.allowDestructivePhrase && DESTRUCTIVE_RE.test(text))
  ) {
    throw textHandoffError('unsafe')
  }
  return text
}

export async function generateBrowserJevText(
  generator: BrowserJevTextGenerator,
  instruction: string,
  target: BrowserJevNode,
  policy: BrowserJevTextPolicy,
  options: { readonly signal?: AbortSignal | undefined } = {},
): Promise<string> {
  validateBrowserJevTextPolicy(policy)
  const request = createBrowserJevTextRequest(instruction, target)
  const raw = await requestBrowserJevText(
    generator,
    request,
    policy.deadlineMs,
    options.signal,
  )
  return parseBrowserJevText(raw, policy)
}
