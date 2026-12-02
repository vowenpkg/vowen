import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type {
  ClientRequest,
  IncomingMessage,
  OutgoingHttpHeaders,
  Server,
  ServerResponse,
} from 'node:http'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { Readable } from 'node:stream'
import test, { beforeEach, describe, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { FailoverCandidate } from '../../../../../.vowen/scripts/ai/balancer/failover/index.mts'
import type { FailoverAttempt } from '../../../../../.vowen/scripts/ai/balancer/failover/candidate.mts'
import type { replaceImageInputs } from '../../../../../.vowen/scripts/ai/balancer/image/inputs.mts'
import type { BalancerRefreshController } from '../../../../../.vowen/scripts/ai/balancer/refresh/runtime.mts'
import type { BalancerRefreshHealth } from '../../../../../.vowen/scripts/ai/balancer/refresh/state.mts'
import type {
  BalancerRequestBody,
  BalancerRequestPrimary,
} from '../../../../../.vowen/scripts/ai/balancer/request/facts.mts'
import type { BalancerRoute } from '../../../../../.vowen/scripts/ai/balancer/request/route.mts'
import type { BalancerUpdatePolicy } from '../../../../../.vowen/scripts/ai/balancer/refresh/source.mts'
import type {
  BalancerUpstream,
  UpstreamAddress,
} from '../../../../../.vowen/scripts/ai/balancer/transport.mts'
import type { TypeSafeDispatchOptions } from '../../../../../.vowen/scripts/ai/balancer/typesafe/dispatch.mts'
import type { UpstreamHead } from '../../../../../.vowen/scripts/ai/balancer/upstream/head.mts'
import type { UsageEntry } from '../../../../../.vowen/scripts/ai/balancer/usage-ledger.mts'
import {
  PROVIDER_ANTHROPIC,
  PROVIDER_FIREWORKS,
  PROVIDER_SYNTHETIC,
} from '../../../../../.vowen/scripts/spend/offload.mts'

interface MockRequest extends EventEmitter {
  bodyChunks: Buffer[]
  destroyed: boolean
  destroy: () => void
  end: (chunk?: Buffer | string) => void
}

interface MockResponse extends EventEmitter {
  headers: OutgoingHttpHeaders
  resume: () => void
  statusCode?: number | undefined
}

interface ProxyMockState {
  buildFailoverAttempt?:
    | ((config: unknown) => Promise<FailoverAttempt | undefined>)
    | undefined
  buildFailoverLadder?:
    | ((...args: unknown[]) => FailoverCandidate[])
    | undefined
  buildImageRetryBody?:
    | ((...args: unknown[]) => Promise<Buffer | undefined>)
    | undefined
  buildUpstreamHead?: ((config: unknown) => Promise<UpstreamHead>) | undefined
  canUseTrainingModels?: (() => boolean) | undefined
  createBalancerImageAssessor?:
    | (() => Parameters<typeof replaceImageInputs>[1])
    | undefined
  createBalancerRefresh?:
    | ((config: {
        notify?: (message: string) => void
        onDrain?: () => void
        onIdle: () => void
        policy: BalancerUpdatePolicy
        supervised: boolean
      }) => Promise<BalancerRefreshController>)
    | undefined
  declaredPurpose?: (() => 'config-repair' | 'general') | undefined
  discoverUpstream?:
    | ((
        probe: (upstream: UpstreamAddress) => Promise<boolean>,
      ) => Promise<UpstreamAddress>)
    | undefined
  dispatchResponsesRequest?:
    | ((
        req: IncomingMessage,
        res: ServerResponse,
        handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
        options?: { maxBodyBytes?: number | undefined },
      ) => Promise<void>)
    | undefined
  dispatchTypeSafeRequest?:
    | ((
        req: IncomingMessage,
        res: ServerResponse,
        options?: TypeSafeDispatchOptions,
      ) => Promise<boolean>)
    | undefined
  filterLadderForPurpose?:
    | ((
        ladder: readonly FailoverCandidate[],
        purpose: 'config-repair' | 'general',
      ) => readonly FailoverCandidate[])
    | undefined
  filterLadderForTrainingPolicy?:
    | ((ladder: readonly FailoverCandidate[]) => readonly FailoverCandidate[])
    | undefined
  getTrainingBlockReason?: (() => string | undefined) | undefined
  isCompactionRequest?:
    | ((parsed: Record<string, unknown>) => boolean)
    | undefined
  logs: Array<{ level: string; message: string }>
  looksLikeContextLimitError?: ((text: string) => boolean) | undefined
  looksLikeImageError?: ((text: string) => boolean) | undefined
  looksLikeModelNotFound?: ((text: string) => boolean) | undefined
  mapToPrimaryModel?:
    | ((model: string, primary: BalancerUpstream) => string | undefined)
    | undefined
  modelTrainsOnData?: ((model: string) => boolean) | undefined
  openAIErrorToAnthropic?:
    | ((err: unknown) => Record<string, unknown> | undefined)
    | undefined
  orderLadderByContext?:
    | ((
        ladder: readonly FailoverCandidate[],
        tokens: number,
      ) => readonly FailoverCandidate[])
    | undefined
  parsePortArg?: ((argv: string[], fallback: number) => number) | undefined
  primaryRungVerdict?:
    | ((
        primary: BalancerUpstream,
        model: string,
      ) => { admitted: boolean; reason?: string })
    | undefined
  providerModelFromBody?:
    | ((body: Buffer, original?: { body: Buffer; model: unknown }) => unknown)
    | undefined
  readBalancerRequestBody?:
    | ((body: Buffer) => Promise<BalancerRequestBody>)
    | undefined
  readBody?:
    | ((
        req: IncomingMessage,
        options?: { maxBytes?: number | undefined },
      ) => Promise<Buffer | undefined>)
    | undefined
  recordedUsage: UsageEntry[]
  refuseBlockedProviderRequest?:
    | ((res: ServerResponse, ...refs: unknown[]) => boolean)
    | undefined
  requestForUpstream?:
    | ((
        upstream: UpstreamAddress,
      ) => (
        options: Record<string, unknown>,
        cb: (res: IncomingMessage) => void,
      ) => ClientRequest)
    | undefined
  resolveBalancerRequestPrimary?:
    | ((config: BalancerRequestBody) => BalancerRequestPrimary)
    | undefined
  resolveBalancerRoute?:
    | ((config: unknown) => Promise<BalancerRoute>)
    | undefined
  sendUpstreamResponse?:
    | ((
        upstreamRes: IncomingMessage,
        res: ServerResponse,
        options: {
          onUsage?: (served: Record<string, unknown>) => void
          provider?: string
          requestedModel?: string | undefined
          streamed: boolean
          translate: boolean
        },
      ) => void)
    | undefined
  serviceOwnsProcess?: ((pid: number) => Promise<boolean>) | undefined
  shouldFailover?: ((status: number) => boolean) | undefined
  startMemorySentinel?: (() => void) | undefined
  warnOnTrainingRung?: ((info: unknown) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.proxy.test.mocks')
const mockState: ProxyMockState = {
  logs: [],
  recordedUsage: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const BALANCER_DIR = path.resolve(process.cwd(), '.vowen/scripts/ai/balancer')
const AI_DIR = path.resolve(process.cwd(), '.vowen/scripts/ai')
const PROCESS_DIR = path.resolve(process.cwd(), '.vowen/scripts/process')

const TARGET_URL = pathToFileURL(path.join(BALANCER_DIR, 'proxy.mts')).href
const MOCK_QUERY = '?proxy-test-mock=1'

function urlFor(dir: string, rel: string): string {
  return pathToFileURL(path.join(dir, rel)).href
}

const POLICY_URL = urlFor(BALANCER_DIR, 'request/policy.mts')
const FACTS_URL = urlFor(BALANCER_DIR, 'request/facts.mts')
const ROUTE_URL = urlFor(BALANCER_DIR, 'request/route.mts')
const RESPONSES_DISPATCH_URL = urlFor(BALANCER_DIR, 'responses/dispatch.mts')
const TYPESAFE_DISPATCH_URL = urlFor(BALANCER_DIR, 'typesafe/dispatch.mts')
const REFRESH_RUNTIME_URL = urlFor(BALANCER_DIR, 'refresh/runtime.mts')
const SERVICE_URL = urlFor(BALANCER_DIR, 'service/index.mts')
const SCRIPT_OUTPUT_URL = urlFor(PROCESS_DIR, 'script-output.mts')
const INFRA_URL = urlFor(AI_DIR, 'infra.mts')
const IMAGE_ASSESSOR_URL = urlFor(BALANCER_DIR, 'image/assessor.mts')
const OPENAI_TO_ANTHROPIC_URL = urlFor(BALANCER_DIR, 'openai-to-anthropic.mts')
const ROUTING_URL = urlFor(BALANCER_DIR, 'routing.mts')
const FAILOVER_URL = urlFor(BALANCER_DIR, 'failover/index.mts')
const FAILOVER_CANDIDATE_URL = urlFor(BALANCER_DIR, 'failover/candidate.mts')
const CONTEXT_BUDGET_URL = urlFor(BALANCER_DIR, 'context-budget.mts')
const TRAINING_WARNING_URL = urlFor(BALANCER_DIR, 'training-warning.mts')
const RUNG_POLICY_URL = urlFor(BALANCER_DIR, 'rung-policy.mts')
const USAGE_LEDGER_URL = urlFor(BALANCER_DIR, 'usage-ledger.mts')
const TRAINING_POLICY_URL = urlFor(AI_DIR, 'model/training-policy.mts')
const TRANSPORT_URL = urlFor(BALANCER_DIR, 'transport.mts')
const UPSTREAM_HEAD_URL = urlFor(BALANCER_DIR, 'upstream/head.mts')
const MEMORY_SENTINEL_URL = urlFor(BALANCER_DIR, 'memory-sentinel.mts')

const STATE_EXPR = `globalThis[Symbol.for('vowen.proxy.test.mocks')]`

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${POLICY_URL}${MOCK_QUERY}`,
    `
import * as real from '${POLICY_URL}'
const state = ${STATE_EXPR}
export function providerModelFromBody(body, original) {
  return state.providerModelFromBody ? state.providerModelFromBody(body, original) : real.providerModelFromBody(body, original)
}
export function refuseBlockedProviderRequest(res, ...refs) {
  return state.refuseBlockedProviderRequest ? state.refuseBlockedProviderRequest(res, ...refs) : real.refuseBlockedProviderRequest(res, ...refs)
}
`,
  ],
  [
    `${FACTS_URL}${MOCK_QUERY}`,
    `
import * as real from '${FACTS_URL}'
const state = ${STATE_EXPR}
export async function readBalancerRequestBody(body) {
  return state.readBalancerRequestBody ? state.readBalancerRequestBody(body) : real.readBalancerRequestBody(body)
}
export function resolveBalancerRequestPrimary(config) {
  return state.resolveBalancerRequestPrimary ? state.resolveBalancerRequestPrimary(config) : real.resolveBalancerRequestPrimary(config)
}
`,
  ],
  [
    `${ROUTE_URL}${MOCK_QUERY}`,
    `
import * as real from '${ROUTE_URL}'
const state = ${STATE_EXPR}
export async function resolveBalancerRoute(config) {
  return state.resolveBalancerRoute ? state.resolveBalancerRoute(config) : real.resolveBalancerRoute(config)
}
`,
  ],
  [
    `${RESPONSES_DISPATCH_URL}${MOCK_QUERY}`,
    `
import * as real from '${RESPONSES_DISPATCH_URL}'
const state = ${STATE_EXPR}
export async function dispatchResponsesRequest(req, res, handler, options) {
  return state.dispatchResponsesRequest ? state.dispatchResponsesRequest(req, res, handler, options) : real.dispatchResponsesRequest(req, res, handler, options)
}
`,
  ],
  [
    `${TYPESAFE_DISPATCH_URL}${MOCK_QUERY}`,
    `
import * as real from '${TYPESAFE_DISPATCH_URL}'
const state = ${STATE_EXPR}
export async function dispatchTypeSafeRequest(req, res, options) {
  return state.dispatchTypeSafeRequest ? state.dispatchTypeSafeRequest(req, res, options) : real.dispatchTypeSafeRequest(req, res, options)
}
`,
  ],
  [
    `${REFRESH_RUNTIME_URL}${MOCK_QUERY}`,
    `
import * as real from '${REFRESH_RUNTIME_URL}'
const state = ${STATE_EXPR}
export async function createBalancerRefresh(config) {
  return state.createBalancerRefresh ? state.createBalancerRefresh(config) : real.createBalancerRefresh(config)
}
`,
  ],
  [
    `${SERVICE_URL}${MOCK_QUERY}`,
    `
import * as real from '${SERVICE_URL}'
const state = ${STATE_EXPR}
export async function serviceOwnsProcess(pid) {
  return state.serviceOwnsProcess ? state.serviceOwnsProcess(pid) : real.serviceOwnsProcess(pid)
}
`,
  ],
  [
    `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`,
    `
const state = ${STATE_EXPR}
export function getScriptLogger() {
  return {
    info: msg => state.logs.push({ level: 'info', message: msg }),
    warn: msg => state.logs.push({ level: 'warn', message: msg }),
    error: msg => state.logs.push({ level: 'error', message: msg }),
    log: msg => state.logs.push({ level: 'log', message: msg }),
    success: msg => state.logs.push({ level: 'success', message: msg }),
    fail: msg => state.logs.push({ level: 'fail', message: msg }),
  }
}
`,
  ],
  [
    `${INFRA_URL}${MOCK_QUERY}`,
    `
import * as real from '${INFRA_URL}'
const state = ${STATE_EXPR}
export function parsePortArg(argv, fallback) {
  return state.parsePortArg ? state.parsePortArg(argv, fallback) : real.parsePortArg(argv, fallback)
}
`,
  ],
  [
    `${IMAGE_ASSESSOR_URL}${MOCK_QUERY}`,
    `
import * as real from '${IMAGE_ASSESSOR_URL}'
const state = ${STATE_EXPR}
export function createBalancerImageAssessor() {
  return state.createBalancerImageAssessor ? state.createBalancerImageAssessor() : real.createBalancerImageAssessor()
}
`,
  ],
  [
    `${OPENAI_TO_ANTHROPIC_URL}${MOCK_QUERY}`,
    `
import * as real from '${OPENAI_TO_ANTHROPIC_URL}'
const state = ${STATE_EXPR}
export function looksLikeContextLimitError(text) {
  return state.looksLikeContextLimitError ? state.looksLikeContextLimitError(text) : real.looksLikeContextLimitError(text)
}
export function openAIErrorToAnthropic(err) {
  return state.openAIErrorToAnthropic ? state.openAIErrorToAnthropic(err) : real.openAIErrorToAnthropic(err)
}
`,
  ],
  [
    `${ROUTING_URL}${MOCK_QUERY}`,
    `
import * as real from '${ROUTING_URL}'
const state = ${STATE_EXPR}
export const anthropicModelFamily = real.anthropicModelFamily
export const attachProviderCredential = real.attachProviderCredential
export async function buildImageRetryBody(...args) {
  return state.buildImageRetryBody ? state.buildImageRetryBody(...args) : real.buildImageRetryBody(...args)
}
export function looksLikeImageError(text) {
  return state.looksLikeImageError ? state.looksLikeImageError(text) : real.looksLikeImageError(text)
}
export function mapToPrimaryModel(model, primary) {
  return state.mapToPrimaryModel ? state.mapToPrimaryModel(model, primary) : real.mapToPrimaryModel(model, primary)
}
export const reconnectCommandsFor = real.reconnectCommandsFor
`,
  ],
  [
    `${FAILOVER_URL}${MOCK_QUERY}`,
    `
import * as real from '${FAILOVER_URL}'
const state = ${STATE_EXPR}
export const failoverProviders = real.failoverProviders
export const primaryRequiresOpenAI = real.primaryRequiresOpenAI
export function buildFailoverLadder(...args) {
  return state.buildFailoverLadder ? state.buildFailoverLadder(...args) : real.buildFailoverLadder(...args)
}
export function looksLikeModelNotFound(text) {
  return state.looksLikeModelNotFound ? state.looksLikeModelNotFound(text) : real.looksLikeModelNotFound(text)
}
export function shouldFailover(status) {
  return state.shouldFailover ? state.shouldFailover(status) : real.shouldFailover(status)
}
`,
  ],
  [
    `${FAILOVER_CANDIDATE_URL}${MOCK_QUERY}`,
    `
import * as real from '${FAILOVER_CANDIDATE_URL}'
const state = ${STATE_EXPR}
export async function buildFailoverAttempt(config) {
  return state.buildFailoverAttempt ? state.buildFailoverAttempt(config) : real.buildFailoverAttempt(config)
}
`,
  ],
  [
    `${CONTEXT_BUDGET_URL}${MOCK_QUERY}`,
    `
import * as real from '${CONTEXT_BUDGET_URL}'
const state = ${STATE_EXPR}
export const estimateBodyTokens = real.estimateBodyTokens
export function isCompactionRequest(parsed) {
  return state.isCompactionRequest ? state.isCompactionRequest(parsed) : real.isCompactionRequest(parsed)
}
export function orderLadderByContext(ladder, tokens) {
  return state.orderLadderByContext ? state.orderLadderByContext(ladder, tokens) : real.orderLadderByContext(ladder, tokens)
}
`,
  ],
  [
    `${TRAINING_WARNING_URL}${MOCK_QUERY}`,
    `
import * as real from '${TRAINING_WARNING_URL}'
const state = ${STATE_EXPR}
export function warnOnTrainingRung(info) {
  return state.warnOnTrainingRung ? state.warnOnTrainingRung(info) : real.warnOnTrainingRung(info)
}
`,
  ],
  [
    `${RUNG_POLICY_URL}${MOCK_QUERY}`,
    `
import * as real from '${RUNG_POLICY_URL}'
const state = ${STATE_EXPR}
export function declaredPurpose() {
  return state.declaredPurpose ? state.declaredPurpose() : real.declaredPurpose()
}
export function filterLadderForPurpose(ladder, purpose) {
  return state.filterLadderForPurpose ? state.filterLadderForPurpose(ladder, purpose) : real.filterLadderForPurpose(ladder, purpose)
}
export const noPaidRungError = real.noPaidRungError
export function primaryRungVerdict(primary, model) {
  return state.primaryRungVerdict ? state.primaryRungVerdict(primary, model) : real.primaryRungVerdict(primary, model)
}
`,
  ],
  [
    `${USAGE_LEDGER_URL}${MOCK_QUERY}`,
    `
import * as real from '${USAGE_LEDGER_URL}'
const state = ${STATE_EXPR}
export const credentialOwnerFor = real.credentialOwnerFor
export const usageFromResponse = real.usageFromResponse
export function recordUsage(entry) {
  state.recordedUsage.push(entry)
  return true
}
`,
  ],
  [
    `${TRAINING_POLICY_URL}${MOCK_QUERY}`,
    `
import * as real from '${TRAINING_POLICY_URL}'
const state = ${STATE_EXPR}
export function canUseTrainingModels() {
  return state.canUseTrainingModels ? state.canUseTrainingModels() : real.canUseTrainingModels()
}
export function filterLadderForTrainingPolicy(ladder) {
  return state.filterLadderForTrainingPolicy ? state.filterLadderForTrainingPolicy(ladder) : real.filterLadderForTrainingPolicy(ladder)
}
export function getTrainingBlockReason() {
  return state.getTrainingBlockReason ? state.getTrainingBlockReason() : real.getTrainingBlockReason()
}
export function modelTrainsOnData(model) {
  return state.modelTrainsOnData ? state.modelTrainsOnData(model) : real.modelTrainsOnData(model)
}
`,
  ],
  [
    `${TRANSPORT_URL}${MOCK_QUERY}`,
    `
import * as real from '${TRANSPORT_URL}'
const state = ${STATE_EXPR}
export const DEFAULT_PORT = real.DEFAULT_PORT
export const HEALTH_PATH = real.HEALTH_PATH
export const PRIMARY_PROVIDER = real.PRIMARY_PROVIDER
export const PROVIDER_UPSTREAMS = real.PROVIDER_UPSTREAMS
export const UPSTREAM_STALL_TIMEOUT_MS = real.UPSTREAM_STALL_TIMEOUT_MS
export const agentForUpstream = real.agentForUpstream
export const odaiUpstream = real.odaiUpstream
export const providerWireModelId = real.providerWireModelId
export const transformBodyIfImage = real.transformBodyIfImage
export const upstreamHostHeader = real.upstreamHostHeader
export async function discoverUpstream(probe) {
  return state.discoverUpstream ? state.discoverUpstream(probe) : real.discoverUpstream(probe)
}
export async function readBody(req, options) {
  return state.readBody ? state.readBody(req, options) : real.readBody(req, options)
}
export function requestForUpstream(upstream) {
  return state.requestForUpstream ? state.requestForUpstream(upstream) : real.requestForUpstream(upstream)
}
export function sendUpstreamResponse(upstreamRes, res, options) {
  return state.sendUpstreamResponse ? state.sendUpstreamResponse(upstreamRes, res, options) : real.sendUpstreamResponse(upstreamRes, res, options)
}
`,
  ],
  [
    `${UPSTREAM_HEAD_URL}${MOCK_QUERY}`,
    `
import * as real from '${UPSTREAM_HEAD_URL}'
const state = ${STATE_EXPR}
export async function buildUpstreamHead(config) {
  return state.buildUpstreamHead ? state.buildUpstreamHead(config) : real.buildUpstreamHead(config)
}
`,
  ],
  [
    `${MEMORY_SENTINEL_URL}${MOCK_QUERY}`,
    `
import * as real from '${MEMORY_SENTINEL_URL}'
const state = ${STATE_EXPR}
export function startMemorySentinel() {
  return state.startMemorySentinel ? state.startMemorySentinel() : real.startMemorySentinel()
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
})

const proxy =
  await import('../../../../../.vowen/scripts/ai/balancer/proxy.mts')

function resetMocks(): void {
  mockState.buildFailoverAttempt = undefined
  mockState.buildFailoverLadder = undefined
  mockState.buildImageRetryBody = undefined
  mockState.buildUpstreamHead = undefined
  mockState.canUseTrainingModels = undefined
  mockState.createBalancerImageAssessor = undefined
  mockState.createBalancerRefresh = undefined
  mockState.declaredPurpose = undefined
  mockState.discoverUpstream = undefined
  mockState.dispatchResponsesRequest = undefined
  mockState.dispatchTypeSafeRequest = undefined
  mockState.filterLadderForPurpose = undefined
  mockState.filterLadderForTrainingPolicy = undefined
  mockState.getTrainingBlockReason = undefined
  mockState.isCompactionRequest = undefined
  mockState.logs = []
  mockState.looksLikeContextLimitError = undefined
  mockState.looksLikeImageError = undefined
  mockState.looksLikeModelNotFound = undefined
  mockState.mapToPrimaryModel = undefined
  mockState.modelTrainsOnData = undefined
  mockState.openAIErrorToAnthropic = undefined
  mockState.orderLadderByContext = undefined
  mockState.parsePortArg = undefined
  mockState.primaryRungVerdict = undefined
  mockState.providerModelFromBody = undefined
  mockState.readBalancerRequestBody = undefined
  mockState.readBody = undefined
  mockState.recordedUsage = []
  mockState.refuseBlockedProviderRequest = undefined
  mockState.requestForUpstream = undefined
  mockState.resolveBalancerRequestPrimary = undefined
  mockState.resolveBalancerRoute = undefined
  mockState.sendUpstreamResponse = undefined
  mockState.serviceOwnsProcess = undefined
  mockState.shouldFailover = undefined
  mockState.startMemorySentinel = undefined
  mockState.warnOnTrainingRung = undefined
}

class FakeServerResponse extends EventEmitter {
  chunks: Buffer[] = []
  destroyed = false
  headers: OutgoingHttpHeaders = {}
  headersSent = false
  statusCode: number | undefined
  private settled = false
  private settleResolve: (() => void) | undefined
  private readonly donePromise: Promise<void>

  constructor() {
    super()
    this.donePromise = new Promise(resolve => {
      this.settleResolve = resolve
    })
  }

  private markDone(): void {
    if (!this.settled) {
      this.settled = true
      this.settleResolve?.()
    }
  }

  writeHead(status: number, hdrs?: OutgoingHttpHeaders): this {
    this.statusCode = status
    this.headers = hdrs ?? {}
    this.headersSent = true
    return this
  }

  write(chunk: Buffer | string): boolean {
    this.chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
    this.headersSent = true
    return true
  }

  end(chunk?: Buffer | string): this {
    if (chunk !== undefined) {
      this.chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
    }
    this.headersSent = true
    this.emit('finish')
    this.markDone()
    return this
  }

  destroy(): this {
    this.destroyed = true
    this.emit('close')
    this.markDone()
    return this
  }

  body(): string {
    return Buffer.concat(this.chunks).toString('utf8')
  }

  wait(): Promise<void> {
    return this.donePromise
  }
}

function makeFakeRes(): {
  body: () => string
  destroyed: boolean
  headers: OutgoingHttpHeaders
  res: ServerResponse
  statusCode: number | undefined
  wait: () => Promise<void>
} {
  const fake = new FakeServerResponse()
  return {
    body: () => fake.body(),
    get destroyed() {
      return fake.destroyed
    },
    get headers() {
      return fake.headers
    },
    res: fake as unknown as ServerResponse,
    get statusCode() {
      return fake.statusCode
    },
    wait: () => fake.wait(),
  }
}

function makeIncomingReq(opts: {
  body?: string
  headers?: IncomingMessage['headers']
  method?: string
  url?: string
}): IncomingMessage {
  const req = Readable.from(
    opts.body !== undefined ? [Buffer.from(opts.body)] : [],
  ) as unknown as IncomingMessage
  req.headers = opts.headers ?? {}
  req.method = opts.method ?? 'POST'
  req.url = opts.url
  return req
}

function makeMockUpstreamReq(
  onSend: (
    req: MockRequest,
    cb: (res: IncomingMessage) => void,
    options: Record<string, unknown>,
  ) => void,
): (
  upstream: UpstreamAddress,
) => (
  options: Record<string, unknown>,
  cb: (res: IncomingMessage) => void,
) => ClientRequest {
  return () => (options, cb) => {
    const req = new EventEmitter() as MockRequest
    req.bodyChunks = []
    req.destroyed = false
    req.destroy = () => {
      req.destroyed = true
    }
    req.end = (chunk?: Buffer | string) => {
      if (chunk !== undefined) {
        req.bodyChunks.push(
          typeof chunk === 'string' ? Buffer.from(chunk) : chunk,
        )
      }
      queueMicrotask(() => onSend(req, cb, options))
    }
    return req as unknown as ClientRequest
  }
}

function makeUpstreamRes(
  statusCode: number | undefined,
  bodyText = '',
  headers: OutgoingHttpHeaders = { 'content-type': 'application/json' },
): MockResponse {
  const res = new EventEmitter() as MockResponse
  res.statusCode = statusCode
  res.headers = headers
  res.resume = () => {}
  if (bodyText.length > 0) {
    queueMicrotask(() => {
      res.emit('data', Buffer.from(bodyText))
      res.emit('end')
    })
  } else {
    queueMicrotask(() => res.emit('end'))
  }
  return res
}

async function startCapturedProxy(
  t: test.TestContext,
  config: Parameters<typeof proxy.startBalancerProxy>[0],
  options: {
    address?: () => ReturnType<Server['address']>
    probeResponder?: (
      req: MockRequest,
      cb: (res: IncomingMessage) => void,
    ) => void
  } = {},
): Promise<(req: IncomingMessage, res: ServerResponse) => Promise<void>> {
  let capturedHandler:
    | ((req: IncomingMessage, res: ServerResponse) => Promise<void>)
    | undefined
  const originalGetBuiltin = process.getBuiltinModule.bind(process)
  const realHttp = originalGetBuiltin('node:http')
  const stub = mock.method(process, 'getBuiltinModule', (id: string) => {
    if (id === 'node:http') {
      return {
        ...realHttp,
        createServer: (
          handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
        ) => {
          capturedHandler = handler
          const srv = new EventEmitter() as unknown as Server
          srv.listen = () => {
            queueMicrotask(() => srv.emit('listening'))
            return srv
          }
          srv.address =
            options.address ??
            (() => ({ address: '127.0.0.1', family: 'IPv4', port: 0 }))
          return srv
        },
        request: (
          opts: Record<string, unknown>,
          cb: (res: IncomingMessage) => void,
        ) => {
          if (options.probeResponder) {
            const req = new EventEmitter() as MockRequest
            req.bodyChunks = []
            req.destroyed = false
            req.destroy = () => {
              req.destroyed = true
            }
            req.end = () => {
              queueMicrotask(() => options.probeResponder!(req, cb))
            }
            return req as unknown as ClientRequest
          }
          return realHttp.request(opts, cb)
        },
      }
    }
    return originalGetBuiltin(id)
  })
  t.after(() => stub.mock.restore())
  await proxy.startBalancerProxy(config)
  assert.ok(capturedHandler)
  return capturedHandler
}

async function dispatchFake(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
  opts: { body?: string; method?: string; url?: string },
): Promise<ReturnType<typeof makeFakeRes>> {
  const req = makeIncomingReq(opts)
  const fake = makeFakeRes()
  await handler(req, fake.res)
  await fake.wait()
  return fake
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>(resolve => server.close(() => resolve()))
}

const noopAssess: Parameters<typeof replaceImageInputs>[1] = async () =>
  'image description'

describe('balancer proxy helpers', () => {
  beforeEach(resetMocks)

  test('usageRecorder records usage only when response includes usage', () => {
    const record = proxy.usageRecorder(PROVIDER_FIREWORKS, 'fw-model')
    record({ id: 'no-usage' })
    assert.equal(mockState.recordedUsage.length, 0)

    record({
      usage: {
        input_tokens: 10,
        output_tokens: 20,
        cache_read_input_tokens: 3,
        cache_creation_input_tokens: 2,
      },
    })
    assert.equal(mockState.recordedUsage.length, 1)
    assert.equal(mockState.recordedUsage[0]?.provider, PROVIDER_FIREWORKS)
    assert.equal(mockState.recordedUsage[0]?.wireModel, 'fw-model')
    assert.equal(mockState.recordedUsage[0]?.attribution, 'dispatched-v1')
    assert.equal(mockState.recordedUsage[0]?.credential, 'vowen')
  })

  test('answerBalancerHealthCheck handles non-health, plain health, and refresh health', () => {
    const nonHealth = makeFakeRes()
    assert.equal(
      proxy.answerBalancerHealthCheck(
        { url: '/v1/messages' } as IncomingMessage,
        nonHealth.res,
      ),
      false,
    )

    const plainHealth = makeFakeRes()
    assert.equal(
      proxy.answerBalancerHealthCheck(
        { url: '/health' } as IncomingMessage,
        plainHealth.res,
      ),
      true,
    )
    assert.equal(plainHealth.statusCode, 200)
    assert.deepEqual(JSON.parse(plainHealth.body()), { status: 'ok' })

    const refreshHealth: BalancerRefreshHealth = {
      activeRequests: 1,
      fingerprint: 'fp',
      instance: 'inst-1',
      pending: false,
      pid: 123,
      policy: 'auto',
      source: 'current',
      supervised: true,
    }
    const withRefresh = makeFakeRes()
    assert.equal(
      proxy.answerBalancerHealthCheck(
        { url: '/health' } as IncomingMessage,
        withRefresh.res,
        { refresh: refreshHealth },
      ),
      true,
    )
    assert.deepEqual(JSON.parse(withRefresh.body()), {
      status: 'ok',
      refresh: refreshHealth,
    })
  })

  test('buildImageRetryContext returns context only for non-Anthropic image requests with parsed body', () => {
    const upstream = { host: 'api.fireworks.ai', port: 443 }
    assert.equal(
      proxy.buildImageRetryContext({
        carriesImage: false,
        model: 'claude-sonnet-4-5',
        parsed: { model: 'claude-sonnet-4-5' },
        path: '/inference/v1/chat/completions',
        primary: PROVIDER_FIREWORKS,
        translate: true,
        upstream,
      }),
      undefined,
    )
    assert.equal(
      proxy.buildImageRetryContext({
        carriesImage: true,
        model: 'claude-sonnet-4-5',
        parsed: undefined,
        path: '/inference/v1/chat/completions',
        primary: PROVIDER_FIREWORKS,
        translate: true,
        upstream,
      }),
      undefined,
    )
    assert.equal(
      proxy.buildImageRetryContext({
        carriesImage: true,
        model: 'claude-sonnet-4-5',
        parsed: { model: 'claude-sonnet-4-5' },
        path: '/v1/messages',
        primary: PROVIDER_ANTHROPIC,
        translate: false,
        upstream,
      }),
      undefined,
    )

    const ctx = proxy.buildImageRetryContext({
      carriesImage: true,
      model: 'claude-sonnet-4-5',
      parsed: { model: 'claude-sonnet-4-5' },
      path: '/inference/v1/chat/completions',
      primary: PROVIDER_FIREWORKS,
      translate: true,
      upstream,
    })
    assert.deepEqual(ctx, {
      model: 'claude-sonnet-4-5',
      parsed: { model: 'claude-sonnet-4-5' },
      path: '/inference/v1/chat/completions',
      primary: PROVIDER_FIREWORKS,
      retried: false,
      translate: true,
      upstream,
    })
  })

  test('buildLadderFailoverContext returns context only when routedToPrimary with parsed body and family', () => {
    assert.equal(
      proxy.buildLadderFailoverContext({
        carriesImage: false,
        family: 'sonnet',
        model: 'claude-sonnet-4-5',
        parsed: { model: 'claude-sonnet-4-5' },
        primary: PROVIDER_FIREWORKS,
        routedToPrimary: false,
      }),
      undefined,
    )
    assert.equal(
      proxy.buildLadderFailoverContext({
        carriesImage: false,
        family: 'sonnet',
        model: 'claude-sonnet-4-5',
        parsed: undefined,
        primary: PROVIDER_FIREWORKS,
        routedToPrimary: true,
      }),
      undefined,
    )
    assert.equal(
      proxy.buildLadderFailoverContext({
        carriesImage: false,
        family: undefined,
        model: 'custom-model',
        parsed: { model: 'custom-model' },
        primary: PROVIDER_FIREWORKS,
        routedToPrimary: true,
      }),
      undefined,
    )

    assert.deepEqual(
      proxy.buildLadderFailoverContext({
        carriesImage: true,
        family: 'sonnet',
        model: 'claude-sonnet-4-5',
        parsed: { model: 'claude-sonnet-4-5' },
        primary: PROVIDER_FIREWORKS,
        routedToPrimary: true,
      }),
      {
        carriesImage: true,
        family: 'sonnet',
        model: 'claude-sonnet-4-5',
        parsed: { model: 'claude-sonnet-4-5' },
        primary: PROVIDER_FIREWORKS,
        retried: false,
      },
    )
  })

  test('endWithOversizedBodyError writes 413 JSON error', () => {
    const fake = makeFakeRes()
    proxy.endWithOversizedBodyError(fake.res)
    assert.equal(fake.statusCode, 413)
    assert.deepEqual(JSON.parse(fake.body()), {
      error: 'ai-balancer: request body too large',
    })
  })

  test('refuseTrainingModelRequest enforces training model policy with reason fallback', () => {
    mockState.modelTrainsOnData = model => model === 'free-train-model'
    mockState.canUseTrainingModels = () => false

    assert.equal(
      proxy.refuseTrainingModelRequest(makeFakeRes().res, undefined),
      false,
    )
    assert.equal(
      proxy.refuseTrainingModelRequest(makeFakeRes().res, 'paid-model'),
      false,
    )

    mockState.canUseTrainingModels = () => true
    assert.equal(
      proxy.refuseTrainingModelRequest(makeFakeRes().res, 'free-train-model'),
      false,
    )

    mockState.canUseTrainingModels = () => false
    mockState.getTrainingBlockReason = () => 'a private repo (foo/bar)'
    const withReason = makeFakeRes()
    assert.equal(
      proxy.refuseTrainingModelRequest(withReason.res, 'free-train-model'),
      true,
    )
    assert.equal(withReason.statusCode, 403)
    assert.match(withReason.body(), /a private repo \(foo\/bar\)/)

    mockState.getTrainingBlockReason = () => undefined
    const fallbackReason = makeFakeRes()
    assert.equal(
      proxy.refuseTrainingModelRequest(fallbackReason.res, 'free-train-model'),
      true,
    )
    assert.equal(fallbackReason.statusCode, 403)
    assert.match(fallbackReason.body(), /a private or unknown repo/)
  })
})

describe('startBalancerProxy server and routing', () => {
  beforeEach(resetMocks)

  test('answers health, draining 503, typesafe short-circuit, oversized 413, and refused policy', async t => {
    let draining = false
    let tracked = 0
    const refresh: BalancerRefreshController = {
      health: () => ({
        activeRequests: 0,
        fingerprint: 'fp-1',
        instance: 'inst-1',
        pending: false,
        pid: 42,
        policy: 'auto',
        source: 'current',
        supervised: true,
      }),
      isDraining: () => draining,
      shutdown: () => {},
      start: () => {},
      stop: () => {},
      tick: async () => {},
      track: () => {
        tracked += 1
      },
    }
    mockState.dispatchTypeSafeRequest = async (req, res) => {
      if (req.url === '/typesafe/ok') {
        res.writeHead(200)
        res.end('ok')
        return true
      }
      return false
    }

    const handler = await startCapturedProxy(t, {
      assessor: noopAssess,
      maxBodyBytes: 64,
      port: 0,
      refresh,
      upstream: { host: '127.0.0.1', port: 9999 },
    })

    const healthRes = await dispatchFake(handler, {
      method: 'GET',
      url: '/health',
    })
    assert.equal(healthRes.statusCode, 200)
    assert.equal(JSON.parse(healthRes.body()).refresh.instance, 'inst-1')

    draining = true
    const drainRes = await dispatchFake(handler, {
      body: '{}',
      url: '/v1/messages',
    })
    assert.equal(drainRes.statusCode, 503)

    draining = false
    const typesafeRes = await dispatchFake(handler, {
      body: '{}',
      url: '/typesafe/ok',
    })
    assert.equal(typesafeRes.statusCode, 200)
    assert.equal(tracked, 1)

    const bigRes = await dispatchFake(handler, {
      body: 'x'.repeat(128),
      url: '/v1/messages',
    })
    assert.equal(bigRes.statusCode, 413)

    mockState.refuseBlockedProviderRequest = (res, ...refs) => {
      if (refs.includes('blocked-model')) {
        res.writeHead(403, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'blocked' }))
        return true
      }
      return false
    }
    const blockedRes = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'blocked-model' }),
      url: '/v1/messages',
    })
    assert.equal(blockedRes.statusCode, 403)
  })

  test('routes requests through defaultProbe, rungPolicy denial, blocked forwardedModel, missing credentials, and blocked upstream', async t => {
    let probeMode: '200' | '500' | 'noStatus' | 'error' | 'timeout' = '200'
    const probeResults: boolean[] = []
    mockState.discoverUpstream = async probe => {
      for (const m of ['200', '500', 'noStatus', 'error', 'timeout'] as const) {
        probeMode = m
        probeResults.push(await probe({ host: '127.0.0.1', port: 7000 }))
      }
      return { host: '127.0.0.1', port: 7000 }
    }
    mockState.createBalancerImageAssessor = () => noopAssess
    mockState.dispatchTypeSafeRequest = async () => false

    let routeUpstreamHost = 'api.anthropic.com'
    let headKind: 'credential-missing' | 'head' = 'credential-missing'
    let headUpstreamHost = 'api.anthropic.com'
    mockState.resolveBalancerRequestPrimary = ({ model }) => ({
      carriesImage: false,
      family: model ? 'sonnet' : undefined,
      isAnthropicRequest: model !== undefined,
      primary: PROVIDER_FIREWORKS,
    })
    mockState.primaryRungVerdict = (_primary, model) =>
      model === 'deny-rung'
        ? { admitted: false, reason: 'denied' }
        : { admitted: true }
    mockState.resolveBalancerRoute = async cfg => {
      const config = cfg as { body: Buffer; primary: BalancerUpstream }
      return {
        forwarded: config.body,
        kind:
          config.primary === PROVIDER_ANTHROPIC
            ? 'passthrough'
            : 'openai-offload',
        transformed: false,
        upstream: { host: routeUpstreamHost, port: 443 },
      }
    }
    mockState.buildUpstreamHead = async () => {
      if (headKind === 'credential-missing') {
        return { kind: 'credential-missing', provider: PROVIDER_FIREWORKS }
      }
      return {
        headers: { 'content-type': 'application/json' },
        kind: 'head',
        path: '/v1/messages',
        upstream: { host: headUpstreamHost, port: 443 },
      }
    }
    mockState.refuseBlockedProviderRequest = (res, ...refs) => {
      if (refs.includes('blocked.invalid')) {
        res.writeHead(403, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'blocked-ref' }))
        return true
      }
      return false
    }

    const handler = await startCapturedProxy(
      t,
      { port: 0 },
      {
        probeResponder: (req, cb) => {
          if (probeMode === 'error') {
            req.emit('error', new Error('probe err'))
          } else if (probeMode === 'timeout') {
            req.emit('timeout')
          } else {
            const statusCode =
              probeMode === '200' ? 200 : probeMode === '500' ? 500 : undefined
            cb(makeUpstreamRes(statusCode) as unknown as IncomingMessage)
          }
        },
      },
    )

    const missingCredRes = await dispatchFake(handler, {
      body: JSON.stringify({ messages: [] }),
      url: '/v1/messages',
    })
    assert.equal(missingCredRes.statusCode, 401)
    assert.deepEqual(probeResults, [true, false, false, false, false])

    const deniedRungRes = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'deny-rung' }),
      url: '/v1/messages',
    })
    assert.equal(deniedRungRes.statusCode, 401)

    routeUpstreamHost = 'blocked.invalid'
    const blockedRouteRes = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'claude-sonnet-4-5' }),
      url: '/v1/messages',
    })
    assert.equal(blockedRouteRes.statusCode, 403)

    routeUpstreamHost = 'api.fireworks.ai'
    headKind = 'head'
    headUpstreamHost = 'blocked.invalid'
    const blockedHeadRes = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'claude-sonnet-4-5' }),
      url: '/v1/messages',
    })
    assert.equal(blockedHeadRes.statusCode, 403)
  })

  test('covers 400-retry backstop paths (non-image, context limit, non-JSON, missing retryBody/cred, retry success/timeout/error, catch)', async t => {
    mockState.dispatchTypeSafeRequest = async () => false
    mockState.refuseBlockedProviderRequest = () => false
    mockState.modelTrainsOnData = () => false
    mockState.resolveBalancerRequestPrimary = () => ({
      carriesImage: true,
      family: 'sonnet',
      isAnthropicRequest: true,
      primary: PROVIDER_FIREWORKS,
    })
    mockState.primaryRungVerdict = () => ({ admitted: true })

    let routeKind: 'alias-intact' | 'openai-offload' = 'openai-offload'
    mockState.resolveBalancerRoute = async cfg => {
      const config = cfg as { upstream: UpstreamAddress }
      return {
        forwarded: Buffer.from(JSON.stringify({ model: 'fw-sonnet' })),
        kind: routeKind,
        transformed: true,
        upstream: config.upstream,
      }
    }

    let headCredMissingOnRetry = false
    let headCallCount = 0
    let headThrowsOnRetry = false
    mockState.buildUpstreamHead = async () => {
      headCallCount += 1
      if (headCallCount > 1 && headThrowsOnRetry) {
        throw new Error('head boom')
      }
      if (headCallCount > 1 && headCredMissingOnRetry) {
        return { kind: 'credential-missing', provider: PROVIDER_FIREWORKS }
      }
      return {
        headers: { 'content-type': 'application/json' },
        kind: 'head',
        path: '/inference/v1/chat/completions',
        upstream: { host: '127.0.0.1', port: 9001 },
      }
    }

    let isImageErr = false
    let isContextErr = false
    let openAIConvertResult: Record<string, unknown> | undefined = {
      type: 'error',
      error: { type: 'invalid_request_error', message: 'converted' },
    }
    let retryBodyResult: Buffer | undefined = Buffer.from(
      JSON.stringify({ model: 'fw-retry' }),
    )

    mockState.looksLikeImageError = () => isImageErr
    mockState.looksLikeContextLimitError = () => isContextErr
    mockState.openAIErrorToAnthropic = () => openAIConvertResult
    mockState.buildImageRetryBody = async () => retryBodyResult

    type UpstreamScenario =
      | '400-non-image'
      | '400-image-retry-ok'
      | '400-image-retry-timeout'
      | '400-image-retry-error'
    let scenario: UpstreamScenario = '400-non-image'
    let upstreamBody = '{"error":{"message":"too long"}}'

    mockState.sendUpstreamResponse = (upRes, res, options) => {
      options.onUsage?.({ usage: { input_tokens: 5, output_tokens: 7 } })
      res.writeHead(upRes.statusCode ?? 200, {
        'content-type': 'application/json',
      })
      res.end(JSON.stringify({ ok: true }))
    }

    let upstreamAttempt = 0
    mockState.requestForUpstream = makeMockUpstreamReq((req, cb) => {
      upstreamAttempt += 1
      if (upstreamAttempt === 1) {
        cb(makeUpstreamRes(400, upstreamBody) as unknown as IncomingMessage)
        return
      }
      if (scenario === '400-image-retry-ok') {
        cb(makeUpstreamRes(200, '{"ok":true}') as unknown as IncomingMessage)
      } else if (scenario === '400-image-retry-timeout') {
        req.emit('timeout')
      } else if (scenario === '400-image-retry-error') {
        req.emit('error', new Error('retry socket err'))
      }
    })

    const handler = await startCapturedProxy(t, {
      assessor: noopAssess,
      port: 0,
      stallTimeoutMs: 50,
      upstream: { host: '127.0.0.1', port: 9001 },
    })

    // 1. Non-image 400 with OpenAI -> Anthropic conversion
    upstreamAttempt = 0
    headCallCount = 0
    const r1 = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'claude-sonnet-4-5', stream: true }),
      url: '/v1/messages',
    })
    assert.equal(r1.statusCode, 400)
    assert.equal(JSON.parse(r1.body()).error.message, 'converted')

    // 2. Non-image 400 JSON where openAIErrorToAnthropic returns undefined -> raw
    upstreamAttempt = 0
    headCallCount = 0
    openAIConvertResult = undefined
    upstreamBody = '{"raw":true}'
    const r2 = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'claude-sonnet-4-5' }),
      url: '/v1/messages',
    })
    assert.equal(r2.statusCode, 400)
    assert.equal(r2.body(), '{"raw":true}')

    // 3. Non-image 400 non-JSON -> catch -> raw pass-through
    upstreamAttempt = 0
    headCallCount = 0
    upstreamBody = 'not-json-error'
    const r3 = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'claude-sonnet-4-5' }),
      url: '/v1/messages',
    })
    assert.equal(r3.statusCode, 400)
    assert.equal(r3.body(), 'not-json-error')

    // 4. Non-image 400 with translate=false and not context-limit -> raw pass-through
    upstreamAttempt = 0
    headCallCount = 0
    routeKind = 'alias-intact'
    isContextErr = false
    upstreamBody = 'plain-400'
    const r4 = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'claude-sonnet-4-5' }),
      url: '/v1/messages',
    })
    assert.equal(r4.statusCode, 400)
    assert.equal(r4.body(), 'plain-400')

    // 5. Image 400 where buildImageRetryBody returns undefined -> raw
    routeKind = 'openai-offload'
    isImageErr = true
    retryBodyResult = undefined
    upstreamAttempt = 0
    headCallCount = 0
    const r5 = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'claude-sonnet-4-5' }),
      url: '/v1/messages',
    })
    assert.equal(r5.statusCode, 400)
    assert.equal(r5.body(), 'plain-400')

    // 6. Image 400 where retryHead is credential-missing -> raw
    retryBodyResult = Buffer.from(JSON.stringify({ model: 'fw-retry' }))
    headCredMissingOnRetry = true
    upstreamAttempt = 0
    headCallCount = 0
    const r6 = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'claude-sonnet-4-5' }),
      url: '/v1/messages',
    })
    assert.equal(r6.statusCode, 400)

    // 7. Image 400 where retryHead throws -> 502 providerUnreachableError
    headCredMissingOnRetry = false
    headThrowsOnRetry = true
    upstreamAttempt = 0
    headCallCount = 0
    const r7 = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'claude-sonnet-4-5' }),
      url: '/v1/messages',
    })
    assert.equal(r7.statusCode, 502)

    // 8. Image 400 retry succeeds (string model + non-string model)
    headThrowsOnRetry = false
    scenario = '400-image-retry-ok'
    upstreamAttempt = 0
    headCallCount = 0
    const r8 = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'claude-sonnet-4-5' }),
      url: '/v1/messages',
    })
    assert.equal(r8.statusCode, 200)
    assert.equal(mockState.recordedUsage.at(-1)?.wireModel, 'fw-retry')

    retryBodyResult = Buffer.from(JSON.stringify({ no_model: true }))
    upstreamAttempt = 0
    headCallCount = 0
    const r9 = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'claude-sonnet-4-5' }),
      url: '/v1/messages',
    })
    assert.equal(r9.statusCode, 200)
    assert.equal(mockState.recordedUsage.at(-1)?.wireModel, 'unknown')

    // 9. Image 400 retry timeout before headersSent -> 504
    scenario = '400-image-retry-timeout'
    upstreamAttempt = 0
    headCallCount = 0
    const r10 = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'claude-sonnet-4-5' }),
      url: '/v1/messages',
    })
    assert.equal(r10.statusCode, 504)

    // 10. Image 400 retry error before headersSent -> 400
    scenario = '400-image-retry-error'
    upstreamAttempt = 0
    headCallCount = 0
    const r11 = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'claude-sonnet-4-5' }),
      url: '/v1/messages',
    })
    assert.equal(r11.statusCode, 400)
  })

  test('covers retryReq timeout/error after res.headersSent and non-object server.address()', async t => {
    mockState.dispatchTypeSafeRequest = async () => false
    mockState.refuseBlockedProviderRequest = () => false
    mockState.modelTrainsOnData = () => false
    mockState.resolveBalancerRequestPrimary = () => ({
      carriesImage: true,
      family: 'sonnet',
      isAnthropicRequest: true,
      primary: PROVIDER_FIREWORKS,
    })
    mockState.primaryRungVerdict = () => ({ admitted: true })
    mockState.resolveBalancerRoute = async cfg => {
      const config = cfg as { body: Buffer; upstream: UpstreamAddress }
      return {
        forwarded: config.body,
        kind: 'openai-offload',
        transformed: false,
        upstream: config.upstream,
      }
    }
    mockState.buildUpstreamHead = async () => ({
      headers: {},
      kind: 'head',
      path: '/chat/completions',
      upstream: { host: '127.0.0.1', port: 9001 },
    })
    mockState.looksLikeImageError = () => true
    mockState.buildImageRetryBody = async () =>
      Buffer.from(JSON.stringify({ model: 'fw-retry' }))

    let mode: 'timeout' | 'error' = 'timeout'
    let activeRes: ServerResponse | undefined
    mockState.dispatchResponsesRequest = async (_req, res, handler) => {
      await handler(
        { headers: {}, method: 'POST', url: '/v1/messages' } as IncomingMessage,
        res,
      )
    }
    mockState.readBody = async () =>
      Buffer.from(JSON.stringify({ model: 'claude-sonnet-4-5' }))

    let attempt = 0
    mockState.requestForUpstream = makeMockUpstreamReq((req, cb) => {
      attempt += 1
      if (attempt === 1) {
        cb(makeUpstreamRes(400, 'image err') as unknown as IncomingMessage)
        return
      }
      activeRes?.writeHead(200)
      if (mode === 'timeout') {
        req.emit('timeout')
      } else {
        req.emit('error', new Error('late error'))
      }
    })

    const handler = await startCapturedProxy(
      t,
      {
        assessor: noopAssess,
        port: 7779,
        upstream: { host: '127.0.0.1', port: 9001 },
      },
      { address: () => '/tmp/non-object-address.sock' },
    )

    for (const m of ['timeout', 'error'] as const) {
      mode = m
      attempt = 0
      const fake = makeFakeRes()
      activeRes = fake.res
      await handler(
        { headers: {}, method: 'POST', url: '/v1/messages' } as IncomingMessage,
        fake.res,
      )
      await fake.wait()
      assert.equal(fake.destroyed, true)
    }
  })

  test('covers 404 model-not-found handling including headersSent guard and unmapped models', async t => {
    mockState.dispatchTypeSafeRequest = async () => false
    mockState.refuseBlockedProviderRequest = () => false
    mockState.modelTrainsOnData = () => false
    mockState.primaryRungVerdict = () => ({ admitted: true })
    mockState.resolveBalancerRoute = async cfg => {
      const config = cfg as { body: Buffer; upstream: UpstreamAddress }
      return {
        forwarded: config.body,
        kind: 'openai-offload',
        transformed: false,
        upstream: config.upstream,
      }
    }
    mockState.buildUpstreamHead = async () => ({
      headers: {},
      kind: 'head',
      path: '/chat/completions',
      upstream: { host: '127.0.0.1', port: 9002 },
    })
    mockState.dispatchResponsesRequest = async (_req, res, handler) => {
      await handler({ headers: {}, method: 'POST' } as IncomingMessage, res)
    }
    mockState.readBody = async () =>
      Buffer.from(JSON.stringify({ model: 'claude-sonnet-4-5' }))

    let modelNotFound = false
    let mappedValue: string | undefined = 'accounts/fireworks/models/mapped'
    let requestedModel: string | undefined = 'claude-sonnet-4-5'
    let preSendHeaders = false

    mockState.looksLikeModelNotFound = () => modelNotFound
    mockState.mapToPrimaryModel = () => mappedValue
    mockState.resolveBalancerRequestPrimary = () => ({
      carriesImage: false,
      family: 'sonnet',
      isAnthropicRequest: true,
      primary: PROVIDER_FIREWORKS,
    })
    mockState.readBalancerRequestBody = async () => ({
      model: requestedModel,
      parsed: { model: requestedModel },
    })

    let activeRes: ServerResponse | undefined
    mockState.requestForUpstream = makeMockUpstreamReq((_req, cb) => {
      const upRes = new EventEmitter() as MockResponse
      upRes.statusCode = 404
      upRes.headers = {}
      upRes.resume = () => {}
      cb(upRes as unknown as IncomingMessage)
      queueMicrotask(() => {
        if (preSendHeaders) {
          activeRes?.writeHead(200)
        }
        upRes.emit('data', Buffer.from('model not found'))
        upRes.emit('end')
      })
    })

    const handler = await startCapturedProxy(t, {
      assessor: noopAssess,
      upstream: { host: '127.0.0.1', port: 9002 },
    })

    const f1 = makeFakeRes()
    activeRes = f1.res
    await handler({ headers: {}, method: 'POST' } as IncomingMessage, f1.res)
    await f1.wait()
    assert.equal(f1.statusCode, 404)
    assert.equal(f1.body(), 'model not found')

    modelNotFound = true
    const f2 = makeFakeRes()
    activeRes = f2.res
    await handler({ headers: {}, method: 'POST' } as IncomingMessage, f2.res)
    await f2.wait()
    assert.equal(f2.statusCode, 404)
    assert.match(f2.body(), /claude-sonnet-4-5/)

    requestedModel = undefined
    mappedValue = undefined
    const f3 = makeFakeRes()
    activeRes = f3.res
    await handler({ headers: {}, method: 'POST' } as IncomingMessage, f3.res)
    await f3.wait()
    assert.equal(f3.statusCode, 404)
    assert.match(f3.body(), /the requested model/)

    preSendHeaders = true
    const f4 = makeFakeRes()
    activeRes = f4.res
    await handler({ headers: {}, method: 'POST' } as IncomingMessage, f4.res)
    await f4.wait()
    assert.equal(f4.destroyed, true)
  })

  test('covers 429/529 failover ladder (skip attempt, compaction skip, timeout/error/429 rungs, success, exhaustion, catch)', async t => {
    mockState.dispatchTypeSafeRequest = async () => false
    mockState.refuseBlockedProviderRequest = () => false
    mockState.primaryRungVerdict = () => ({ admitted: true })
    mockState.resolveBalancerRequestPrimary = () => ({
      carriesImage: false,
      family: 'sonnet',
      isAnthropicRequest: true,
      primary: PROVIDER_FIREWORKS,
    })
    mockState.resolveBalancerRoute = async cfg => {
      const config = cfg as { body: Buffer; upstream: UpstreamAddress }
      return {
        forwarded: config.body,
        kind: 'openai-offload',
        transformed: false,
        upstream: config.upstream,
      }
    }
    mockState.buildUpstreamHead = async () => ({
      headers: {},
      kind: 'head',
      path: '/chat/completions',
      upstream: { host: '127.0.0.1', port: 9003 },
    })

    const candidates: FailoverCandidate[] = [
      {
        degradeImage: false,
        model: 'm-skip-attempt',
        primary: PROVIDER_SYNTHETIC,
        upstream: { host: 'skip.local', port: 443 },
        wireModel: 'skip-model',
      },
      {
        degradeImage: false,
        model: 'm-compaction-train',
        primary: PROVIDER_SYNTHETIC,
        upstream: { host: 'train.local', port: 443 },
        wireModel: 'train-model',
      },
      {
        degradeImage: false,
        model: 'm-rate-limited',
        primary: PROVIDER_SYNTHETIC,
        upstream: { host: 'ratelimit.local', port: 443 },
        wireModel: 'rl-model',
      },
      {
        degradeImage: false,
        model: 'm-timeout',
        primary: PROVIDER_SYNTHETIC,
        upstream: { host: 'timeout.local', port: 443 },
        wireModel: 'to-model',
      },
      {
        degradeImage: false,
        model: 'm-error',
        primary: PROVIDER_SYNTHETIC,
        upstream: { host: 'error.local', port: 443 },
        wireModel: 'err-model',
      },
      {
        degradeImage: false,
        model: 'm-win',
        primary: PROVIDER_ANTHROPIC,
        upstream: { host: 'api.anthropic.com', port: 443 },
        wireModel: 'claude-sonnet-4-5',
      },
    ]

    mockState.shouldFailover = status =>
      status === 429 || status === 529 || status === 502
    mockState.buildFailoverLadder = () => candidates
    mockState.filterLadderForTrainingPolicy = ladder => ladder
    mockState.filterLadderForPurpose = ladder => ladder
    mockState.orderLadderByContext = ladder => ladder
    mockState.warnOnTrainingRung = () => {}

    let purpose: 'config-repair' | 'general' = 'general'
    let compacting = true
    let allowWin = true
    let attemptThrows = false
    mockState.declaredPurpose = () => purpose
    mockState.isCompactionRequest = () => compacting
    mockState.modelTrainsOnData = m => m === 'train-model'

    mockState.buildFailoverAttempt = async cfg => {
      if (attemptThrows) {
        throw new Error('attempt crashed')
      }
      const { candidate } = cfg as { candidate: FailoverCandidate }
      if (candidate.wireModel === 'skip-model') {
        return undefined
      }
      if (!allowWin && candidate.wireModel === 'claude-sonnet-4-5') {
        return undefined
      }
      return {
        agent: undefined,
        body: Buffer.from('{}'),
        headers: {},
        path: '/v1/messages',
        upstream:
          candidate.wireModel === 'rl-model' ? undefined : candidate.upstream,
      }
    }

    mockState.sendUpstreamResponse = (upRes, res, options) => {
      options.onUsage?.({ usage: { input_tokens: 1, output_tokens: 2 } })
      res.writeHead(upRes.statusCode ?? 200, {
        'content-type': 'application/json',
      })
      res.end(JSON.stringify({ ok: true }))
    }

    mockState.requestForUpstream = upstream => (_opts, cb) => {
      const req = new EventEmitter() as MockRequest
      req.destroyed = false
      req.destroy = () => {
        req.destroyed = true
      }
      req.end = () => {
        queueMicrotask(() => {
          if (upstream.host === '127.0.0.1') {
            cb(
              makeUpstreamRes(
                429,
                'rate limited',
              ) as unknown as IncomingMessage,
            )
          } else if (upstream.host === 'ratelimit.local') {
            cb(makeUpstreamRes(undefined, '') as unknown as IncomingMessage)
          } else if (upstream.host === 'timeout.local') {
            req.emit('timeout')
          } else if (upstream.host === 'error.local') {
            req.emit('error', new Error('failover socket err'))
          } else if (upstream.host === 'api.anthropic.com') {
            cb(
              makeUpstreamRes(200, '{"ok":true}') as unknown as IncomingMessage,
            )
          } else {
            cb(
              makeUpstreamRes(
                429,
                'rate limited',
              ) as unknown as IncomingMessage,
            )
          }
        })
      }
      return req as unknown as ClientRequest
    }

    const handler = await startCapturedProxy(t, {
      assessor: noopAssess,
      port: 0,
      upstream: { host: '127.0.0.1', port: 9003 },
    })

    const okRes = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'claude-sonnet-4-5' }),
      url: '/v1/messages',
    })
    assert.equal(okRes.statusCode, 200)
    assert.ok(
      mockState.logs.some(
        l => l.level === 'warn' && l.message.includes('train-model'),
      ),
    )

    // Failover with undefined requestedModel (covers `failoverContext.model ?? 'claude-sonnet-4-5'`)
    mockState.readBalancerRequestBody = async () => ({
      model: undefined,
      parsed: { messages: [] },
    })
    allowWin = false
    compacting = false
    const generalFailRes = await dispatchFake(handler, {
      body: JSON.stringify({ messages: [] }),
      url: '/v1/messages',
    })
    assert.equal(generalFailRes.statusCode, 429)
    assert.equal(
      JSON.parse(generalFailRes.body()).error.type,
      'rate_limit_error',
    )

    purpose = 'config-repair'
    const repairFailRes = await dispatchFake(handler, {
      body: JSON.stringify({ messages: [] }),
      url: '/v1/messages',
    })
    assert.equal(repairFailRes.statusCode, 429)

    attemptThrows = true
    const throwRes = await dispatchFake(handler, {
      body: JSON.stringify({ messages: [] }),
      url: '/v1/messages',
    })
    assert.equal(throwRes.statusCode, 502)
  })

  test('covers normal upstream response and upstreamReq timeout/error before and after headersSent and EADDRINUSE', async t => {
    // 1. EADDRINUSE on real loopback server
    const occupier = await proxy.startBalancerProxy({
      assessor: noopAssess,
      port: 0,
      upstream: { host: '127.0.0.1', port: 9005 },
    })
    t.after(() => closeServer(occupier))
    const usedPort = (occupier.address() as { port: number }).port

    await assert.rejects(
      () =>
        proxy.startBalancerProxy({
          assessor: noopAssess,
          port: usedPort,
          upstream: { host: '127.0.0.1', port: 9005 },
        }),
      (err: NodeJS.ErrnoException) => err.code === 'EADDRINUSE',
    )

    // 2. Normal response + timeout/error before and after headersSent
    mockState.dispatchTypeSafeRequest = async () => false
    mockState.refuseBlockedProviderRequest = () => false
    mockState.modelTrainsOnData = () => false
    mockState.primaryRungVerdict = () => ({ admitted: true })
    mockState.resolveBalancerRequestPrimary = () => ({
      carriesImage: false,
      family: 'sonnet',
      isAnthropicRequest: true,
      primary: PROVIDER_FIREWORKS,
    })
    mockState.resolveBalancerRoute = async cfg => {
      const config = cfg as { body: Buffer; upstream: UpstreamAddress }
      return {
        forwarded: config.body,
        kind: 'passthrough',
        transformed: false,
        upstream: config.upstream,
      }
    }
    mockState.buildUpstreamHead = async () => ({
      headers: {},
      kind: 'head',
      path: '/v1/messages',
      upstream: { host: '127.0.0.1', port: 9004 },
    })
    mockState.providerModelFromBody = () => ({ notAString: true })
    mockState.sendUpstreamResponse = (upRes, res, options) => {
      options.onUsage?.({ usage: { input_tokens: 2, output_tokens: 3 } })
      res.writeHead(upRes.statusCode ?? 200, {
        'content-type': 'application/json',
      })
      res.end(JSON.stringify({ ok: true }))
    }

    let mode: 'ok' | 'timeout' | 'error' | 'late-timeout' | 'late-error' = 'ok'
    let activeRes: ServerResponse | undefined
    mockState.requestForUpstream = makeMockUpstreamReq((req, cb) => {
      if (mode === 'ok') {
        cb(makeUpstreamRes(200, '{"ok":true}') as unknown as IncomingMessage)
      } else if (mode === 'timeout') {
        req.emit('timeout')
      } else if (mode === 'error') {
        req.emit('error', new Error('upstream down'))
      } else if (mode === 'late-timeout') {
        activeRes?.writeHead(200)
        req.emit('timeout')
      } else {
        activeRes?.writeHead(200)
        req.emit('error', new Error('late upstream err'))
      }
    })

    const handler = await startCapturedProxy(t, {
      assessor: noopAssess,
      port: 0,
      stallTimeoutMs: 50,
      upstream: { host: '127.0.0.1', port: 9004 },
    })

    const okRes = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'claude-sonnet-4-5' }),
      url: '/v1/messages',
    })
    assert.equal(okRes.statusCode, 200)
    assert.equal(mockState.recordedUsage.at(-1)?.provider, PROVIDER_ANTHROPIC)
    assert.equal(mockState.recordedUsage.at(-1)?.wireModel, 'unknown')

    mode = 'timeout'
    const timeoutRes = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'claude-sonnet-4-5' }),
      url: '/v1/messages',
    })
    assert.equal(timeoutRes.statusCode, 504)

    mode = 'error'
    const errorRes = await dispatchFake(handler, {
      body: JSON.stringify({ model: 'claude-sonnet-4-5' }),
      url: '/v1/messages',
    })
    assert.equal(errorRes.statusCode, 502)

    mockState.dispatchResponsesRequest = async (_req, res, inner) => {
      await inner(
        { headers: {}, method: 'POST', url: '/v1/messages' } as IncomingMessage,
        res,
      )
    }
    mockState.readBody = async () =>
      Buffer.from(JSON.stringify({ model: 'claude-sonnet-4-5' }))

    for (const m of ['late-timeout', 'late-error'] as const) {
      mode = m
      const fake = makeFakeRes()
      activeRes = fake.res
      await handler(
        { headers: {}, method: 'POST', url: '/v1/messages' } as IncomingMessage,
        fake.res,
      )
      await fake.wait()
      assert.equal(fake.destroyed, true)
    }
  })
})

describe('main and CLI entrypoint', () => {
  beforeEach(resetMocks)

  test('main handles normal start, refresh callbacks, EADDRINUSE, and unexpected errors', async t => {
    let refreshStartCalls = 0
    let sentinelCalls = 0
    let closeIdleCalls = 0
    const exitCodes: number[] = []
    let capturedRefreshConfig:
      | {
          notify?: (msg: string) => void
          onDrain?: () => void
          onIdle: () => void
        }
      | undefined

    mockState.parsePortArg = () => 0
    mockState.serviceOwnsProcess = async () => true
    mockState.startMemorySentinel = () => {
      sentinelCalls += 1
    }
    mockState.createBalancerRefresh = async cfg => {
      capturedRefreshConfig = cfg
      return {
        health: () => ({
          activeRequests: 0,
          fingerprint: 'fp',
          instance: 'inst',
          pending: false,
          pid: 1,
          policy: 'auto',
          source: 'current',
          supervised: true,
        }),
        isDraining: () => false,
        shutdown: () => {},
        start: () => {
          refreshStartCalls += 1
        },
        stop: () => {},
        tick: async () => {},
        track: () => {},
      }
    }

    const originalGetBuiltin = process.getBuiltinModule.bind(process)
    const realHttp = originalGetBuiltin('node:http')
    let serverMode: 'ok' | 'eaddrinuse' | 'eacces' = 'ok'

    const httpStub = mock.method(process, 'getBuiltinModule', (id: string) => {
      if (id === 'node:http') {
        return {
          ...realHttp,
          createServer: (
            handler: (
              req: IncomingMessage,
              res: ServerResponse,
            ) => Promise<void>,
          ) => {
            const srv = realHttp.createServer(handler)
            const origCloseIdle = srv.closeIdleConnections?.bind(srv)
            srv.closeIdleConnections = () => {
              closeIdleCalls += 1
              origCloseIdle?.()
            }
            if (serverMode !== 'ok') {
              srv.listen = () => {
                queueMicrotask(() => {
                  const err = Object.assign(new Error(serverMode), {
                    code: serverMode === 'eaddrinuse' ? 'EADDRINUSE' : 'EACCES',
                  })
                  srv.emit('error', err)
                })
                return srv
              }
            }
            return srv
          },
        }
      }
      return originalGetBuiltin(id)
    })
    t.after(() => httpStub.mock.restore())

    const exitStub = mock.method(process, 'exit', (code?: number) => {
      exitCodes.push(code ?? 0)
      return undefined as never
    })
    t.after(() => exitStub.mock.restore())

    const sigtermBefore = process.listeners('SIGTERM').length
    const sigintBefore = process.listeners('SIGINT').length
    const unhandledBefore = process.listeners('unhandledRejection').length

    assert.equal(await proxy.main(), 0)
    assert.equal(refreshStartCalls, 1)
    assert.equal(sentinelCalls, 1)

    const newUnhandled = process
      .listeners('unhandledRejection')
      .slice(unhandledBefore)
    for (const fn of newUnhandled) {
      ;(fn as (reason: unknown) => void)(new Error('ignored'))
      process.off('unhandledRejection', fn)
    }
    for (const fn of process.listeners('SIGTERM').slice(sigtermBefore)) {
      process.off('SIGTERM', fn)
    }
    for (const fn of process.listeners('SIGINT').slice(sigintBefore)) {
      process.off('SIGINT', fn)
    }

    assert.ok(capturedRefreshConfig)
    capturedRefreshConfig.notify?.('refresh available')
    assert.ok(
      mockState.logs.some(
        l => l.level === 'info' && l.message === 'refresh available',
      ),
    )
    capturedRefreshConfig.onDrain?.()
    capturedRefreshConfig.onIdle()
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(closeIdleCalls >= 2, true)
    assert.deepEqual(exitCodes, [0])

    serverMode = 'eaddrinuse'
    assert.equal(await proxy.main(), 0)
    assert.ok(
      mockState.logs.some(l => l.message.includes('already listening on :0')),
    )

    serverMode = 'eacces'
    await assert.rejects(() => proxy.main(), { code: 'EACCES' })
  })

  test('CLI entrypoint executes main via --import registerHooks cleanly', t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-proxy-cli-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))

    const preloadPath = path.join(tmp, 'preload.mjs')
    const refreshMock = path.join(tmp, 'refresh-mock.mjs')
    const serviceMock = path.join(tmp, 'service-mock.mjs')
    const sentinelMock = path.join(tmp, 'sentinel-mock.mjs')
    const scriptOutMock = path.join(tmp, 'script-output-mock.mjs')
    const infraMock = path.join(tmp, 'infra-mock.mjs')

    writeFileSync(
      scriptOutMock,
      `import process from 'node:process'
export function getScriptLogger() {
  const out = msg => process.stdout.write(msg + '\\n')
  return { info: out, log: out, success: out, warn: out, error: out, fail: out }
}
`,
    )
    writeFileSync(infraMock, `export function parsePortArg() { return 0 }\n`)
    writeFileSync(
      serviceMock,
      `export async function serviceOwnsProcess() { return false }\n`,
    )
    writeFileSync(sentinelMock, `export function startMemorySentinel() {}\n`)
    writeFileSync(
      refreshMock,
      `export async function createBalancerRefresh(config) {
  return {
    health: () => ({ activeRequests: 0, fingerprint: 'f', instance: 'i', pending: false, pid: 1, policy: 'auto', source: 'current', supervised: false }),
    isDraining: () => false,
    shutdown: () => config.onIdle(),
    start: () => { setTimeout(() => config.onIdle(), 10) },
    stop: () => {},
    tick: async () => {},
    track: () => {},
  }
}
`,
    )
    writeFileSync(
      preloadPath,
      `import { registerHooks } from 'node:module'
const map = new Map([
  ['./refresh/runtime.mts', ${JSON.stringify(pathToFileURL(refreshMock).href)}],
  ['./service/index.mts', ${JSON.stringify(pathToFileURL(serviceMock).href)}],
  ['./memory-sentinel.mts', ${JSON.stringify(pathToFileURL(sentinelMock).href)}],
  ['../infra.mts', ${JSON.stringify(pathToFileURL(infraMock).href)}],
  ['../../process/script-output.mts', ${JSON.stringify(pathToFileURL(scriptOutMock).href)}],
])
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/ai/balancer/proxy.mts')) {
      const target = map.get(specifier)
      if (target) {
        return { shortCircuit: true, url: target }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
    )

    const res = spawnSync(
      process.execPath,
      ['--import', preloadPath, path.join(BALANCER_DIR, 'proxy.mts')],
      { encoding: 'utf8' },
    )
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /ai-balancer proxy listening on :/)
  })
})
