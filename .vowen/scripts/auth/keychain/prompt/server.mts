import { Buffer } from 'node:buffer'
import net from 'node:net'

import {
  CREDENTIAL_PROMPT_FAILURE,
  CREDENTIAL_PROMPT_MAX_CLIENTS,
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
import { prepareCredentialPromptCoordinator } from './state.mts'
import type { CredentialPromptCoordinatorLease } from './state.mts'

interface Peer {
  readonly socket: net.Socket
  buffer: string
  request?: CredentialPromptRequest | undefined
  role: 'unbound' | 'leader' | 'follower'
  closed: boolean
}

interface Job {
  readonly id: string
  readonly key: string | null
  readonly leader: Peer
  readonly peers: Set<Peer>
}

interface CredentialPromptResultConfig {
  readonly ok: boolean
  readonly value?: unknown | undefined
}

const IDENTIFIER = /^[a-f0-9-]{36}$/iu
const promptServer = net.createServer()
const peers = new Set<Peer>()
const readJobs = new Map<string, Job>()
const queuedJobs: Job[] = []
let activeJob: Job | undefined
let fatal = false
let serverReady = false
let readonlyAdmissions: Array<{
  readonly peer: Peer
  readonly request: CredentialPromptRequest
}> = []
let lease: CredentialPromptCoordinatorLease | undefined
let onActivity: (active: boolean) => void = () => undefined

export async function startCredentialPromptCoordinator(
  options: CredentialPromptCoordinatorOptions & {
    onActivity?: ((active: boolean) => void) | undefined
  } = {},
): Promise<boolean> {
  onActivity = options.onActivity ?? (() => undefined)
  promptServer.on('connection', acceptCredentialPromptPeer)
  promptServer.on('error', handleCredentialPromptServerError)
  try {
    lease = await prepareCredentialPromptCoordinator(
      options,
      listenCredentialPromptServer,
    )
    serverReady = true
    const admissions = readonlyAdmissions
    readonlyAdmissions = []
    for (let index = 0, { length } = admissions; index < length; index += 1) {
      admitReadyCredentialPromptRequest(
        admissions[index]!.peer,
        admissions[index]!.request,
      )
    }
    return lease.coordinator
  } catch (error) {
    fatal = true
    for (const peer of peers) {
      peer.socket.destroy()
    }
    promptServer.close()
    throw error
  }
}

function listenCredentialPromptServer(socketPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException): void => {
      promptServer.off('listening', onListening)
      promptServer.off('error', handleCredentialPromptServerError)
      reject(error)
    }
    const onListening = (): void => {
      promptServer.off('error', onError)
      resolve()
    }
    promptServer.once('error', onError)
    promptServer.once('listening', onListening)
    promptServer.listen(socketPath)
  })
}

function acceptCredentialPromptPeer(socket: net.Socket): void {
  if (fatal || peers.size >= CREDENTIAL_PROMPT_MAX_CLIENTS) {
    socket.destroy()
    return
  }
  socket.setEncoding('utf8')
  const peer: Peer = { socket, buffer: '', role: 'unbound', closed: false }
  peers.add(peer)
  socket.on('data', chunk => receiveCredentialPromptData(peer, chunk))
  socket.on('error', () => disconnectCredentialPromptPeer(peer))
  socket.on('close', () => disconnectCredentialPromptPeer(peer))
}

function receiveCredentialPromptData(peer: Peer, chunk: string): void {
  peer.buffer += chunk
  if (
    Buffer.byteLength(peer.buffer, 'utf8') > CREDENTIAL_PROMPT_MAX_FRAME_BYTES
  ) {
    peer.socket.destroy()
    return
  }
  for (;;) {
    const lineEnd = peer.buffer.indexOf('\n')
    if (lineEnd < 0) {
      return
    }
    const frame = peer.buffer.slice(0, lineEnd)
    peer.buffer = peer.buffer.slice(lineEnd + 1)
    if (!frame) {
      peer.socket.destroy()
      return
    }
    try {
      handleCredentialPromptMessage(peer, decodeCredentialPromptFrame(frame))
    } catch {
      peer.socket.destroy()
      return
    }
  }
}

function handleCredentialPromptMessage(
  peer: Peer,
  message: CredentialPromptMessage,
): void {
  if (message.type === 'request' && peer.role === 'unbound') {
    admitCredentialPromptRequest(peer, message)
    return
  }
  if (
    message.type === 'complete' &&
    peer.role === 'leader' &&
    activeJob?.id === message.id &&
    activeJob.leader === peer
  ) {
    void finishCredentialPromptJob(message)
    return
  }
  peer.socket.destroy()
}

function admitCredentialPromptRequest(
  peer: Peer,
  request: CredentialPromptRequest,
): void {
  if (!IDENTIFIER.test(request.id)) {
    peer.socket.destroy()
    return
  }
  if (!serverReady) {
    peer.role = 'follower'
    readonlyAdmissions.push({ peer, request })
    return
  }
  admitReadyCredentialPromptRequest(peer, request)
}

function admitReadyCredentialPromptRequest(
  peer: Peer,
  request: CredentialPromptRequest,
): void {
  if (peer.closed || fatal) {
    return
  }
  peer.request = request
  if (request.key === null) {
    // Reads after a queued mutation must observe that mutation's result.
    readJobs.clear()
  }
  if (request.key !== null) {
    const existing = readJobs.get(request.key)
    if (existing) {
      peer.role = 'follower'
      existing.peers.add(peer)
      peer.socket.write(
        encodeCredentialPromptFrame({ type: 'accepted', id: request.id }),
      )
      return
    }
  }
  const job: Job = {
    id: request.id,
    key: request.key,
    leader: peer,
    peers: new Set([peer]),
  }
  peer.role = 'leader'
  if (request.key !== null) {
    readJobs.set(request.key, job)
  }
  queuedJobs.push(job)
  peer.socket.write(
    encodeCredentialPromptFrame({ type: 'accepted', id: request.id }),
  )
  void grantNextCredentialPromptJob()
}

async function grantNextCredentialPromptJob(): Promise<void> {
  if (activeJob || fatal || !lease) {
    return
  }
  while (queuedJobs.length > 0) {
    const next = queuedJobs.shift()!
    if (next.leader.closed || next.leader.socket.destroyed) {
      removeCredentialPromptJob(next)
      sendCredentialPromptResult(next, { ok: false })
      continue
    }
    activeJob = next
    onActivity(true)
    try {
      await lease.setActive(next.id)
      if (fatal || activeJob !== next || next.leader.closed) {
        return
      }
      next.leader.socket.write(
        encodeCredentialPromptFrame({ type: 'grant', id: next.id }),
      )
      return
    } catch {
      await quarantineCredentialPromptCoordinator(next)
      return
    }
  }
}

async function finishCredentialPromptJob(
  message: CredentialPromptComplete,
): Promise<void> {
  const current = activeJob
  if (!current || !lease) {
    return
  }
  try {
    await lease.setActive(undefined)
  } catch {
    await quarantineCredentialPromptCoordinator(current)
    return
  }
  activeJob = undefined
  onActivity(false)
  if (!message.ok) {
    failQueuedCredentialPromptJobs(current)
    return
  }
  removeCredentialPromptJob(current)
  sendCredentialPromptResult(current, { ok: true, value: message.value })
  void grantNextCredentialPromptJob()
}

function failQueuedCredentialPromptJobs(current?: Job | undefined): void {
  const failed = [...(current ? [current] : []), ...queuedJobs]
  queuedJobs.length = 0
  for (let index = 0, { length } = failed; index < length; index += 1) {
    const job = failed[index]!
    removeCredentialPromptJob(job)
    sendCredentialPromptResult(job, { ok: false })
  }
}

async function quarantineCredentialPromptCoordinator(
  job?: Job | undefined,
): Promise<void> {
  if (fatal) {
    return
  }
  fatal = true
  const uncertainId = activeJob?.id ?? job?.id
  const failed = [...(activeJob ? [activeJob] : []), ...queuedJobs]
  activeJob = undefined
  queuedJobs.length = 0
  readonlyAdmissions.length = 0
  onActivity(false)
  if (uncertainId) {
    await lease?.markUncertain(uncertainId).catch(() => undefined)
  }
  for (let index = 0, { length } = failed; index < length; index += 1) {
    const current = failed[index]!
    removeCredentialPromptJob(current)
    sendCredentialPromptResult(current, { ok: false })
  }
  promptServer.close()
}

function removeCredentialPromptJob(job: Job): void {
  if (job.key !== null && readJobs.get(job.key) === job) {
    readJobs.delete(job.key)
  }
}

function sendCredentialPromptResult(
  job: Job,
  config: CredentialPromptResultConfig,
): void {
  for (const peer of job.peers) {
    if (peer.closed || peer.socket.destroyed) {
      continue
    }
    try {
      const result = config.ok
        ? {
            type: 'result' as const,
            id: peer.request!.id,
            ok: true,
            value: config.value,
          }
        : { type: 'result' as const, id: peer.request!.id, ok: false }
      peer.socket.end(encodeCredentialPromptFrame(result))
    } catch {
      peer.socket.end(
        encodeCredentialPromptFrame({
          type: 'result',
          id: peer.request!.id,
          ok: false,
        }),
      )
    }
  }
  job.peers.clear()
}

function disconnectCredentialPromptPeer(peer: Peer): void {
  if (peer.closed) {
    return
  }
  peer.closed = true
  peers.delete(peer)
  readonlyAdmissions = readonlyAdmissions.filter(
    admission => admission.peer !== peer,
  )
  if (peer.role === 'follower') {
    for (const job of readJobs.values()) {
      if (job.peers.has(peer)) {
        job.peers.delete(peer)
        return
      }
    }
    return
  }
  if (activeJob?.leader === peer) {
    void quarantineCredentialPromptCoordinator(activeJob)
    return
  }
  for (let index = queuedJobs.length - 1; index >= 0; index -= 1) {
    const job = queuedJobs[index]!
    if (job.leader === peer) {
      queuedJobs.splice(index, 1)
      removeCredentialPromptJob(job)
      return
    }
  }
}

function handleCredentialPromptServerError(error: NodeJS.ErrnoException): void {
  if (error.code === 'EADDRINUSE' || fatal) {
    return
  }
  if (activeJob) {
    void quarantineCredentialPromptCoordinator(activeJob)
    return
  }
  fatal = true
  failQueuedCredentialPromptJobs()
  for (const peer of peers) {
    peer.socket.destroy()
  }
}
