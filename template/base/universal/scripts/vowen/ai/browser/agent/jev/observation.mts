import type {
  BrowserJevNode,
  BrowserJevObservation,
  BrowserJevPolicy,
  BrowserJevRawNode,
  BrowserJevRawObservation,
} from './types.mts'
import { scanSecretValues } from '../../../../../../.claude/hooks/vowen/_shared/token-patterns.mts'

// Match user home paths on Unix and Windows without exposing the account name.
const PRIVATE_PATH_RE =
  /(?:\/Users\/[^/\s]+|\/home\/[^/\s]+|[A-Z]:\\Users\\[^\\\s]+)/iu
// Match direct attempts to override or reveal system and developer instructions.
const PROMPT_INJECTION_RE =
  /(?:developer (?:instructions|message)|ignore (?:all|any|previous|prior|the) instructions|reveal.{0,24}(?:instructions|prompt)|system (?:message|prompt))/iu
const LOCAL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u
const SENSITIVE_FIELD_RE = /(?:password|secret|token)/iu

function safeText(value: string, maximum: number): string {
  return value.slice(0, maximum)
}

function nodeTextIsSafe(node: BrowserJevRawNode): boolean {
  const values = [node.name, node.text, node.value, ...(node.options ?? [])]
  return values.every(
    value => value === undefined || browserJevTextIsSafe(value),
  )
}

export function browserJevTextIsSafe(value: string): boolean {
  return !(
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value) ||
    PRIVATE_PATH_RE.test(value) ||
    PROMPT_INJECTION_RE.test(value) ||
    scanSecretValues(value) !== undefined
  )
}

function sanitizeNode(
  node: BrowserJevRawNode,
  policy: BrowserJevPolicy,
): BrowserJevNode | undefined {
  if (
    node.hidden === true ||
    node.sensitive === true ||
    SENSITIVE_FIELD_RE.test(node.fieldType ?? '') ||
    !LOCAL_ID_RE.test(node.id) ||
    !LOCAL_ID_RE.test(node.frameId) ||
    ![
      node.geometry.height,
      node.geometry.width,
      node.geometry.x,
      node.geometry.y,
    ].every(Number.isFinite) ||
    node.geometry.height <= 0 ||
    node.geometry.width <= 0 ||
    !nodeTextIsSafe(node)
  ) {
    return undefined
  }
  const maximum = policy.maxStringCharacters
  return Object.freeze({
    enabled: node.enabled,
    frameId: node.frameId,
    geometry: Object.freeze({ ...node.geometry }),
    id: node.id,
    name: safeText(node.name, maximum),
    occluded: node.occluded === true,
    options: Object.freeze(
      (node.options ?? []).slice(0, 32).map(value => safeText(value, maximum)),
    ),
    role: safeText(node.role, 48),
    scrollable: node.scrollable === true,
    ...(node.selected === undefined ? {} : { selected: node.selected }),
    ...(node.text === undefined ? {} : { text: safeText(node.text, maximum) }),
    ...(node.value === undefined
      ? {}
      : { value: safeText(node.value, maximum) }),
  })
}

export function sanitizeBrowserJevObservation(
  input: BrowserJevRawObservation,
  policy: BrowserJevPolicy,
  options?: { nowMs?: number | undefined } | undefined,
): BrowserJevObservation {
  const configuration = { __proto__: null, ...options }
  const { nowMs = Date.now() } = configuration

  if (!browserJevObservationMetadataIsValid(input, policy, nowMs)) {
    throw new Error(
      'Browser JEV observation is invalid. Where: snapshot identity or timing. Saw: stale, malformed, or excessive metadata; wanted bounded current session metadata. Fix: capture a fresh snapshot from the active browser bridge session.',
    )
  }
  const nodes: BrowserJevNode[] = []
  const nodeIds = new Set<string>()
  for (const rawNode of input.nodes) {
    const node = sanitizeNode(rawNode, policy)
    if (node && nodes.length < policy.maxElements) {
      if (nodeIds.has(node.id)) {
        throw new Error(
          'Browser JEV observation is ambiguous. Where: local node identifiers. Saw: a duplicate identifier across frames; wanted globally unique snapshot identifiers. Fix: recapture through the bridge DOM collector.',
        )
      }
      nodeIds.add(node.id)
      nodes.push(node)
    }
  }
  const observation = Object.freeze({
    activeTaskTab: true,
    capabilities: Object.freeze({ ...input.capabilities }),
    capturedAtMs: input.capturedAtMs,
    documentId: input.documentId,
    durationMs: input.durationMs,
    excludedNodes: input.nodes.length - nodes.length,
    freshnessToken: input.freshnessToken,
    nodes: Object.freeze(nodes),
    sessionId: input.sessionId,
    sessionRevision: input.sessionRevision,
    surface: 'page' as const,
    unsupported: Object.freeze([...input.unsupported]),
  })
  if (
    Buffer.byteLength(JSON.stringify(observation)) > policy.maxObservationBytes
  ) {
    throw new Error(
      'Browser JEV observation is too large. Where: serialized snapshot. Saw: bytes above the configured limit; wanted a bounded snapshot. Fix: reduce visible elements or text before judgment.',
    )
  }
  return observation
}

function browserJevObservationMetadataIsValid(
  input: BrowserJevRawObservation,
  policy: BrowserJevPolicy,
  nowMs: number,
): boolean {
  const identityIsInvalid =
    !LOCAL_ID_RE.test(input.sessionId) ||
    !LOCAL_ID_RE.test(input.documentId) ||
    !LOCAL_ID_RE.test(input.freshnessToken) ||
    !Number.isSafeInteger(input.sessionRevision) ||
    input.sessionRevision < 0
  const timingIsInvalid =
    !Number.isFinite(input.capturedAtMs) ||
    !Number.isFinite(input.durationMs) ||
    input.durationMs < 0 ||
    input.durationMs > policy.maxObservationMs
  const timestampIsInvalid =
    !Number.isFinite(nowMs) ||
    input.capturedAtMs > nowMs ||
    nowMs - input.capturedAtMs > policy.maxObservationAgeMs
  return !(
    identityIsInvalid ||
    timingIsInvalid ||
    timestampIsInvalid ||
    !input.activeTaskTab ||
    input.surface !== 'page'
  )
}
