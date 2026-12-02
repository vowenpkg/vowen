/**
 * Bounded Fireworks control-plane transport, independently implemented from its
 * wire contract.
 */
import { Buffer } from 'node:buffer'

const MAX_BODY = 1024 * 1024
const METHODS = [
  'ListAccounts',
  'ListUsers',
  'CreateApiKey',
  'DeleteApiKey',
] as const
export interface FireworksTransport {
  readonly fetchImpl?: typeof fetch | undefined
  readonly signal?: AbortSignal | undefined
}
export type ProtoFields = Map<number, Array<Buffer | number>>

export function fireworksSignal(
  options?: { signal?: AbortSignal | undefined } | undefined,
): AbortSignal {
  const { signal } = { __proto__: null, ...options } as NonNullable<
    typeof options
  >
  return AbortSignal.any([
    ...(signal ? [signal] : []),
    AbortSignal.timeout(15_000),
  ])
}

export async function readFireworksResponse(
  response: Response,
): Promise<Buffer> {
  const declared = response.headers.get('content-length')
  if (
    declared !== null &&
    (!/^\d+$/u.test(declared) || Number(declared) > MAX_BODY)
  ) {
    await response.body?.cancel()
    throw new Error('Fireworks returned an oversized response.')
  }
  if (!response.body) {
    return Buffer.alloc(0)
  }
  const chunks: Buffer[] = []
  let size = 0
  try {
    // A throw or break inside `for await` returns the iterator, which
    // cancels the stream — the reader.cancel() call it replaces.
    for await (const chunk of response.body) {
      size += chunk.byteLength
      if (size > MAX_BODY) {
        throw new Error('Fireworks returned an oversized response.')
      }
      chunks.push(Buffer.from(chunk))
    }
  } catch {
    throw new Error('Could not read the Fireworks response.')
  }
  return Buffer.concat(chunks, size)
}

function encodeVarint(value: number): Buffer {
  const bytes: number[] = []
  let remaining = value
  do {
    const byte = remaining % 128
    remaining = Math.floor(remaining / 128)
    bytes.push(byte + (remaining ? 128 : 0))
  } while (remaining)
  return Buffer.from(bytes)
}

export function fireworksField(field: number, value: string | Buffer): Buffer {
  if (!Number.isInteger(field) || field < 1 || field > 536_870_911) {
    throw new Error('Invalid Fireworks protobuf field.')
  }
  const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : value
  if (bytes.length > MAX_BODY) {
    throw new Error('Fireworks request is too large.')
  }
  return Buffer.concat([
    encodeVarint(field * 8 + 2),
    encodeVarint(bytes.length),
    bytes,
  ])
}

function readVarint(
  bytes: Buffer,
  offset: number,
): { value: number; offset: number } {
  let value = 0
  for (let count = 0; count < 8 && offset < bytes.length; count += 1) {
    const byte = bytes[offset++]!
    value += (byte & 127) * 2 ** (count * 7)
    if (!Number.isSafeInteger(value)) {
      break
    }
    if (byte < 128) {
      return { value, offset }
    }
  }
  throw new Error('Invalid Fireworks protobuf integer.')
}

export function decodeFireworksFields(bytes: Buffer): ProtoFields {
  if (bytes.length > MAX_BODY) {
    throw new Error('Fireworks message is too large.')
  }
  const fields: ProtoFields = new Map()
  let offset = 0
  let count = 0
  while (offset < bytes.length) {
    if (++count > 4096) {
      throw new Error('Too many Fireworks protobuf fields.')
    }
    const tag = readVarint(bytes, offset)
    offset = tag.offset
    const field = Math.floor(tag.value / 8)
    const wire = tag.value % 8
    if (field < 1 || field > 536_870_911) {
      throw new Error('Invalid Fireworks protobuf tag.')
    }
    let value: Buffer | number
    if (wire === 0) {
      const scalar = readVarint(bytes, offset)
      offset = scalar.offset
      value = scalar.value
    } else {
      let length: number
      if (wire === 2) {
        const size = readVarint(bytes, offset)
        offset = size.offset
        length = size.value
      } else if (wire === 1 || wire === 5) {
        length = wire === 1 ? 8 : 4
      } else {
        throw new Error('Unsupported Fireworks protobuf wire type.')
      }
      if (length > bytes.length - offset) {
        throw new Error('Truncated Fireworks protobuf field.')
      }
      value = bytes.subarray(offset, offset + length)
      offset += length
    }
    const values = fields.get(field) ?? []
    values.push(value)
    fields.set(field, values)
  }
  return fields
}

export function fireworksString(fields: ProtoFields, field: number): string {
  const values = fields.get(field)
  if (!values) {
    return ''
  }
  if (values.length !== 1 || !Buffer.isBuffer(values[0])) {
    throw new Error('Invalid Fireworks string field.')
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(values[0])
}

function decodeRpcResponse(body: Buffer, headerStatus: string | null): Buffer {
  let offset = 0
  let message: Buffer | undefined
  let trailers: string | undefined
  while (offset < body.length) {
    if (offset + 5 > body.length) {
      throw new Error('Truncated Fireworks frame.')
    }
    const flag = body[offset]
    const size = body.readUInt32BE(offset + 1)
    offset += 5
    if (size > body.length - offset || trailers !== undefined) {
      throw new Error('Invalid Fireworks frame size or order.')
    }
    const payload = body.subarray(offset, offset + size)
    offset += size
    if (flag === 128) {
      trailers = new TextDecoder('utf-8', { fatal: true }).decode(payload)
    } else if (flag === 0 && message === undefined) {
      message = payload
    } else {
      throw new Error('Unexpected Fireworks frame.')
    }
  }
  requireSuccessStatus(trailers, headerStatus)
  return message ?? Buffer.alloc(0)
}

function requireSuccessStatus(
  trailers: string | undefined,
  headerStatus: string | null,
): void {
  const statuses = [
    ...(trailers ?? '').matchAll(/^grpc-status:\s*(\d+)\s*$/gimu),
  ].map(match => match[1]!)
  if (
    statuses.length > 1 ||
    (headerStatus !== null && statuses.length && headerStatus !== statuses[0])
  ) {
    throw new Error('Conflicting Fireworks RPC status.')
  }
  const status = headerStatus ?? statuses[0]
  if (status !== '0') {
    throw new Error('Fireworks control-plane request was not accepted.')
  }
}

export async function fireworksRpc(
  config: FireworksTransport & {
    readonly method: (typeof METHODS)[number]
    readonly request: Buffer
    readonly idToken?: string | undefined
    readonly apiKey?: string | undefined
  },
): Promise<Buffer> {
  try {
    if (!METHODS.includes(config.method) || config.request.length > MAX_BODY) {
      throw new Error('Invalid request.')
    }
    const signal = fireworksSignal({ signal: config.signal })
    signal.throwIfAborted()
    const frame = Buffer.alloc(5)
    frame.writeUInt32BE(config.request.length, 1)
    const response = await (config.fetchImpl ?? fetch)(
      `https://gateway.fireworks.ai/web/gateway.Gateway/${config.method}`,
      {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          'Content-Type': 'application/grpc-web+proto',
          'X-Grpc-Web': '1',
          ...(config.apiKey
            ? { 'x-api-key': config.apiKey }
            : { authorization: `Bearer ${config.idToken ?? ''}` }),
        },
        body: Buffer.concat([frame, config.request]),
      },
    )
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('HTTP failure.')
    }
    return decodeRpcResponse(
      await readFireworksResponse(response),
      response.headers.get('grpc-status'),
    )
  } catch {
    throw new Error(
      config.signal?.aborted
        ? 'Fireworks login cancelled.'
        : 'Fireworks control-plane request failed. Retry login or use an API key.',
    )
  }
}
