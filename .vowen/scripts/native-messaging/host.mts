import process from 'node:process'

import { readSecret } from '../auth/keychain/store.mts'

const TOKEN_ACCOUNTS = ['SOCKET_API_TOKEN', 'SOCKET_API_KEY'] as const

async function readSocketApiToken(): Promise<string | undefined> {
  for (const name of TOKEN_ACCOUNTS) {
    const value = process.env[name]
    if (value) {
      return value
    }
  }
  for (const service of ['socketsecurity', 'socket-cli']) {
    for (const account of TOKEN_ACCOUNTS) {
      const value = await readSecret({ service, account }).catch(
        () => undefined,
      )
      if (value) {
        return value
      }
    }
  }
  return undefined
}

export async function handleOne(): Promise<void> {
  const header = await readExact(4)
  const length = header.readUInt32LE(0)
  if (length === 0 || length > 1_048_576) {
    writeMessage({ error: `invalid message length: ${length}` })
    return
  }
  const body = await readExact(length)
  let message: unknown
  try {
    message = JSON.parse(body.toString('utf8'))
  } catch {
    writeMessage({ error: 'message is not valid JSON' })
    return
  }
  const type = (message as Record<string, unknown>)['type']
  if (type !== 'get-api-token') {
    writeMessage({ error: `unknown message type: ${String(type)}` })
    return
  }
  const token = await readSocketApiToken()
  writeMessage(
    token
      ? { token }
      : {
          error:
            'Socket API token not found. Set SOCKET_API_TOKEN in your environment.',
        },
  )
}

function readExact(length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let received = 0
    const onData = (chunk: Buffer) => {
      chunks.push(chunk)
      received += chunk.length
      if (received >= length) {
        process.stdin.off('data', onData)
        process.stdin.off('error', onError)
        process.stdin.off('end', onEnd)
        const all = Buffer.concat(chunks)
        if (received > length) {
          process.stdin.unshift(all.subarray(length))
        }
        resolve(all.subarray(0, length))
      }
    }
    const onError = (error: Error) => {
      process.stdin.off('data', onData)
      process.stdin.off('end', onEnd)
      reject(error)
    }
    const onEnd = () => {
      process.stdin.off('data', onData)
      process.stdin.off('error', onError)
      reject(new Error('stdin closed before message was complete'))
    }
    process.stdin.on('data', onData)
    process.stdin.once('error', onError)
    process.stdin.once('end', onEnd)
  })
}

function writeMessage(value: unknown): void {
  const payload = Buffer.from(JSON.stringify(value), 'utf8')
  const header = Buffer.allocUnsafe(4)
  header.writeUInt32LE(payload.length, 0)
  process.stdout.write(Buffer.concat([header, payload]))
}

export async function runHost(): Promise<void> {
  while (!process.stdin.destroyed) {
    try {
      await handleOne()
    } catch {
      process.exit(0)
    }
  }
}
