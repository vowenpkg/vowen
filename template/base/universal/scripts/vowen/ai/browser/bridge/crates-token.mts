import crypto from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { httpRequest } from '@fleet/lib-stable/http-request'
import { invalidateCratesBrowserCredential } from '../../../registry/cargo/browser/store.mts'
import { storeCratesBrowserCredential } from '../../../registry/cargo/browser/validation.mts'
import {
  CRATES_TOKEN_LIFETIME_MS,
  CRATES_TOKEN_REQUEST_TIMEOUT_MS,
  validCratesTokenInput,
} from './crates-token-schema.mts'
import type {
  BrowserBridgeRequest,
  BrowserBridgeResponse,
} from './protocol.mts'

interface PendingCratesToken {
  privateKey: KeyObject
  label: string
  crates: string[]
  expiresAt: string
  deadline: number
  sessionId: string
  cancelled: boolean
  timer: ReturnType<typeof setTimeout>
}

interface CratesTokenLease {
  persistence: Promise<void>
  aborted: boolean
  abortPromise?: Promise<boolean> | undefined
  token: string
  tokenId: number
  crates: string[]
  expiresAt: string
  account: string
  sessionId: string
  timer: ReturnType<typeof setTimeout>
}

export interface CratesTokenDependencies {
  store: typeof storeCratesBrowserCredential
  invalidate: typeof invalidateCratesBrowserCredential
  revoke: (token: string) => Promise<void>
  now: () => number
}

function validateCratesEnvelope(
  entry: PendingCratesToken,
  result: Record<string, unknown>,
  now: number,
): asserts result is Record<string, unknown> & {
  account: string
  tokenId: number
} {
  if (
    entry.cancelled ||
    now >= entry.deadline ||
    result['label'] !== entry.label ||
    result['sessionId'] !== entry.sessionId ||
    result['expiresAt'] !== entry.expiresAt ||
    JSON.stringify(result['crates']) !== JSON.stringify(entry.crates) ||
    result['origin'] !== 'https://crates.io' ||
    !Number.isSafeInteger(result['tokenId']) ||
    typeof result['account'] !== 'string' ||
    !/^[a-z0-9-]{1,100}$/iu.test(result['account'])
  ) {
    throw new Error('CRATES_TOKEN_ENVELOPE_INVALID')
  }
}

function decryptCratesEnvelope(
  entry: PendingCratesToken,
  result: Record<string, unknown>,
): string {
  if (
    typeof result['sealedToken'] !== 'string' ||
    result['sealedToken'].length > 1024
  ) {
    throw new Error('CRATES_TOKEN_ENVELOPE_INVALID')
  }
  const bytes = crypto.privateDecrypt(
    {
      key: entry.privateKey,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
      oaepLabel: Buffer.from(entry.label),
    },
    Buffer.from(result['sealedToken'], 'base64'),
  )
  try {
    return bytes.toString('utf8')
  } finally {
    bytes.fill(0)
  }
}

export async function revokeCratesToken(token: string): Promise<void> {
  const result = await httpRequest('https://crates.io/api/v1/tokens/current', {
    method: 'DELETE',
    headers: {
      authorization: token,
      'user-agent': 'keel-crates-auth',
    },
    timeout: 20_000,
    followRedirects: false,
    retries: 0,
  })
  if (result.status < 200 || result.status >= 300) {
    throw new Error('CRATES_TOKEN_REVOKE_FAILED')
  }
}

export function createCratesTokenTransport(
  options: Partial<CratesTokenDependencies> = {},
) {
  const dependencies = {
    store: storeCratesBrowserCredential,
    invalidate: invalidateCratesBrowserCredential,
    revoke: revokeCratesToken,
    now: Date.now,
    ...options,
  }
  const pending = new Map<string, PendingCratesToken>()
  const leases = new Map<string, CratesTokenLease>()
  const acknowledgments = new Map<string, string>()
  async function abort(label: string): Promise<boolean> {
    const lease = leases.get(label)
    if (!lease) {
      return true
    }
    if (lease.abortPromise) {
      return lease.abortPromise
    }
    lease.aborted = true
    clearTimeout(lease.timer)
    lease.abortPromise = (async () => {
      const revoked = await dependencies.revoke(lease.token).then(
        () => true,
        () => false,
      )
      await lease.persistence.catch(() => {})
      const invalidated = await dependencies
        .invalidate({
          tokenId: lease.tokenId,
          crates: lease.crates,
          account: lease.account,
        })
        .then(
          () => true,
          () => false,
        )
      leases.delete(label)
      lease.token = ''
      return revoked && invalidated
    })()
    return lease.abortPromise
  }
  function discard(requestId: string) {
    const request = pending.get(requestId)
    if (request) {
      request.cancelled = true
    }
    const label = acknowledgments.get(requestId)
    if (label) {
      acknowledgments.delete(requestId)
      void abort(label).catch(() => {})
    }
  }
  function prepare(request: BrowserBridgeRequest): BrowserBridgeRequest {
    if (request.operation !== 'session.action') {
      return request
    }
    const input = request.payload['input'] as Record<string, unknown>
    if (request.payload['action'] === 'crates.token.commit') {
      const label = String(input['label'])
      const lease = leases.get(label)
      if (!lease || lease.aborted || lease.sessionId !== request.sessionId) {
        throw new Error('CRATES_TOKEN_ACK_INVALID')
      }
      acknowledgments.set(request.requestId, label)
      return request
    }
    if (request.payload['action'] !== 'crates.token.bootstrap') {
      return request
    }
    if (
      !validCratesTokenInput(input) ||
      input['transport'] !== undefined ||
      !request.sessionId ||
      pending.has(request.requestId)
    ) {
      throw new Error('CRATES_TOKEN_REQUEST_INVALID')
    }
    const crates = (input['crates'] as string[]).toSorted()
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 3072,
    })
    const now = dependencies.now()
    const expiresAt = new Date(now + CRATES_TOKEN_LIFETIME_MS).toISOString()
    const deadline = now + CRATES_TOKEN_REQUEST_TIMEOUT_MS
    const label = crypto
      .createHash('sha256')
      .update(
        JSON.stringify([
          request.requestId,
          request.sessionId,
          crates,
          expiresAt,
        ]),
      )
      .digest('hex')
    const timer = setTimeout(
      () => pending.delete(request.requestId),
      CRATES_TOKEN_REQUEST_TIMEOUT_MS + 60_000,
    )
    timer.unref()
    pending.set(request.requestId, {
      privateKey,
      label,
      crates,
      expiresAt,
      deadline,
      sessionId: request.sessionId,
      cancelled: false,
      timer,
    })
    return {
      ...request,
      payload: {
        ...request.payload,
        input: {
          crates,
          transport: {
            publicKey: publicKey
              .export({ type: 'spki', format: 'der' })
              .toString('base64'),
            label,
            expiresAt,
            deadline,
          },
        },
      },
    }
  }
  async function consumeAcknowledgment(
    response: BrowserBridgeResponse,
    ack: string,
  ): Promise<BrowserBridgeResponse> {
    acknowledgments.delete(response.requestId)
    const lease = leases.get(ack)
    if (
      !lease ||
      lease.aborted ||
      !response.ok ||
      response.result?.['state'] !== 'committed'
    ) {
      await abort(ack)
      return {
        effect: response.effect,
        requestId: response.requestId,
        sessionRevision: response.sessionRevision,
        ok: true,
        result: { state: 'failed' },
      }
    }
    leases.delete(ack)
    clearTimeout(lease.timer)
    lease.token = ''
    return {
      ...response,
      result: {
        state: 'stored',
        tokenId: lease.tokenId,
        crates: lease.crates,
        expiresAt: lease.expiresAt,
        account: lease.account,
      },
    }
  }
  async function consume(
    response: BrowserBridgeResponse,
  ): Promise<BrowserBridgeResponse> {
    const ack = acknowledgments.get(response.requestId)
    if (ack) {
      return await consumeAcknowledgment(response, ack)
    }
    const entry = pending.get(response.requestId)
    if (!entry) {
      return response.result?.['state'] === 'sealed'
        ? { ...response, result: { state: 'failed' } }
        : response
    }
    pending.delete(response.requestId)
    clearTimeout(entry.timer)
    const result = response.result
    const safeResponse = {
      effect: response.effect,
      requestId: response.requestId,
      sessionRevision: response.sessionRevision,
      ok: true,
      result: { state: 'failed' },
    }
    if (!response.ok || result?.['state'] !== 'sealed') {
      return safeResponse
    }
    let token: string | undefined
    try {
      token = decryptCratesEnvelope(entry, result)
      if (!/^cio[A-Za-z0-9_-]{20,200}$/u.test(token)) {
        throw new Error('CRATES_TOKEN_VALUE_INVALID')
      }
      validateCratesEnvelope(entry, result, dependencies.now())
      const timer = setTimeout(() => {
        void abort(entry.label).catch(() => {})
      }, 60_000)
      timer.unref()
      const storedInput = {
        token,
        tokenId: result['tokenId'] as number,
        crates: entry.crates,
        expiresAt: entry.expiresAt,
        account: result['account'],
      }
      const persistence = Promise.resolve().then(() =>
        dependencies.store(storedInput),
      )
      const lease: CratesTokenLease = {
        ...storedInput,
        sessionId: entry.sessionId,
        timer,
        persistence,
        aborted: false,
      }
      leases.set(entry.label, lease)
      await persistence
      if (lease.aborted) {
        throw new Error('CRATES_TOKEN_STORAGE_EXPIRED')
      }
      return {
        ...safeResponse,
        result: { state: 'pending-commit', label: entry.label },
      }
    } catch {
      if (leases.has(entry.label)) {
        const revoked = await abort(entry.label)
        return {
          ...safeResponse,
          result: { state: revoked ? 'failed' : 'revoke-failed' },
        }
      }
      if (token) {
        try {
          await dependencies.revoke(token)
        } catch {
          return { ...safeResponse, result: { state: 'revoke-failed' } }
        }
      }
      return safeResponse
    } finally {
      token = undefined
    }
  }
  async function close() {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer)
    }
    pending.clear()
    acknowledgments.clear()
    await Promise.allSettled([...leases.keys()].map(label => abort(label)))
  }
  return { __proto__: null, prepare, consume, discard, close }
}
