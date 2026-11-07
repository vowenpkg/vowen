import { lstat } from 'node:fs/promises'
import process from 'node:process'

import { browserBridgeCompatibilityIsSupported } from './compatibility.mts'
import { discoverBrowserBridgeEndpoints } from './endpoint-discovery.mts'
import { withBrowserBridgeEndpoint } from './native/endpoint.mts'
import { BROWSER_BRIDGE_PROTOCOL_VERSION } from './protocol.mts'
import { aggregateBrowserBridgeStatus } from './transport-status.mts'
import type {
  BrowserBridgeRequest,
  BrowserBridgeResponse,
} from './protocol.mts'
import type { BrowserBridgeDiscoveredEndpoint } from './endpoint-discovery.mts'

const BROWSER_BRIDGE_PROBE_CONCURRENCY = 4
const BROWSER_BRIDGE_DEFAULT_TIMEOUT_MS = 15_000
const BROWSER_BRIDGE_PROBE_TIMEOUT_MS = 1000

type SendOnce = (
  request: BrowserBridgeRequest,
  socketPath: string,
  options?: { timeoutMs?: number | undefined } | undefined,
) => Promise<BrowserBridgeResponse>

interface RouteConfig {
  sourceFingerprint: string
  timeoutMs?: number | undefined
}

interface BrowserBridgeProbe {
  endpoint: BrowserBridgeDiscoveredEndpoint
  response: BrowserBridgeResponse
  browserIds: string[]
}

interface BrowserBridgeRouteInspection {
  deadEndpoints: boolean
  probes: BrowserBridgeProbe[]
}

async function inspectBrowserBridgeRoutes(
  request: BrowserBridgeRequest,
  config: RouteConfig,
  deadline: number,
  attempt: number,
  sendOnce: SendOnce,
): Promise<BrowserBridgeRouteInspection | true> {
  if (remainingBrowserBridgeTime(deadline) <= 0) {
    throw browserBridgeTimeoutError()
  }
  let endpoints: BrowserBridgeDiscoveredEndpoint[]
  try {
    endpoints = await discoverBrowserBridgeEndpoints(config.sourceFingerprint)
  } catch (error) {
    if (
      attempt === 0 &&
      hasCode(error, ['KEEL_BROWSER_DISCOVERY_ENDPOINT_TRANSIENT'])
    ) {
      return true
    }
    throw error
  }
  const inspection = await probeEndpoints(
    endpoints,
    config.sourceFingerprint,
    request.requestId,
    deadline,
    sendOnce,
  )
  if (remainingBrowserBridgeTime(deadline) <= 0) {
    throw browserBridgeTimeoutError()
  }
  if (
    inspection.probes.filter(probe => probe.browserIds.length > 0).length > 16
  ) {
    throw browserBridgeRoutingError(
      'KEEL_BROWSER_DISCOVERY_ENDPOINT_LIMIT',
      'Browser bridge runtime has more than 16 ready endpoints.',
    )
  }
  return inspection
}

function selectBrowserBridgeRoute(
  request: BrowserBridgeRequest,
  inspection: BrowserBridgeRouteInspection,
  attempt: number,
): BrowserBridgeProbe | true {
  try {
    return selectBrowserBridgeEndpoint(request, inspection.probes)
  } catch (error) {
    if (
      attempt === 0 &&
      inspection.deadEndpoints &&
      hasCode(error, ['BROWSER_NOT_CONNECTED'])
    ) {
      return true
    }
    throw error
  }
}

async function sendToSelectedBrowserBridgeEndpoint(
  request: BrowserBridgeRequest,
  selected: BrowserBridgeProbe,
  deadline: number,
  attempt: number,
  sendOnce: SendOnce,
): Promise<BrowserBridgeResponse | true> {
  try {
    await recheckBrowserBridgeEndpoint(selected.endpoint)
    const remaining = remainingBrowserBridgeTime(deadline)
    if (remaining <= 0) {
      throw browserBridgeTimeoutError()
    }
    return await sendOnce(request, selected.endpoint.path, {
      timeoutMs: remaining,
    })
  } catch (error) {
    if (attempt === 0 && isPreWriteUnavailable(error)) {
      return true
    }
    throw error
  }
}

async function routeBrowserBridgeRequestAttempt(
  request: BrowserBridgeRequest,
  config: RouteConfig,
  deadline: number,
  attempt: number,
  sendOnce: SendOnce,
): Promise<BrowserBridgeResponse | true> {
  const inspection = await inspectBrowserBridgeRoutes(
    request,
    config,
    deadline,
    attempt,
    sendOnce,
  )
  if (inspection === true) {
    return true
  }
  if (request.operation === 'browser.status') {
    if (
      inspection.probes.length === 0 &&
      inspection.deadEndpoints &&
      attempt === 0
    ) {
      return true
    }
    return aggregateBrowserBridgeStatus(
      request.requestId,
      config.sourceFingerprint,
      inspection.probes,
    )
  }
  const selected = selectBrowserBridgeRoute(request, inspection, attempt)
  if (selected === true) {
    return true
  }
  return await sendToSelectedBrowserBridgeEndpoint(
    request,
    selected,
    deadline,
    attempt,
    sendOnce,
  )
}

export async function routeBrowserBridgeRequest(
  request: BrowserBridgeRequest,
  config: RouteConfig,
  sendOnce: SendOnce,
): Promise<BrowserBridgeResponse> {
  const deadline =
    Date.now() + (config.timeoutMs ?? BROWSER_BRIDGE_DEFAULT_TIMEOUT_MS)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await routeBrowserBridgeRequestAttempt(
      request,
      config,
      deadline,
      attempt,
      sendOnce,
    )
    if (result === true) {
      continue
    }
    return result
  }
  throw browserBridgeRoutingError(
    'BROWSER_BRIDGE_RETRY_EXHAUSTED',
    'Browser bridge endpoint selection did not complete.',
  )
}

async function probeEndpoints(
  endpoints: BrowserBridgeDiscoveredEndpoint[],
  sourceFingerprint: string,
  requestId: string,
  deadline: number,
  sendOnce: SendOnce,
): Promise<{ probes: BrowserBridgeProbe[]; deadEndpoints: boolean }> {
  const probes: Array<BrowserBridgeProbe | undefined> = Array.from(
    { length: endpoints.length },
    (): BrowserBridgeProbe | undefined => undefined,
  )
  let nextEndpoint = 0
  let deadEndpoints = false
  async function probeNext(): Promise<void> {
    while (nextEndpoint < endpoints.length) {
      if (remainingBrowserBridgeTime(deadline) <= 0) {
        return
      }
      const endpointIndex = nextEndpoint++
      const endpoint = endpoints[endpointIndex]
      if (!endpoint) {
        return
      }
      try {
        await recheckBrowserBridgeEndpoint(endpoint)
      } catch (error) {
        if (hasCode(error, ['ENOENT'])) {
          deadEndpoints = true
          continue
        }
        throw error
      }
      const remaining = remainingBrowserBridgeTime(deadline)
      if (remaining <= 0) {
        return
      }
      try {
        const response = await sendOnce(
          {
            operation: 'browser.status',
            payload: {},
            protocolVersion: BROWSER_BRIDGE_PROTOCOL_VERSION,
            requestId: `${requestId}-${endpointIndex + 1}`,
          },
          endpoint.path,
          {
            timeoutMs: Math.min(BROWSER_BRIDGE_PROBE_TIMEOUT_MS, remaining),
          },
        )
        probes[endpointIndex] = {
          endpoint,
          response,
          browserIds: validateBrowserBridgeStatus(response, sourceFingerprint),
        }
      } catch (error) {
        if (isDeadEndpoint(error)) {
          deadEndpoints = true
          try {
            await pruneStaleEndpoint(endpoint)
          } catch (cleanupError) {
            if (!hasCode(cleanupError, ['EEXIST'])) {
              throw cleanupError
            }
          }
          continue
        }
        throw error
      }
    }
  }
  const results = await Promise.allSettled(
    Array.from(
      { length: Math.min(BROWSER_BRIDGE_PROBE_CONCURRENCY, endpoints.length) },
      () => probeNext(),
    ),
  )
  const failure = results.find(result => result.status === 'rejected')
  if (failure?.status === 'rejected') {
    throw failure.reason
  }
  const responsive = probes.filter(
    (probe): probe is BrowserBridgeProbe => probe !== undefined,
  )
  verifyProbeConsistency(responsive)
  return { probes: responsive, deadEndpoints }
}

async function pruneStaleEndpoint(
  endpoint: BrowserBridgeDiscoveredEndpoint,
): Promise<void> {
  let current
  try {
    current = await lstat(endpoint.path)
  } catch (error) {
    if (hasCode(error, ['ENOENT'])) {
      return
    }
    throw error
  }
  if (
    current.dev !== endpoint.dev ||
    current.ino !== endpoint.ino ||
    !current.isKeel() ||
    current.uid !== process.getuid?.() ||
    (current.mode & 0o777) !== 0o600
  ) {
    throw browserBridgeRoutingError(
      'KEEL_BROWSER_DISCOVERY_ENDPOINT_CHANGED',
      'Browser bridge endpoint changed before stale cleanup.',
    )
  }
  await withBrowserBridgeEndpoint(endpoint.path, async () => undefined)
}

async function recheckBrowserBridgeEndpoint(
  endpoint: BrowserBridgeDiscoveredEndpoint,
): Promise<void> {
  const info = await lstat(endpoint.path)
  if (
    !info.isKeel() ||
    info.dev !== endpoint.dev ||
    info.ino !== endpoint.ino ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o777) !== 0o600
  ) {
    throw browserBridgeRoutingError(
      'KEEL_BROWSER_DISCOVERY_ENDPOINT_CHANGED',
      'Browser bridge endpoint changed before connection.',
    )
  }
}

function validateBrowserBridgeStatus(
  response: BrowserBridgeResponse,
  sourceFingerprint: string,
): string[] {
  if (!response.ok) {
    throw browserBridgeRoutingError(
      'BROWSER_BRIDGE_STATUS_FAILED',
      'A responsive browser bridge endpoint rejected its status probe.',
    )
  }
  const result = response.result
  if (
    !result ||
    !Array.isArray(result['browserIds']) ||
    !result['browserIds'].every(browserId => typeof browserId === 'string') ||
    result['sourceFingerprint'] !== sourceFingerprint ||
    result['protocolVersion'] !== BROWSER_BRIDGE_PROTOCOL_VERSION ||
    (result['fingerprint'] !== undefined &&
      (typeof result['fingerprint'] !== 'string' || !result['fingerprint'])) ||
    !browserBridgeCompatibilityIsSupported(result['compatibility'])
  ) {
    throw browserBridgeRoutingError(
      'BROWSER_BRIDGE_INCOMPATIBLE_HOST',
      'A responsive browser bridge endpoint has an incompatible identity or protocol.',
    )
  }
  const browserIds = result['browserIds']
  if (browserIds.length > 0 && typeof result['fingerprint'] !== 'string') {
    throw browserBridgeRoutingError(
      'BROWSER_BRIDGE_INCOMPATIBLE_HOST',
      'A connected browser bridge endpoint has no extension fingerprint.',
    )
  }
  if (new Set(browserIds).size !== browserIds.length) {
    throw browserBridgeRoutingError(
      'BROWSER_BRIDGE_AMBIGUOUS_BROWSER',
      'A browser bridge endpoint reports the same browser more than once.',
    )
  }
  return browserIds
}

function verifyProbeConsistency(probes: BrowserBridgeProbe[]): void {
  const first = probes[0]?.response
  if (!first?.ok || !first.result) {
    return
  }
  const firstResult = first.result
  const firstReady = probes.find(probe => probe.browserIds.length > 0)?.response
    .result
  const remainingProbes = probes.slice(1)
  for (let i = 0, { length } = remainingProbes; i < length; i += 1) {
    const probe = remainingProbes[i]!
    if (!probe.response.ok || !probe.response.result) {
      continue
    }
    const result = probe.response.result
    if (
      result['sourceFingerprint'] !== firstResult['sourceFingerprint'] ||
      result['protocolVersion'] !== firstResult['protocolVersion'] ||
      compatibilityIdentity(result['compatibility']) !==
        compatibilityIdentity(firstResult['compatibility'])
    ) {
      throw browserBridgeRoutingError(
        'BROWSER_BRIDGE_IDENTITY_MISMATCH',
        'Responsive browser bridge endpoints report different identities.',
      )
    }
    if (
      probe.browserIds.length > 0 &&
      firstReady &&
      result['fingerprint'] !== firstReady['fingerprint']
    ) {
      throw browserBridgeRoutingError(
        'BROWSER_BRIDGE_IDENTITY_MISMATCH',
        'Responsive browser bridge endpoints report different identities.',
      )
    }
  }
}

function compatibilityIdentity(value: unknown): string {
  if (!browserBridgeCompatibilityIsSupported(value)) {
    return ''
  }
  return [
    value.protocolVersion,
    value.securityVersion,
    value.capabilities.toSorted().join(','),
  ].join(':')
}

function selectBrowserBridgeEndpoint(
  request: BrowserBridgeRequest,
  probes: BrowserBridgeProbe[],
): BrowserBridgeProbe {
  const browserId = request.payload['browserId']
  if (typeof browserId !== 'string') {
    throw browserBridgeRoutingError(
      'BROWSER_NOT_CONNECTED',
      'No browser is selected for this browser bridge request.',
    )
  }
  const matches = probes.filter(probe => probe.browserIds.includes(browserId))
  if (matches.length === 0) {
    throw browserBridgeRoutingError(
      'BROWSER_NOT_CONNECTED',
      'The selected browser is not connected to a browser bridge endpoint.',
    )
  }
  if (matches.length > 1) {
    throw browserBridgeRoutingError(
      'BROWSER_BRIDGE_AMBIGUOUS_BROWSER',
      'The selected browser is connected to more than one browser bridge endpoint.',
    )
  }
  return matches[0]!
}

function isDeadEndpoint(error: unknown): boolean {
  return hasCode(error, ['ECONNREFUSED', 'ENOENT'])
}

function isPreWriteUnavailable(error: unknown): boolean {
  return (
    error instanceof Error &&
    (!('writeAttempted' in error) || error.writeAttempted === false) &&
    isDeadEndpoint(error)
  )
}

function hasCode(error: unknown, codes: string[]): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    codes.includes(error.code as string)
  )
}

function browserBridgeRoutingError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

function remainingBrowserBridgeTime(deadline: number): number {
  return deadline - Date.now()
}

function browserBridgeTimeoutError(): Error {
  return browserBridgeRoutingError(
    'BROWSER_BRIDGE_TIMEOUT',
    'Browser bridge request timed out before a response completed.',
  )
}
