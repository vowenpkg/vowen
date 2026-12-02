import net from 'node:net'
import { parentPort, workerData } from 'node:worker_threads'
import { Buffer } from 'node:buffer'

import { startCredentialPromptCoordinator } from './server.mts'
import { credentialKeychainPromptVowenPath } from '../../../paths/auth.mts'
import {
  CREDENTIAL_PROMPT_FAILURE,
  CREDENTIAL_PROMPT_MAX_FRAME_BYTES,
  decodeCredentialPromptFrame,
  encodeCredentialPromptFrame,
} from './protocol.mts'
import type {
  CredentialPromptComplete,
  CredentialPromptCoordinatorOptions,
  CredentialPromptMessage,
  CredentialPromptRequest,
} from './protocol.mts'

interface HostCommand {
  readonly type: 'submit' | 'complete'
  readonly id: string
  readonly key?: string | null | undefined
  readonly ok?: boolean | undefined
  readonly value?: unknown | undefined
}

interface ClientRequest {
  readonly socket: net.Socket
  buffer: string
  connected: boolean
  requestSent: boolean
  granted: boolean
  receivedResult: boolean
}

const port = parentPort
const hostConfig = workerData as CredentialPromptCoordinatorOptions | undefined
const requests = new Map<string, ClientRequest>()
let stopped = false

if (!port) {
  throw new Error(CREDENTIAL_PROMPT_FAILURE)
}

port.on('message', (command: HostCommand) => {
  if (stopped) {
    return
  }
  if (command.type === 'submit') {
    submitCredentialPrompt(command)
    return
  }
  completeCredentialPrompt(command)
})

void initializeCredentialPromptHost()

async function initializeCredentialPromptHost(): Promise<void> {
  try {
    const owner = await startCredentialPromptCoordinator({
      ...hostConfig,
      onActivity: active => {
        port!.postMessage({ type: 'activity', active }, [])
      },
    })
    port!.postMessage({ type: 'ready', owner }, [])
  } catch {
    stopCredentialPromptHost()
  }
}

function submitCredentialPrompt(command: HostCommand): void {
  const request: CredentialPromptRequest = {
    type: 'request',
    id: command.id,
    // Null is the protocol sentinel for a mutation with no read key.
    // oxlint-disable-next-line vowen/prefer-undefined-over-null -- wire tag.
    key: typeof command.key === 'string' ? command.key : null,
  }
  const socket = net.createConnection(
    hostConfig?.socketPath ?? credentialKeychainPromptVowenPath(),
  )
  const pending: ClientRequest = {
    socket,
    buffer: '',
    connected: false,
    requestSent: false,
    granted: false,
    receivedResult: false,
  }
  requests.set(command.id, pending)
  socket.setEncoding('utf8')
  socket.on('connect', () => {
    pending.connected = true
    if (!sendCredentialPromptFrame(socket, request)) {
      failCredentialPromptRequest(command.id)
      return
    }
    pending.requestSent = true
  })
  socket.on('data', chunk => receiveCredentialPromptData(command.id, chunk))
  socket.on('error', () =>
    failCredentialPromptRequest(command.id, { socketError: true }),
  )
  socket.on('close', () => {
    const current = requests.get(command.id)
    if (!current) {
      return
    }
    requests.delete(command.id)
    if (!current.receivedResult) {
      postCredentialPromptResult(command.id, {
        ok: false,
        retryable: isPreconnectCredentialPromptFailure(current),
      })
      stopCredentialPromptHost()
    }
  })
}

function completeCredentialPrompt(command: HostCommand): void {
  const current = requests.get(command.id)
  if (!current) {
    postCredentialPromptResult(command.id, { ok: false })
    return
  }
  const completion: CredentialPromptComplete =
    command.ok === true
      ? { type: 'complete', id: command.id, ok: true, value: command.value }
      : { type: 'complete', id: command.id, ok: false }
  if (!sendCredentialPromptFrame(current.socket, completion)) {
    failCredentialPromptRequest(command.id)
  }
}

function sendCredentialPromptFrame(
  socket: net.Socket,
  message: CredentialPromptMessage,
): boolean {
  try {
    socket.write(encodeCredentialPromptFrame(message))
    return true
  } catch {
    return false
  }
}

function receiveCredentialPromptData(id: string, chunk: string): void {
  const current = requests.get(id)
  if (!current) {
    return
  }
  current.buffer += chunk
  if (
    Buffer.byteLength(current.buffer, 'utf8') >
    CREDENTIAL_PROMPT_MAX_FRAME_BYTES
  ) {
    failCredentialPromptRequest(id)
    return
  }
  for (;;) {
    const lineEnd = current.buffer.indexOf('\n')
    if (lineEnd < 0) {
      return
    }
    const frame = current.buffer.slice(0, lineEnd)
    current.buffer = current.buffer.slice(lineEnd + 1)
    try {
      handleCredentialPromptMessage(id, decodeCredentialPromptFrame(frame))
    } catch {
      failCredentialPromptRequest(id)
      return
    }
  }
}

function handleCredentialPromptMessage(
  id: string,
  message: CredentialPromptMessage,
): void {
  if (message.type === 'accepted' && message.id === id) {
    return
  }
  if (message.type === 'grant' && message.id === id) {
    const current = requests.get(id)
    if (current) {
      current.granted = true
    }
    port!.postMessage({ type: 'grant', id }, [])
    return
  }
  if (message.type === 'result' && message.id === id) {
    const current = requests.get(id)
    if (!current) {
      return
    }
    current.receivedResult = true
    requests.delete(id)
    port!.postMessage(
      {
        type: 'result',
        id,
        ok: message.ok,
        ...(Object.hasOwn(message, 'value') ? { value: message.value } : {}),
      },
      [],
    )
    current.socket.end()
    return
  }
  failCredentialPromptRequest(id)
}

function failCredentialPromptRequest(
  id: string,
  options: { readonly socketError?: boolean | undefined } = {},
): void {
  const config = { __proto__: null, ...options }
  const current = requests.get(id)
  if (current) {
    requests.delete(id)
    current.socket.destroy()
  }
  postCredentialPromptResult(id, {
    ok: false,
    retryable:
      config.socketError === true &&
      current !== undefined &&
      isPreconnectCredentialPromptFailure(current),
  })
  stopCredentialPromptHost()
}

function isPreconnectCredentialPromptFailure(request: ClientRequest): boolean {
  return !request.connected && !request.requestSent && !request.granted
}

function postCredentialPromptResult(
  id: string,
  config: { readonly ok: boolean; readonly retryable?: boolean | undefined },
): void {
  if (stopped) {
    return
  }
  port!.postMessage(
    {
      type: 'result',
      id,
      ok: config.ok,
      retryable: config.retryable === true,
      error: config.ok ? undefined : CREDENTIAL_PROMPT_FAILURE,
    },
    [],
  )
}

function stopCredentialPromptHost(): void {
  if (stopped) {
    return
  }
  stopped = true
  for (const [id, request] of requests) {
    request.socket.destroy()
    port!.postMessage(
      {
        type: 'result',
        id,
        ok: false,
        error: CREDENTIAL_PROMPT_FAILURE,
      },
      [],
    )
  }
  requests.clear()
  port!.postMessage({ type: 'fatal', error: CREDENTIAL_PROMPT_FAILURE }, [])
}
