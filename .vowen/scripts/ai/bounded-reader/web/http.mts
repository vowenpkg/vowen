import { Buffer } from 'node:buffer'
import dns from 'node:dns'
import https from 'node:https'
import net from 'node:net'
import type { IncomingMessage } from 'node:http'

export interface WebResponse {
  url: string
  status: number
  headers: Record<string, string>
  body: string
  retrievedAt: string
}

export interface ReaderPageOptions {
  maxBytes?: number | undefined
  timeoutMs?: number | undefined
  signal?: AbortSignal | undefined
}

export class ReaderHttpError extends Error {
  readonly code: string

  constructor(code: string) {
    super(
      `Web reader failed (${code}). Check the requested public HTTPS page and retry.`,
    )
    this.name = 'ReaderHttpError'
    this.code = code
  }
}

const ipv4Denied = new net.BlockList()
const ipv6Allowed = new net.BlockList()
const ipv6Denied = new net.BlockList()
ipv4Denied.addSubnet('0.0.0.0', 8)
ipv4Denied.addSubnet('10.0.0.0', 8)
ipv4Denied.addSubnet('100.64.0.0', 10)
ipv4Denied.addSubnet('127.0.0.0', 8)
ipv4Denied.addSubnet('169.254.0.0', 16)
ipv4Denied.addSubnet('172.16.0.0', 12)
ipv4Denied.addSubnet('192.0.0.0', 24)
ipv4Denied.addSubnet('192.0.2.0', 24)
ipv4Denied.addSubnet('192.88.99.0', 24)
ipv4Denied.addSubnet('192.168.0.0', 16)
ipv4Denied.addSubnet('198.18.0.0', 15)
ipv4Denied.addSubnet('198.51.100.0', 24)
ipv4Denied.addSubnet('203.0.113.0', 24)
ipv4Denied.addSubnet('224.0.0.0', 4)
ipv4Denied.addSubnet('240.0.0.0', 4)
ipv6Allowed.addSubnet('2000::', 3, 'ipv6')
ipv6Denied.addSubnet('2001::', 23, 'ipv6')
ipv6Denied.addSubnet('2002::', 16, 'ipv6')
ipv6Denied.addSubnet('2001:db8::', 32, 'ipv6')
ipv6Denied.addSubnet('3fff::', 20, 'ipv6')

export function readerAddressIsPublic(address: string): boolean {
  const family = net.isIP(address)
  return family === 4
    ? !ipv4Denied.check(address, 'ipv4')
    : family === 6 &&
        ipv6Allowed.check(address, 'ipv6') &&
        !ipv6Denied.check(address, 'ipv6')
}

export function readerPageUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('Unsupported URL scheme')
    }
  } catch {
    throw new ReaderHttpError('READER_URL_REJECTED')
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    (url.port && url.port !== '443')
  ) {
    throw new ReaderHttpError('READER_URL_REJECTED')
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(hostname) && !readerAddressIsPublic(hostname)) {
    throw new ReaderHttpError('READER_ADDRESS_REJECTED')
  }
  url.hash = ''
  return url
}

export function readerSafeLookup(
  hostname: string,
  config: dns.LookupOptions,
  callback: (
    error: NodeJS.ErrnoException | null,
    address: string,
    family: number,
  ) => void,
): void {
  const opts = { __proto__: null, ...config } as typeof config
  dns.lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
    if (error) {
      callback(new ReaderHttpError('READER_DNS_FAILED'), '', 0)
      return
    }
    if (
      !addresses.length ||
      addresses.some(entry => !readerAddressIsPublic(entry.address))
    ) {
      callback(new ReaderHttpError('READER_ADDRESS_REJECTED'), '', 0)
      return
    }
    const address = addresses.find(
      entry =>
        !opts.family ||
        opts.family === entry.family ||
        opts.family === (entry.family === 4 ? 'IPv4' : 'IPv6'),
    )
    if (!address) {
      callback(new ReaderHttpError('READER_DNS_FAILED'), '', 0)
      return
    }
    // Node lookup callbacks require null on success.
    // oxlint-disable-next-line vowen/prefer-undefined-over-null -- Node API
    callback(null, address.address, address.family)
  })
}

export async function fetchReaderPage(
  raw: string,
  options?: ReaderPageOptions | undefined,
): Promise<WebResponse> {
  const {
    maxBytes = 524_288,
    timeoutMs = 10_000,
    signal,
  } = { __proto__: null, ...options } as ReaderPageOptions
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0 ||
    maxBytes > 524_288 ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > 60_000
  ) {
    throw new ReaderHttpError('READER_HTTP_LIMITS')
  }
  const url = readerPageUrl(raw)
  if (signal?.aborted) {
    throw new ReaderHttpError('READER_HTTP_ABORTED')
  }
  return await new Promise<WebResponse>((resolve, reject) => {
    let settled = false
    let response: IncomingMessage | undefined
    const requestOptions: https.RequestOptions & { autoSelectFamily: boolean } =
      {
        method: 'GET',
        agent: false,
        autoSelectFamily: false,
        lookup: readerSafeLookup,
        headers: {
          Accept: 'text/markdown,text/plain;q=0.9,text/html;q=0.8',
          'Accept-Encoding': 'identity',
          'User-Agent': 'VowenReader',
        },
      }
    const request = https.request(url, requestOptions)
    const timer = setTimeout(() => fail('READER_HTTP_TIMEOUT'), timeoutMs)

    function cleanup(): void {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }

    function fail(code: string): void {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      response?.destroy()
      request.destroy()
      reject(new ReaderHttpError(code))
    }

    function abort(): void {
      fail('READER_HTTP_ABORTED')
    }

    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) {
      abort()
    }
    request.on('error', error =>
      fail(
        error instanceof ReaderHttpError ? error.code : 'READER_HTTP_FAILED',
      ),
    )
    request.on('response', incoming => {
      response = incoming
      if (settled) {
        incoming.destroy()
        return
      }
      const encoding = incoming.headers['content-encoding']
      if (encoding && encoding.trim().toLowerCase() !== 'identity') {
        fail('READER_HTTP_ENCODING')
        return
      }
      const declared = incoming.headers['content-length']
      if (
        declared &&
        (!/^\d+$/.test(declared) || Number(declared) > maxBytes)
      ) {
        fail('READER_HTTP_TOO_LARGE')
        return
      }
      const chunks: Buffer[] = []
      let bytes = 0
      incoming.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > maxBytes) {
          fail('READER_HTTP_TOO_LARGE')
          return
        }
        chunks.push(chunk)
      })
      incoming.on('error', () => fail('READER_HTTP_FAILED'))
      incoming.on('aborted', () => fail('READER_HTTP_FAILED'))
      incoming.on('end', () => {
        if (settled) {
          return
        }
        let body: string
        try {
          const buffer = Buffer.concat(chunks, bytes)
          if (buffer.includes(0)) {
            throw new ReaderHttpError('READER_HTTP_BINARY')
          }
          body = new TextDecoder('utf-8', {
            fatal: true,
            ignoreBOM: true,
          }).decode(buffer)
        } catch {
          fail('READER_HTTP_BINARY')
          return
        }
        const headers: Record<string, string> = Object.create(null)
        const names = Object.keys(incoming.headers)
        for (let index = 0, { length } = names; index < length; index += 1) {
          const name = names[index]!
          const value = incoming.headers[name]
          if (value !== undefined) {
            headers[name] = Array.isArray(value) ? value.join(', ') : value
          }
        }
        settled = true
        cleanup()
        resolve({
          url: url.href,
          status: incoming.statusCode ?? 0,
          headers,
          body,
          retrievedAt: new Date().toISOString(),
        })
      })
    })
    request.end()
  })
}
