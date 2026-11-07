import { closeBrowserBridgeEndpoint } from './endpoint/close.mts'
import { recoverBrowserBridgeEndpoint } from './endpoint/recovery.mts'
import { listenBrowserBridgeEndpoint } from './endpoint.mts'
import { BROWSER_BRIDGE_COMPATIBILITY } from '../compatibility.mts'
import { lineReader } from './line-reader.mts'
export { parseBrowserBridgeLineChunk } from './line-reader.mts'
import { browserBridgeSmokeLauncher } from './smoke-launcher.mts'
export { browserBridgeSmokeLauncher } from './smoke-launcher.mts'
import {
  createBrowserRuntimeClose,
  finishBrowserRuntimeFailure,
  installBrowserRuntimeCloseListeners,
  recordBrowserRuntimeFailure,
} from './runtime-diagnostics.mts'
import type { BrowserRuntimeFailure } from './runtime-diagnostics.mts'
import {
  browserBridgeReadyMatches,
  browserResponseHasValidRevision,
  encodeBrowserKeepaliveAck,
  encodeBrowserNativeMessage,
  invalidBrowserBridgeRequestId,
  isBrowserBridgeKeepalive,
  parseBrowserReady,
  parseBrowserResponse,
  reportBrowserWorkerMismatch,
} from './protocol.mts'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { createCratesTokenTransport } from '../crates-token.mts'
import {
  assertBrowserBridgeLauncherParent,
  BrowserBridgeStartupError,
  browserBridgeStartupFailureDetails,
  writeBrowserBridgeLastFailure,
} from '../diagnostics.mts'
import type {
  BrowserBridgeNativeHost,
  PendingBrowserBridgeRequest,
} from './types.mts'
export type { BrowserBridgeNativeHost } from './types.mts'
import {
  BROWSER_BRIDGE_MAX_FRAME_BYTES,
  BROWSER_BRIDGE_PROTOCOL_VERSION,
  browserBridgeError,
  encodeBrowserBridgeFrame,
  parseBrowserBridgeRequest,
} from '../protocol.mts'
import type { BrowserBridgeRequest } from '../protocol.mts'
import {
  browserBridgeRuntimePaths,
  ensureBrowserBridgeRuntime,
} from '../runtime.mts'
import { BROWSER_BRIDGE_EXTENSION_ID } from '../policy.mts'
import {
  browserBridgeInstallation,
  verifyBrowserBridgeInstallation,
} from '../installation.mts'
import {
  authorizeBrowserCredentialGrant,
  browserCredentialGrant,
} from '../authorization.mts'
import type { BrowserCredentialGrant } from '../authorization.mts'
async function startBrowserBridgeNativeHostCore(config: {
  fatalShutdown?: (() => void) | undefined
  authorizeGrant?:
    | ((grant: BrowserCredentialGrant) => Promise<void>)
    | undefined
  expectedFingerprint?: string | undefined
  expectedWorkerSourceFingerprint?: string | undefined
  onWorkerMismatch?: (() => Promise<void>) | undefined
  onRuntimeFailure?:
    | ((failure: BrowserRuntimeFailure) => Promise<void>)
    | undefined
  extensionId?: string | undefined
  input: NodeJS.ReadableStream
  origin: string | undefined
  output: NodeJS.WritableStream
  socketPath: string
}): Promise<BrowserBridgeNativeHost> {
  const options = { __proto__: null, ...config }
  const {
    input,
    origin,
    output,
    socketPath,
    expectedFingerprint,
    expectedWorkerSourceFingerprint,
    onWorkerMismatch,
    onRuntimeFailure,
    fatalShutdown,
    authorizeGrant = authorizeBrowserCredentialGrant,
    extensionId = BROWSER_BRIDGE_EXTENSION_ID,
  } = options
  const expectedOrigin = `chrome-extension://${extensionId}/`
  if (origin !== expectedOrigin) {
    throw new BrowserBridgeStartupError(
      new Error(
        `Browser bridge native host refused its caller. Where: native messaging origin. Saw: ${origin ?? 'missing'}; wanted ${expectedOrigin}. Fix: invoke the host only through the installed Keel extension.`,
      ),
      'KEEL_BROWSER_NATIVE_HOST_ENDPOINT_FAILED',
      'native messaging endpoint startup failed',
      { causeCode: 'ORIGIN_MISMATCH', stage: 'native-origin' },
    )
  }
  const cratesTokens = createCratesTokenTransport()

  const pending = new Map<string, PendingBrowserBridgeRequest>()
  const authorizing = new Set<string>()
  const clients = new Set<net.Keel>()
  let browserId: string | undefined
  let browserFingerprint: string | undefined
  let nativeBuffer = Buffer.alloc(0)
  let closePromise: Promise<void> | undefined
  let listenerClosed = false
  const closure = Promise.withResolvers<void>()

  const runtimeClose = createBrowserRuntimeClose(close, { fatalShutdown })
  const server = net.createServer(socket => {
    if (runtimeClose.closing) {
      socket.destroy()
      return
    }
    clients.add(socket)
    socket.on('error', () => socket.destroy())
    lineReader(socket, async line => {
      if (runtimeClose.closing) {
        return
      }
      let request: BrowserBridgeRequest
      try {
        request = parseBrowserBridgeRequest(line)
      } catch {
        socket.end(
          encodeBrowserBridgeFrame(
            browserBridgeError(
              invalidBrowserBridgeRequestId(line),
              'INVALID_REQUEST',
              'browser bridge request is invalid or unsupported',
            ),
          ),
        )
        return
      }
      if (request.operation === 'browser.status') {
        socket.end(
          encodeBrowserBridgeFrame({
            effect: 'none',
            ok: true,
            requestId: request.requestId,
            result: {
              browserIds: browserId ? [browserId] : [],
              compatibility: BROWSER_BRIDGE_COMPATIBILITY,
              fingerprint: browserFingerprint,
              sourceFingerprint: expectedWorkerSourceFingerprint,
              protocolVersion: BROWSER_BRIDGE_PROTOCOL_VERSION,
            },
          }),
        )
        return
      }
      if (!browserId || request.payload['browserId'] !== browserId) {
        socket.end(
          encodeBrowserBridgeFrame(
            browserBridgeError(
              request.requestId,
              'BROWSER_NOT_CONNECTED',
              'selected browser is not connected',
            ),
          ),
        )
        return
      }
      if (
        pending.has(request.requestId) ||
        authorizing.has(request.requestId)
      ) {
        socket.end(
          encodeBrowserBridgeFrame(
            browserBridgeError(
              request.requestId,
              'REQUEST_IN_FLIGHT',
              'request identity is already in flight',
            ),
          ),
        )
        return
      }
      const grant = browserCredentialGrant(request, { extensionId })
      if (grant) {
        authorizing.add(request.requestId)
        try {
          await authorizeGrant(grant)
        } catch {
          socket.end(
            encodeBrowserBridgeFrame(
              browserBridgeError(
                request.requestId,
                'AUTHORIZATION_DENIED',
                'Fresh Touch ID authorization was not granted. Keep Chrome and the terminal in the foreground, then retry the package script. No browser mutation was sent.',
              ),
            ),
          )
          return
        } finally {
          authorizing.delete(request.requestId)
        }
      }
      if (socket.destroyed) {
        return
      }
      let prepared: BrowserBridgeRequest
      try {
        prepared = cratesTokens.prepare(request)
      } catch {
        socket.end(
          encodeBrowserBridgeFrame(
            browserBridgeError(
              request.requestId,
              'AUTHORIZATION_DENIED',
              'Crates token request was rejected. Check the active authentication session and retry.',
            ),
          ),
        )
        return
      }
      pending.set(request.requestId, {
        client: socket,
        operation: request.operation,
        sessionRevision: request.sessionRevision,
      })
      socket.once('close', () => {
        pending.delete(request.requestId)
        cratesTokens.discard(request.requestId)
      })
      output.write(encodeBrowserNativeMessage(prepared))
    })
    socket.once('close', () => clients.delete(socket))
  })
  const endpointIdentity = await listenBrowserBridgeEndpoint(server, socketPath)

  function close(failure?: BrowserRuntimeFailure | undefined): Promise<void> {
    if (closePromise) {
      return closePromise
    }
    const attempt = (async () => {
      if (failure) {
        await finishBrowserRuntimeFailure(failure, { record: onRuntimeFailure })
      }
      for (const [requestId, entry] of pending) {
        entry.client.end(
          encodeBrowserBridgeFrame(
            browserBridgeError(
              requestId,
              'BROWSER_DISCONNECTED',
              'selected browser disconnected',
              { effect: 'unknown' },
            ),
          ),
        )
      }
      pending.clear()
      let tokenCloseError: unknown
      try {
        await cratesTokens.close()
      } catch (error) {
        tokenCloseError = error
      }
      for (const client of clients) {
        client.destroy()
      }
      if (listenerClosed) {
        if (!(await recoverBrowserBridgeEndpoint(socketPath))) {
          throw new Error(
            'Browser endpoint recovery is pending. Where: native host shutdown. Saw an unresolved recovery record; wanted recovery before returning. Fix: run ai:drive:doctor --fix.',
          )
        }
      } else {
        await closeBrowserBridgeEndpoint(
          socketPath,
          endpointIdentity,
          async () => {
            await new Promise<void>((resolve, reject) =>
              server.close(error => (error ? reject(error) : resolve())),
            )
            listenerClosed = true
          },
        )
      }
      if (tokenCloseError !== undefined) {
        throw tokenCloseError
      }
    })()
    closePromise = attempt
    void attempt.catch(() => {
      closePromise = undefined
    })
    void attempt.then(closure.resolve, closure.resolve)
    return attempt
  }

  const closeUnexpectedly = runtimeClose.failed

  function closeInterruptedStream(stage: string): void {
    runtimeClose.interrupted(pending.size + nativeBuffer.length, stage)
  }

  input.on('data', (chunk: Buffer) => {
    if (runtimeClose.closing) {
      return
    }
    nativeBuffer = Buffer.concat([nativeBuffer, chunk])
    while (nativeBuffer.length >= 4) {
      const size = nativeBuffer.readUInt32LE(0)
      if (size > BROWSER_BRIDGE_MAX_FRAME_BYTES) {
        closeUnexpectedly('NATIVE_FRAME_TOO_LARGE', 'native-frame')
        return
      }
      if (nativeBuffer.length < size + 4) {
        return
      }
      const body = nativeBuffer.subarray(4, size + 4).toString('utf8')
      nativeBuffer = nativeBuffer.subarray(size + 4)
      let value: unknown
      try {
        value = JSON.parse(body)
      } catch {
        closeUnexpectedly('NATIVE_FRAME_INVALID_JSON', 'native-frame')
        return
      }
      if (!browserId) {
        const ready = parseBrowserReady(value)
        if (
          !ready ||
          !browserBridgeReadyMatches(value, {
            expectedFingerprint,
            expectedWorkerSourceFingerprint,
          })
        ) {
          reportBrowserWorkerMismatch(
            ready,
            expectedWorkerSourceFingerprint,
            onWorkerMismatch,
          )
          closeUnexpectedly('NATIVE_READY_INVALID', 'native-ready')
          return
        } else {
          browserId = ready.browserId
          browserFingerprint = ready.fingerprint
        }
        continue
      }
      if (isBrowserBridgeKeepalive(value)) {
        output.write(encodeBrowserKeepaliveAck(value.nonce))
        continue
      }
      const response = parseBrowserResponse(value)
      const entry = response ? pending.get(response.requestId) : undefined
      if (!response) {
        closeUnexpectedly('NATIVE_RESPONSE_INVALID', 'native-response')
        return
      }
      if (!entry) {
        void cratesTokens.consume(response).catch(() => {})
        continue
      }
      if (!browserResponseHasValidRevision(response, entry)) {
        closeUnexpectedly(
          'NATIVE_REVISION_INVALID',
          'native-revision',
          entry.operation,
        )
        return
      }
      pending.delete(response.requestId)
      void cratesTokens.consume(response).then(
        sanitized => entry.client.end(encodeBrowserBridgeFrame(sanitized)),
        () =>
          entry.client.end(
            encodeBrowserBridgeFrame(
              browserBridgeError(
                response.requestId,
                'CRATES_TOKEN_FAILED',
                'Crates token storage failed.',
              ),
            ),
          ),
      )
    }
  })
  installBrowserRuntimeCloseListeners(
    input,
    output,
    closeInterruptedStream,
    closeUnexpectedly,
  )
  return { close: runtimeClose.close, closed: closure.promise, socketPath }
}

export async function startDisposableBrowserBridgeNativeHost(config: {
  fatalShutdown?: (() => void) | undefined
  authorizeGrant?:
    | ((grant: BrowserCredentialGrant) => Promise<void>)
    | undefined
  expectedFingerprint?: string | undefined
  expectedWorkerSourceFingerprint?: string | undefined
  onWorkerMismatch?: (() => Promise<void>) | undefined
  onRuntimeFailure?:
    | ((failure: BrowserRuntimeFailure) => Promise<void>)
    | undefined
  input: NodeJS.ReadableStream
  origin: string
  output: NodeJS.WritableStream
  socketPath: string
}): Promise<BrowserBridgeNativeHost> {
  const options = { __proto__: null, ...config }
  const temporaryRoot = `${path.resolve(os.tmpdir())}${path.sep}`
  if (!path.resolve(options.vowenPath).startsWith(temporaryRoot)) {
    throw new Error(
      'disposable browser bridge socket must be under os.tmpdir()',
    )
  }
  return await startBrowserBridgeNativeHostCore(options)
}

export async function startBrowserBridgeNativeHost(): Promise<BrowserBridgeNativeHost> {
  const selected = browserBridgeInstallation()
  const launcher = browserBridgeSmokeLauncher() ?? selected.launcher
  await assertBrowserBridgeLauncherParent(launcher).catch(error => {
    throw new BrowserBridgeStartupError(
      error,
      'KEEL_BROWSER_NATIVE_HOST_LAUNCHER_ATTESTATION_FAILED',
      'launcher ancestry attestation failed',
    )
  })
  const installation = await verifyBrowserBridgeInstallation().catch(error => {
    throw new BrowserBridgeStartupError(
      error,
      'KEEL_BROWSER_NATIVE_HOST_INSTALLATION_INVALID',
      'installed bridge verification failed',
    )
  })
  if (
    !installation.valid ||
    !installation.fingerprint ||
    !installation.sourceFingerprint
  ) {
    throw new BrowserBridgeStartupError(
      new Error(
        `Browser bridge local installation is invalid. Where: ${selected.app}. Saw: ${installation.errors.join('; ')}. Fix: rerun ai:drive:setup from a trusted Keel checkout.`,
      ),
      'KEEL_BROWSER_NATIVE_HOST_INSTALLATION_INVALID',
      'installed bridge verification failed',
    )
  }
  const paths = browserBridgeRuntimePaths(installation.sourceFingerprint)
  await ensureBrowserBridgeRuntime(paths).catch(error => {
    throw new BrowserBridgeStartupError(
      error,
      'KEEL_BROWSER_NATIVE_HOST_RUNTIME_INVALID',
      'runtime directory preparation failed',
    )
  })
  try {
    return await startBrowserBridgeNativeHostCore({
      authorizeGrant: grant =>
        authorizeBrowserCredentialGrant(grant, {
          executable: selected.authorizer,
        }),
      expectedFingerprint: installation.fingerprint,
      expectedWorkerSourceFingerprint: installation.sourceFingerprint,
      onRuntimeFailure: recordBrowserRuntimeFailure,
      fatalShutdown: () => process.exit(70),
      onWorkerMismatch: () =>
        writeBrowserBridgeLastFailure({
          code: 'KEEL_BROWSER_NATIVE_HOST_WORKER_MISMATCH',
          message:
            'The executing browser worker does not match the installed generation.',
          source: 'native-host',
          stage: 'worker-admission',
        }),
      extensionId: selected.extensionId,
      input: process.stdin,
      origin: process.argv[2],
      output: process.stdout,
      socketPath: paths.vowen,
    })
  } catch (error) {
    throw new BrowserBridgeStartupError(
      error,
      'KEEL_BROWSER_NATIVE_HOST_ENDPOINT_FAILED',
      'native messaging endpoint startup failed',
      browserBridgeStartupFailureDetails(error, 'endpoint-startup'),
    )
  }
}
