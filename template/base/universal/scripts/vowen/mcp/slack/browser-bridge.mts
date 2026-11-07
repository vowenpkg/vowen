/**
 * @file Reads Slack through the Keel Bridge using the normalized Slack read
 *   request.
 */

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import { selectBrowserBridgeId } from '../../ai/browser/bridge/browser-selection.mts'
import { verifyBrowserBridgeInstallation } from '../../ai/browser/bridge/installation.mts'
import { sendBrowserBridgeRequest } from '../../ai/browser/bridge/transport.mts'
import { parseSlackArgumentsRef } from './format.mts'
import { SlackSignInRequiredError } from './browser/errors.mts'
import type { SlackBrowserReadRequest } from './browser.mts'

const SLACK_BRIDGE_READ_WAIT_MS = 30_000
const SLACK_BRIDGE_POLL_INTERVAL_MS = 500

function waitForBridgePoll(signal?: AbortSignal | undefined): Promise<void> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const finish = () => {
      signal?.removeEventListener('abort', abort)
      clearTimeout(timer)
      resolve()
    }
    const abort = () => {
      signal?.removeEventListener('abort', abort)
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(finish, SLACK_BRIDGE_POLL_INTERVAL_MS)
    signal?.addEventListener('abort', abort, { once: true })
  })
}

function bridgeError(response: {
  error?: { message?: string | undefined } | undefined
}): Error {
  return new Error(response.error?.message ?? 'Keel Bridge Slack read failed')
}

function slackMessages(result: unknown): string[] {
  if (!isPlainObject(result) || !isPlainObject(result['structured'])) {
    return []
  }
  const messages = result['structured']['slackMessages']
  return Array.isArray(messages)
    ? messages.filter(
        (message): message is string =>
          typeof message === 'string' && message.trim().length > 0,
      )
    : []
}

function slackAuthenticated(result: unknown): boolean {
  return (
    isPlainObject(result) &&
    isPlainObject(result['structured']) &&
    result['structured']['authenticated'] === true
  )
}

export async function readSlackThroughKeelBridge(
  request: SlackBrowserReadRequest,
): Promise<string> {
  const session = await startSlackBridgeRead(request)
  try {
    return await observeSlackBridgeRead(request, session)
  } finally {
    await sendBrowserBridgeRequest({
      operation: 'session.cleanup',
      payload: { browserId: session.browserId },
      sessionId: session.sessionId,
      sessionRevision: session.sessionRevision,
      sourceFingerprint: session.sourceFingerprint,
      timeoutMs: SLACK_BRIDGE_READ_WAIT_MS,
    }).catch(() => undefined)
  }
}

interface SlackBridgeReadSession {
  browserId: string
  sessionId: string
  sessionRevision: number
  sourceFingerprint: string
}

async function startSlackBridgeRead(
  request: SlackBrowserReadRequest,
): Promise<SlackBridgeReadSession> {
  request.signal?.throwIfAborted()
  const installation = await verifyBrowserBridgeInstallation()
  if (!installation.valid || !installation.sourceFingerprint) {
    throw new Error('Keel Browser Bridge is not installed or is out of date')
  }
  const sourceFingerprint = installation.sourceFingerprint
  const status = await sendBrowserBridgeRequest({
    operation: 'browser.status',
    sourceFingerprint,
  })
  if (!status.ok) {
    throw bridgeError(status)
  }
  const browserId = selectBrowserBridgeId(status.result?.['browserIds'])
  const reference =
    request.name === 'read_thread'
      ? parseSlackArgumentsRef(request.args)
      : undefined
  const targetUrl = slackBridgeTargetUrl(request, reference)
  const started = await sendBrowserBridgeRequest({
    operation: 'session.start',
    payload: { browserId, targetUrl, taskName: 'slack-read' },
    sourceFingerprint,
    timeoutMs: SLACK_BRIDGE_READ_WAIT_MS,
  })
  if (!started.ok || typeof started.result?.['sessionId'] !== 'string') {
    throw bridgeError(started)
  }
  return {
    browserId,
    sessionId: started.result['sessionId'],
    sessionRevision: started.sessionRevision ?? 0,
    sourceFingerprint,
  }
}

async function observeSlackBridgeRead(
  request: SlackBrowserReadRequest,
  session: SlackBridgeReadSession,
): Promise<string> {
  const deadline = Date.now() + SLACK_BRIDGE_READ_WAIT_MS
  while (Date.now() < deadline) {
    request.signal?.throwIfAborted()
    const observed = await sendBrowserBridgeRequest({
      operation: 'session.observe',
      payload: { browserId: session.browserId, structured: true },
      sessionId: session.sessionId,
      sessionRevision: session.sessionRevision,
      sourceFingerprint: session.sourceFingerprint,
      timeoutMs: SLACK_BRIDGE_READ_WAIT_MS,
    })
    if (!observed.ok) {
      throw bridgeError(observed)
    }
    session.sessionRevision =
      observed.sessionRevision ?? session.sessionRevision
    const messages = slackMessages(observed.result)
    if (messages.length > 0) {
      return messages.join('\n')
    }
    if (!slackAuthenticated(observed.result)) {
      throw new SlackSignInRequiredError()
    }
    await waitForBridgePoll(request.signal)
  }
  throw new Error('Slack did not expose messages in the active browser view')
}

function slackBridgeTargetUrl(
  request: SlackBrowserReadRequest,
  reference: ReturnType<typeof parseSlackArgumentsRef>,
): string {
  if (request.name === 'read_thread') {
    if (!reference) {
      throw new Error('A Slack thread permalink or timestamp is required')
    }
    const url = new URL(
      `https://app.slack.com/client/T018LBF5H0S/${reference.channel}`,
    )
    url.searchParams.set('thread_ts', reference.ts)
    return url.href
  }
  const channel = request.args['channel']
  if (typeof channel !== 'string') {
    throw new Error('A Slack channel ID is required')
  }
  return `https://app.slack.com/client/T018LBF5H0S/${channel}`
}
