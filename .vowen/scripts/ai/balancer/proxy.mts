#!/usr/bin/env node
import {
  providerModelFromBody,
  refuseBlockedProviderRequest,
} from './request/policy.mts'
import { dispatchResponsesRequest } from './responses/dispatch.mts'
import { dispatchTypeSafeRequest } from './typesafe/dispatch.mts'
import type { TypeSafeDispatchOptions } from './typesafe/dispatch.mts'
import { copilotBodyConfig } from './copilot/request.mts'
/**
 * @file Local inference gateway for Anthropic Messages and Codex Responses.
 *   Provider routing, image adaptation, paid-seat policy, and failover share
 *   the same Messages pipeline. The Responses adapter translates the client
 *   wire format before routing and translates the result back before delivery.
 *   AI_BALANCER_UPSTREAM_HOP can interpose a local service. Failed health
 *   probes fall back to the configured provider. Transport handles buffering
 *   and TLS; provider credentials are attached only after the destination is
 *   selected. Claude Code requires >=2.1.237 for correct prompt-cache keys with
 *   a custom base URL. Managed launchers supply a process-scoped routing
 *   configuration. Usage: node .vowen/scripts/ai/balancer/proxy.mts [--port
 *   7778]
 */

// Type-only. A VALUE import of node:http builds the native HTTPParser binding,
// whose global handle V8 refuses to serialize, and this module reaches the
// snapshot dispatch pack through the ai-balancer hooks, so the loads below are
// deferred to call time via process.getBuiltinModule().
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import process from 'node:process'
import { createBalancerRefresh } from './refresh/runtime.mts'
import type { BalancerRefreshController } from './refresh/runtime.mts'
import type { BalancerRefreshHealth } from './refresh/state.mts'
import { balancerUpdatePolicy } from './refresh/source.mts'
import { serviceOwnsProcess } from './service/index.mts'

import { getScriptLogger } from '../../process/script-output.mts'

import { FLOOR_MODEL } from '../../lib/known-models.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { parsePortArg } from '../infra.mts'
import { runMain } from '../../process/main/run.mts'
import { PROVIDER_ANTHROPIC } from '../../spend/offload.mts'

import type { replaceImageInputs } from './image/inputs.mts'
import { createBalancerImageAssessor } from './image/assessor.mts'
import {
  looksLikeContextLimitError,
  openAIErrorToAnthropic,
} from './openai-to-anthropic.mts'
import {
  balancerError,
  everyProviderRateLimitedError,
  providerCredentialMissingError,
  providerStalledError,
  providerUnreachableError,
  rungModelNotDeployedError,
} from './errors.mts'
import {
  buildImageRetryBody,
  looksLikeImageError,
  mapToPrimaryModel,
  reconnectCommandsFor,
} from './routing.mts'
import {
  buildFailoverLadder as buildFailoverLadderImpl,
  looksLikeModelNotFound,
  shouldFailover,
} from './failover/index.mts'
import { buildFailoverAttempt } from './failover/candidate.mts'
import {
  estimateBodyTokens,
  isCompactionRequest,
  orderLadderByContext,
} from './context-budget.mts'
import { warnOnTrainingRung } from './training-warning.mts'
import {
  declaredPurpose,
  filterLadderForPurpose,
  noPaidRungError,
  primaryRungVerdict,
} from './rung-policy.mts'
import {
  credentialOwnerFor,
  recordUsage,
  usageFromResponse,
} from './usage-ledger.mts'
import {
  canUseTrainingModels,
  filterLadderForTrainingPolicy,
  getTrainingBlockReason,
  modelTrainsOnData,
} from '../model/training-policy.mts'
import {
  agentForUpstream,
  DEFAULT_PORT,
  discoverUpstream,
  HEALTH_PATH,
  PRIMARY_PROVIDER,
  PROVIDER_UPSTREAMS,
  providerWireModelId,
  readBody,
  requestForUpstream,
  sendUpstreamResponse,
  UPSTREAM_STALL_TIMEOUT_MS,
} from './transport.mts'
import {
  readBalancerRequestBody,
  resolveBalancerRequestPrimary,
} from './request/facts.mts'
import { resolveBalancerRoute } from './request/route.mts'
import { buildUpstreamHead } from './upstream/head.mts'
import { startMemorySentinel } from './memory-sentinel.mts'

import type { BalancerUpstream, UpstreamAddress } from './transport.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import { errorMessage } from '../../errors/message.mts'

import { isErrnoException } from '../../errors/predicates.mts'

const logger = getScriptLogger()

export {
  discoverUpstream,
  aiahUpstream,
  providerWireModelId,
  readBody,
  requestForUpstream,
  sendUpstreamResponse,
  transformBodyIfImage,
  upstreamHostHeader,
} from './transport.mts'
export type { BalancerUpstream } from './transport.mts'
export {
  anthropicToOpenAI,
  flattenToolResultContent,
} from './anthropic/to-openai.mts'
export {
  buildFailoverLadder,
  failoverProviders,
  primaryRequiresOpenAI,
  shouldFailover,
} from './failover/index.mts'
export type { FailoverCandidate } from './failover/index.mts'
export {
  anthropicModelFamily,
  attachProviderCredential,
  buildImageRetryBody,
  looksLikeImageError,
  mapToPrimaryModel,
} from './routing.mts'

export function usageRecorder(
  provider: string,
  wireModel: string,
): (served: Record<string, unknown>) => void {
  return served => {
    const usage = usageFromResponse(served)
    if (usage !== undefined) {
      recordUsage({
        ...usage,
        at: new Date().toISOString(),
        attribution: 'dispatched-v1',
        credential: credentialOwnerFor(provider),
        provider,
        wireModel,
      })
    }
  }
}

function servedProviderForRoute(routeKind: string, primary: string): string {
  return routeKind === 'passthrough' ? PROVIDER_ANTHROPIC : primary
}

/**
 * Answer a health probe directly — the balancer is its own health target, so
 * this arm never reaches an upstream. Returns true when the response was
 * written and the caller must stop handling the request.
 */
export function answerBalancerHealthCheck(
  req: IncomingMessage,
  res: ServerResponse,
  options: { refresh?: BalancerRefreshHealth | undefined } = {},
): boolean {
  const { refresh } = { __proto__: null, ...options } as typeof options
  if (req.url !== HEALTH_PATH) {
    return false
  }
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ status: 'ok', ...(refresh ? { refresh } : {}) }))
  return true
}

/**
 * Answer a request whose body went over the size cap with a fast 413, never a
 * hung or bloated turn.
 */
/**
 * The 400-retry backstop's carry, or undefined when a 400 retry cannot help.
 */
export type ImageRetryContext = {
  model: string | undefined
  parsed: Record<string, unknown>
  path: string
  primary: BalancerUpstream
  retried: boolean
  translate: boolean
  upstream: UpstreamAddress
}

/**
 * Build the 400-retry backstop context. Set only when an image was sent toward
 * a non-Anthropic primary, where a 400 is possible. The retry degrades the
 * image to text and re-sends to the same upstream so the turn still lands.
 */
export function buildImageRetryContext(config: {
  carriesImage: boolean
  model: string | undefined
  parsed: Record<string, unknown> | undefined
  path: string
  primary: BalancerUpstream
  translate: boolean
  upstream: UpstreamAddress
}): ImageRetryContext | undefined {
  const { parsed, primary } = config
  if (
    !config.carriesImage ||
    parsed === undefined ||
    primary === PROVIDER_ANTHROPIC
  ) {
    return undefined
  }
  return {
    model: config.model,
    parsed,
    path: config.path,
    primary,
    retried: false,
    translate: config.translate,
    upstream: config.upstream,
  }
}

/**
 * The 429/529 failover carry, or undefined when the ladder cannot be walked.
 */
export type LadderFailoverContext = {
  carriesImage: boolean
  family: string
  model: string | undefined
  parsed: Record<string, unknown>
  primary: BalancerUpstream
  retried: boolean
}

/**
 * Build the 429/529 failover context. Set when the request was routed to a
 * primary via OpenAI conversion. The failover walks the provider ladder and
 * retries on the next serving rung, preserving image capability and effort.
 * One pass per request.
 */
export function buildLadderFailoverContext(config: {
  carriesImage: boolean
  family: string | undefined
  model: string | undefined
  parsed: Record<string, unknown> | undefined
  primary: BalancerUpstream
  routedToPrimary: boolean
}): LadderFailoverContext | undefined {
  const { family, parsed } = config
  if (!config.routedToPrimary || parsed === undefined || family === undefined) {
    return undefined
  }
  return {
    carriesImage: config.carriesImage,
    family,
    model: config.model,
    parsed,
    primary: config.primary,
    retried: false,
  }
}

export function endWithOversizedBodyError(res: ServerResponse): void {
  res.writeHead(413, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: 'ai-balancer: request body too large' }))
}

/**
 * Refuse a request that names a model which trains on the prompt once this
 * session has read a private or unknown repo. The refusal belongs here rather
 * than at the failover ladder: the ladder only covers models the balancer
 * picks, and this one the client named itself. Returns true when the response
 * was written and the caller must stop handling the request.
 */
export function refuseTrainingModelRequest(
  res: ServerResponse,
  model: string | undefined,
): boolean {
  if (
    model === undefined ||
    !modelTrainsOnData(model) ||
    canUseTrainingModels()
  ) {
    return false
  }
  const reason = getTrainingBlockReason() ?? 'a private or unknown repo'
  res.writeHead(403, { 'content-type': 'application/json' })
  res.end(
    JSON.stringify(
      balancerError(
        'permission_error',
        `ai-balancer refused ${model}: it trains on the prompt and this session read ${reason}. ` +
          'Fix: name a paid model, or take the training-model bypass.',
      ),
    ),
  )
  return true
}

function refuseBalancerRequest(
  res: ServerResponse,
  model: string | undefined,
  host: string | undefined,
): boolean {
  const mapped =
    model === undefined ? undefined : mapToPrimaryModel(model, PRIMARY_PROVIDER)
  return (
    refuseBlockedProviderRequest(res, model, PRIMARY_PROVIDER, host, mapped) ||
    refuseTrainingModelRequest(res, model)
  )
}

/**
 * Start the balancer proxy.
 *
 * The `probe` and `assessor` parameters are injected so the server is testable
 * with no network and no real vision model. In production both default to the
 * real implementations.
 */
export async function startBalancerProxy(config: {
  readonly refresh?: BalancerRefreshController | undefined
  readonly port?: number | undefined
  readonly probe?:
    | ((upstream: { host: string; port: number }) => Promise<boolean>)
    | undefined
  readonly assessor?: Parameters<typeof replaceImageInputs>[1] | undefined
  /**
   * Overrides DEFAULT_MAX_BODY_BYTES. Tests inject a tiny value so the 413
   * path runs on a small payload.
   */
  readonly maxBodyBytes?: number | undefined
  /**
   * Overrides UPSTREAM_STALL_TIMEOUT_MS. Tests inject a tiny value so the
   * stall path runs in milliseconds instead of minutes.
   */
  readonly stallTimeoutMs?: number | undefined
  /**
   * A fixed upstream, skipping hop discovery entirely. Tests inject this so the
   * mock upstream on an ephemeral port is used directly.
   */
  readonly upstream?: { host: string; port: number } | undefined
  readonly typesafe?: TypeSafeDispatchOptions | undefined
}): Promise<Server> {
  const cfg = { __proto__: null, ...config } as typeof config
  const port = cfg.port ?? DEFAULT_PORT
  const defaultProbe = async (upstream: {
    host: string
    port: number
  }): Promise<boolean> => {
    return new Promise<boolean>(resolve => {
      const req = process.getBuiltinModule('node:http').request(
        {
          host: upstream.host,
          path: HEALTH_PATH,
          port: upstream.port,
          timeout: 250,
        },
        res => {
          res.resume()
          resolve((res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300)
        },
      )
      req.on('error', () => resolve(false))
      req.on('timeout', () => {
        req.destroy()
        resolve(false)
      })
      req.end()
    })
  }
  const probe = cfg.probe ?? defaultProbe
  const assess = cfg.assessor ?? createBalancerImageAssessor()
  const stallTimeoutMs = cfg.stallTimeoutMs ?? UPSTREAM_STALL_TIMEOUT_MS

  const server = process
    .getBuiltinModule('node:http')
    .createServer(async (incomingRequest, outgoingResponse) => {
      if (
        answerBalancerHealthCheck(incomingRequest, outgoingResponse, {
          refresh: cfg.refresh?.health(),
        })
      ) {
        return
      }
      if (cfg.refresh?.isDraining()) {
        outgoingResponse.writeHead(503, { connection: 'close' })
        outgoingResponse.end()
        return
      }
      cfg.refresh?.track(outgoingResponse)

      if (
        await dispatchTypeSafeRequest(incomingRequest, outgoingResponse, {
          maxRequestBytes: cfg.maxBodyBytes,
          ...cfg.typesafe,
        })
      ) {
        return
      }
      await dispatchResponsesRequest(
        incomingRequest,
        outgoingResponse,
        async (req, res) => {
          const body = await readBody(req, { maxBytes: cfg.maxBodyBytes })
          if (body === undefined) {
            endWithOversizedBodyError(res)
            return
          }

          // The model decides the route: an Anthropic model routes to the primary
          // provider with its equivalent, anything else passes through as usual.
          const { model, parsed } = await readBalancerRequestBody(body)

          if (refuseBalancerRequest(res, model, cfg.upstream?.host)) {
            return
          }
          const {
            carriesImage,
            family,
            isAnthropicRequest,
            primary: resolvedPrimary,
          } = resolveBalancerRequestPrimary({ model, parsed })
          // Ask the rung policy BEFORE the first hop, not only during failover.
          // A free seat retains the prompt and drifts out of its language, so a
          // purpose that may not reach one starts at the Anthropic floor the
          // client already holds a paid credential for.
          // A request naming no model names no rung to judge, so the policy has
          // nothing to say and the resolved primary stands.
          const rungVerdict =
            model === undefined
              ? undefined
              : primaryRungVerdict(resolvedPrimary, model)
          const primary =
            rungVerdict === undefined || rungVerdict.admitted
              ? resolvedPrimary
              : PROVIDER_ANTHROPIC

          const route = await resolveBalancerRoute({
            assess,
            body,
            carriesImage,
            family,
            // The injected-upstream test double wins over the alias route, so
            // tests keep their mock.
            hasInjectedUpstream: cfg.upstream !== undefined,
            isAnthropicRequest,
            model,
            parsed,
            primary,
            upstream: cfg.upstream ?? (await discoverUpstream(probe)),
          })
          const { forwarded } = route
          const forwardedModel = providerModelFromBody(forwarded, {
            body,
            model,
          })
          if (
            refuseBlockedProviderRequest(
              res,
              forwardedModel,
              route.upstream.host,
            )
          ) {
            return
          }
          let { upstream } = route
          const { transformed } = route
          // The request was converted to OpenAI format and rerouted to the primary
          // provider's own endpoint — the signal for the path translation and the
          // credential attach below.
          const routedToPrimary = route.kind === 'openai-offload'
          const servedProvider = servedProviderForRoute(route.kind, primary)

          const head = await buildUpstreamHead({
            clientHeaders: req.headers,
            ...copilotBodyConfig(primary, forwarded, parsed),
            contentLength:
              transformed || forwarded !== body ? forwarded.length : undefined,
            primary,
            requestPath: req.url ?? '/',
            routeKind: route.kind,
            upstream,
          })
          if (head.kind === 'credential-missing') {
            res.writeHead(401, { 'content-type': 'application/json' })
            res.end(
              JSON.stringify(
                providerCredentialMissingError(head.provider, {
                  model,
                  reconnect: reconnectCommandsFor(head.provider),
                }),
              ),
            )
            return
          }
          const { headers, path } = head
          upstream = head.upstream
          if (refuseBlockedProviderRequest(res, upstream.host)) {
            return
          }

          // Whether the client asked for a stream — the response translation picks
          // its SSE arm on this, so it is read from the ORIGINAL request body.
          const clientStreamed = parsed?.['stream'] === true

          // The 400-retry backstop context. Set only when an image was sent toward a
          // non-Anthropic primary (where a 400 is possible). The retry degrades the
          // image to text and re-sends to the same upstream so the turn still lands.
          const retryContext = buildImageRetryContext({
            carriesImage,
            model,
            parsed,
            path,
            primary,
            translate: routedToPrimary,
            upstream,
          })

          // The 429/529 failover context. Set when the request was routed to a
          // primary via OpenAI conversion (routedToPrimary). The failover walks the
          // provider ladder and retries on the next serving rung, preserving image
          // capability and effort. One pass per request.
          const failoverContext = buildLadderFailoverContext({
            carriesImage,
            family,
            model,
            parsed,
            primary,
            routedToPrimary,
          })

          const upstreamReq = requestForUpstream(upstream)(
            {
              agent: agentForUpstream(upstream),
              headers,
              host: upstream.host,
              method: req.method,
              path,
              port: upstream.port,
              timeout: stallTimeoutMs,
            },
            (upstreamRes: IncomingMessage) => {
              const status = upstreamRes.statusCode ?? 502
              // 400-retry backstop: on an image-inputs rejection, degrade the image
              // to text and retry once on the same upstream before surfacing the
              // error. The happy path (2xx) streams unchanged; a non-image 400 is
              // surfaced untouched.
              if (
                status === 400 &&
                retryContext !== undefined &&
                !retryContext.retried
              ) {
                const chunks: Buffer[] = []
                upstreamRes.on('data', (c: Buffer) => chunks.push(c))
                upstreamRes.on('end', () => {
                  void (async () => {
                    const errText = Buffer.concat(chunks).toString('utf8')
                    if (!looksLikeImageError(errText)) {
                      // A context-limit 400 is rewritten to the Anthropic shape so
                      // Claude Code's auto-compaction fires, regardless of which
                      // provider returned the error. Other non-image 400s are
                      // translated too when routing through an OpenAI provider,
                      // so the error reaches Claude Code in Anthropic format.
                      if (
                        looksLikeContextLimitError(errText) ||
                        retryContext.translate
                      ) {
                        try {
                          const parsedErr = JSON.parse(errText)
                          const converted = openAIErrorToAnthropic(parsedErr)
                          if (converted !== undefined) {
                            const out = Buffer.from(JSON.stringify(converted))
                            res.writeHead(status, {
                              'content-length': String(out.length),
                              'content-type': 'application/json',
                            })
                            res.end(out)
                            return
                          }
                        } catch {
                          // Not JSON — fall through to raw pass-through.
                        }
                      }
                      res.writeHead(status, upstreamRes.headers)
                      res.end(errText)
                      return
                    }
                    retryContext.retried = true
                    const retryBody = await buildImageRetryBody(
                      retryContext.parsed,
                      retryContext.model,
                      retryContext.primary,
                      assess,
                    )
                    if (retryBody === undefined) {
                      res.writeHead(status, {
                        'content-type': 'application/json',
                      })
                      res.end(errText)
                      return
                    }
                    const retryHead = await buildUpstreamHead({
                      clientHeaders: req.headers,
                      contentLength: retryBody.length,
                      primary: retryContext.primary,
                      ...copilotBodyConfig(
                        retryContext.primary,
                        retryBody,
                        retryContext.parsed,
                      ),
                      requestPath: req.url ?? '/',
                      routeKind: 'openai-offload',
                      upstream: retryContext.upstream,
                    })
                    if (retryHead.kind === 'credential-missing') {
                      res.writeHead(status, {
                        'content-type': 'application/json',
                      })
                      res.end(errText)
                      return
                    }
                    const retryHeaders = retryHead.headers
                    const retryUpstream = retryHead.upstream
                    const retryModel = providerModelFromBody(retryBody)
                    const retryReq = requestForUpstream(retryUpstream)(
                      {
                        agent: agentForUpstream(retryUpstream),
                        headers: retryHeaders,
                        host: retryUpstream.host,
                        method: req.method,
                        path: retryHead.path,
                        port: retryUpstream.port,
                        timeout: stallTimeoutMs,
                      },
                      (retryRes: IncomingMessage) => {
                        sendUpstreamResponse(retryRes, res, {
                          onUsage: usageRecorder(
                            retryContext.primary,
                            typeof retryModel === 'string'
                              ? retryModel
                              : 'unknown',
                          ),
                          provider: retryContext.primary,
                          requestedModel: retryContext.model,
                          streamed: clientStreamed,
                          translate: retryContext.translate,
                        })
                      },
                    )
                    retryReq.on('timeout', () => {
                      retryReq.destroy()
                      if (!res.headersSent) {
                        res.writeHead(504, {
                          'content-type': 'application/json',
                        })
                        res.end(
                          JSON.stringify(
                            providerStalledError(
                              retryContext.primary,
                              retryContext.upstream,
                              stallTimeoutMs,
                            ),
                          ),
                        )
                      } else {
                        res.destroy()
                      }
                    })
                    retryReq.on('error', () => {
                      if (!res.headersSent) {
                        res.writeHead(status, {
                          'content-type': 'application/json',
                        })
                        res.end(errText)
                      } else {
                        res.destroy()
                      }
                    })
                    retryReq.end(retryBody)
                  })().catch((err: unknown) => {
                    if (!res.headersSent) {
                      res.writeHead(502, { 'content-type': 'application/json' })
                      res.end(
                        JSON.stringify(
                          providerUnreachableError(
                            retryContext.primary,
                            retryContext.upstream,
                            { detail: errorMessage(err) },
                          ),
                        ),
                      )
                    }
                  })
                })
                return
              }
              // A 404 from a rung this balancer chose the model id for is a
              // MAPPING fault, not a request fault, so the body is read before the
              // status is forwarded. Left alone, the provider's own "model not
              // found" reaches Claude Code as "there is an issue with the selected
              // model" and sends the operator to a picker that cannot fix it.
              // Narrow on purpose: a 404 whose body is not about a model is a
              // wrong path and stays fatal, untouched.
              if (
                status === 404 &&
                routedToPrimary &&
                failoverContext !== undefined
              ) {
                const notFoundChunks: Buffer[] = []
                upstreamRes.on('data', (c: Buffer) => notFoundChunks.push(c))
                upstreamRes.on('end', () => {
                  const errText = Buffer.concat(notFoundChunks).toString('utf8')
                  if (res.headersSent) {
                    res.destroy()
                    return
                  }
                  if (!looksLikeModelNotFound(errText)) {
                    res.writeHead(status, {
                      'content-type': 'application/json',
                    })
                    res.end(errText)
                    return
                  }
                  const requestedModel = failoverContext.model
                  const mapped =
                    requestedModel === undefined
                      ? undefined
                      : mapToPrimaryModel(
                          requestedModel,
                          failoverContext.primary,
                        )
                  res.writeHead(status, { 'content-type': 'application/json' })
                  res.end(
                    JSON.stringify(
                      rungModelNotDeployedError({
                        provider: failoverContext.primary,
                        requestedModel: requestedModel ?? 'the requested model',
                        wireModel:
                          mapped === undefined
                            ? 'its mapped model'
                            : providerWireModelId(
                                mapped,
                                failoverContext.primary,
                              ),
                      }),
                    ),
                  )
                })
                return
              }
              // 429/529 failover: the primary is rate-limited or overloaded.
              // Walk the provider ladder and retry on the next serving rung,
              // preserving image capability and effort. One pass per request.
              if (
                shouldFailover(status) &&
                failoverContext !== undefined &&
                !failoverContext.retried &&
                routedToPrimary
              ) {
                failoverContext.retried = true
                // Drain the error body before retrying.
                upstreamRes.resume()
                const rawLadder = buildFailoverLadderImpl(
                  failoverContext.family,
                  failoverContext.carriesImage,
                  failoverContext.primary,
                  PROVIDER_UPSTREAMS,
                  failoverContext.model ?? FLOOR_MODEL,
                )
                // Filter out training models if any accessed repo is private.
                const contaminationLadder =
                  filterLadderForTrainingPolicy(rawLadder)
                // Then drop the free rungs outright. The ladder ENDS at the paid
                // seats: running out of those is the correct answer, not a reason to
                // continue on a seat that retains the prompt and drifts out of its
                // language. Only a declared config-repair purpose admits them, and
                // even then they sort last.
                const purpose = declaredPurpose()
                const policyLadder = filterLadderForPurpose(
                  contaminationLadder,
                  purpose,
                )
                // Then rank what is left by capacity. A rate limit is not the only
                // reason a rung cannot serve this turn: a seat whose window is
                // smaller than the request 400s the moment it is tried, and walking
                // to the next too-small seat turns one rate limit into "every
                // provider is rate-limited". Sizing the body once here and dropping
                // the seats that cannot hold it means the ladder that gets walked is
                // the ladder that could actually answer.
                const failoverTokens = estimateBodyTokens(
                  failoverContext.parsed,
                )
                const ladder = orderLadderByContext(
                  policyLadder,
                  failoverTokens,
                )
                const failoverCompacting = isCompactionRequest(
                  failoverContext.parsed,
                )
                void (async () => {
                  for (let i = 0, { length } = ladder; i < length; i += 1) {
                    const candidate = ladder[i]!
                    const attempt = await buildFailoverAttempt({
                      assess,
                      candidate,
                      carriesImage: failoverContext.carriesImage,
                      clientHeaders: req.headers,
                      clientPath: req.url ?? '/',
                      parsed: failoverContext.parsed,
                    })
                    if (!attempt) {
                      continue
                    }
                    // A compaction turn is the whole session in one body, so it is
                    // the worst possible payload to hand a seat that trains on
                    // prompts. Skip such a seat outright rather than warning about
                    // it: there is no version of this request that is safe there.
                    if (
                      failoverCompacting &&
                      modelTrainsOnData(candidate.wireModel)
                    ) {
                      logger.warn(
                        `ai-balancer: skipping ${candidate.wireModel} for a compaction turn - ` +
                          'it trains on prompts and this body carries the whole session.',
                      )
                      continue
                    }
                    warnOnTrainingRung({
                      from: failoverContext.primary,
                      model: candidate.wireModel,
                      provider: candidate.primary,
                    })
                    logger.info(
                      `ai-balancer: ${status} from ${failoverContext.primary}, ` +
                        `failover ${failoverContext.model} → ${candidate.wireModel} via ${candidate.primary}`,
                    )
                    const failoverUpstream =
                      attempt.upstream ?? candidate.upstream
                    const ok = await new Promise<boolean>(resolve => {
                      const fReq = requestForUpstream(failoverUpstream)(
                        {
                          agent: attempt.agent,
                          headers: attempt.headers,
                          host: failoverUpstream.host,
                          method: req.method,
                          path: attempt.path,
                          port: failoverUpstream.port,
                          timeout: stallTimeoutMs,
                        },
                        (fRes: IncomingMessage) => {
                          const fStatus = fRes.statusCode ?? 502
                          if (shouldFailover(fStatus)) {
                            fRes.resume()
                            resolve(false)
                            return
                          }
                          sendUpstreamResponse(fRes, res, {
                            onUsage: usageRecorder(
                              candidate.primary,
                              candidate.wireModel,
                            ),
                            provider: candidate.primary,
                            requestedModel: failoverContext.model,
                            streamed: clientStreamed,
                            translate: true,
                          })
                          resolve(true)
                        },
                      )
                      fReq.on('timeout', () => {
                        fReq.destroy()
                        resolve(false)
                      })
                      fReq.on('error', () => resolve(false))
                      fReq.end(attempt.body)
                    })
                    if (ok) {
                      return
                    }
                  }
                  // Every rung answered 429/529. The error names the ladder that was
                  // actually walked, so the operator sees which seats were tried
                  // rather than a bare "every provider" they cannot verify.
                  if (!res.headersSent) {
                    res.writeHead(status, {
                      'content-type': 'application/json',
                    })
                    res.end(
                      JSON.stringify(
                        purpose === 'general'
                          ? balancerError(
                              'rate_limit_error',
                              noPaidRungError([
                                failoverContext.primary,
                                ...ladder.map(candidate => candidate.primary),
                              ]),
                            )
                          : everyProviderRateLimitedError(
                              [
                                failoverContext.primary,
                                ...ladder.map(candidate => candidate.primary),
                              ],
                              status,
                            ),
                      ),
                    )
                  }
                })().catch((err: unknown) => {
                  if (!res.headersSent) {
                    res.writeHead(502, { 'content-type': 'application/json' })
                    res.end(
                      JSON.stringify(
                        providerUnreachableError(
                          failoverContext.primary,
                          upstream,
                          {
                            detail: errorMessage(err),
                          },
                        ),
                      ),
                    )
                  }
                })
                return
              }
              sendUpstreamResponse(upstreamRes, res, {
                onUsage: usageRecorder(
                  servedProvider,
                  typeof forwardedModel === 'string'
                    ? forwardedModel
                    : 'unknown',
                ),
                requestedModel: model,
                streamed: clientStreamed,
                translate: routedToPrimary,
              })
            },
          )
          upstreamReq.on('timeout', () => {
            // A silent upstream errors the turn instead of hanging it forever.
            // Once response bytes are flowing the client has the stream, so the
            // only signal left is to cut it.
            upstreamReq.destroy()
            if (!res.headersSent) {
              res.writeHead(504, { 'content-type': 'application/json' })
              res.end(
                JSON.stringify(
                  providerStalledError(primary, upstream, stallTimeoutMs),
                ),
              )
            } else {
              res.destroy()
            }
          })
          upstreamReq.on('error', (err: unknown) => {
            if (!res.headersSent) {
              res.writeHead(502, { 'content-type': 'application/json' })
              res.end(
                JSON.stringify(
                  providerUnreachableError(primary, upstream, {
                    detail: errorMessage(err),
                  }),
                ),
              )
            } else {
              res.destroy()
            }
          })
          res.once('close', () => upstreamReq.destroy())
          upstreamReq.end(forwarded)
        },
        { maxBodyBytes: cfg.maxBodyBytes },
      )
    })

  server.listen(port, '127.0.0.1')
  // Both listeners are attached, and the loser is removed on settle. Without an
  // 'error' listener a concurrent starter's EADDRINUSE is an unhandled 'error'
  // event: the process dies of an uncaught exception whose stack goes to a
  // stdio-ignored detached spawn, so the start looks silently failed rather
  // than losing a race.
  await new Promise<void>((resolve, reject) => {
    const onError = (err: unknown) => {
      server.removeListener('listening', onListening)
      reject(err)
    }
    function onListening() {
      server.removeListener('error', onError)
      resolve()
    }
    server.once('listening', onListening)
    server.once('error', onError)
  })
  // The BOUND port, not the requested one: port 0 asks the OS to pick, so the
  // request is 0 and only the address carries the port a client can reach.
  const address = server.address()
  const boundPort =
    typeof address === 'object' && address !== null ? address.port : port
  logger.info(`ai-balancer proxy listening on :${boundPort}`)
  return server
}

export async function main(): Promise<number> {
  const portArg = parsePortArg(process.argv, DEFAULT_PORT)
  let server: Server
  const refresh = await createBalancerRefresh({
    notify: message => logger.info(message),
    onDrain: () => {
      server.closeIdleConnections?.()
    },
    onIdle: () => {
      server.close(() => {
        process.exit(0)
      })
      server.closeIdleConnections?.()
    },
    policy: balancerUpdatePolicy(),
    supervised: await serviceOwnsProcess(process.pid),
  })
  try {
    server = await startBalancerProxy({
      port: portArg,
      refresh,
    })
  } catch (err) {
    if (isErrnoException(err) && err.code === 'EADDRINUSE') {
      logger.info(`ai-balancer proxy already listening on :${portArg}`)
      return 0
    }
    throw err
  }
  process.on('unhandledRejection', () => {})
  // The supervised process keeps memory policing alive outside the harness.
  startMemorySentinel()
  refresh.start()
  process.on('SIGTERM', refresh.shutdown)
  process.on('SIGINT', refresh.shutdown)
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'a vowen-owned HTTP hop that routes image turns to a vision-capable model or degrades them to text before they reach a text-only model',
  help: `Usage: node .vowen/scripts/ai/balancer/proxy.mts [--port 7778]

Sits between Claude Code and api.anthropic.com. A request carrying an image is
routed to a vision-capable model when one is available, or degraded to a text
assessment before forwarding, so a text-only model stops answering 400. Fail
open: an assessor that throws leaves a labelled placeholder, never the image.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
