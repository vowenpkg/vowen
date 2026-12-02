import { scanSecretValues } from '../../../../packages/ai/catalog/hooks/vowen/_shared/token-patterns.mts'
import { parseProseDocument } from '../parser/document.mts'

// Match a macOS, Linux, or Windows user-home prefix.
const PRIVATE_PATH =
  /(?:\/Users\/[^/\s]+|\/home\/[^/\s]+|[A-Z]:\\Users\\[^\\\s]+)/u
// Match transcript roles and serialized tool-result boundaries.
const TOOL_OUTPUT =
  /(?:^|\n)\s*(?:assistant|developer|system|tool|tool_result)\s*:|<\/?tool(?:_result)?>/iu

export interface EligibleToneInput {
  readonly excluded: number
  readonly reason?: string | undefined
  readonly text?: string | undefined
}

export function eligibleToneInput(
  source: string,
  options?: { maxBytes?: number | undefined } | undefined,
): EligibleToneInput {
  const configuration = { __proto__: null, ...options }
  const { maxBytes = 8192 } = configuration

  if (
    scanSecretValues(source) !== undefined ||
    PRIVATE_PATH.test(source) ||
    TOOL_OUTPUT.test(source)
  ) {
    return { excluded: source.length, reason: 'private-content' }
  }
  const document = parseProseDocument(source)
  if (document.status !== 'pass') {
    return { excluded: source.length, reason: 'unsupported-syntax' }
  }
  const excludedSpans = document.spans.filter(span =>
    ['code-fence', 'inline-code', 'quotation'].includes(span.kind),
  )
  const bytes = Buffer.from(source)
  const parts: Buffer[] = []
  let offset = 0
  for (let index = 0, { length } = excludedSpans; index < length; index += 1) {
    const span = excludedSpans[index]!
    parts.push(bytes.subarray(offset, span.startByte))
    offset = span.endByte
  }
  parts.push(bytes.subarray(offset))
  const stripped = Buffer.concat(parts).toString('utf8').trim()
  if (stripped.length === 0) {
    return { excluded: source.length, reason: 'no-eligible-prose' }
  }
  const strippedBytes = Buffer.from(stripped)
  if (strippedBytes.length > maxBytes) {
    return { excluded: source.length - maxBytes, reason: 'oversized' }
  }
  return { excluded: source.length - stripped.length, text: stripped }
}
