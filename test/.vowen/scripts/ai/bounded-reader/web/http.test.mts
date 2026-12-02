import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import dns from 'node:dns'
import { EventEmitter } from 'node:events'
import https from 'node:https'
import test from 'node:test'

import {
  ReaderHttpError,
  fetchReaderPage,
  readerAddressIsPublic,
  readerPageUrl,
  readerSafeLookup,
} from '../../../../../../.vowen/scripts/ai/bounded-reader/web/http.mts'

class FakeRequest extends EventEmitter {
  destroyed = false
  ended = false

  destroy(): this {
    this.destroyed = true
    return this
  }

  end(): this {
    this.ended = true
    return this
  }
}

class FakeIncoming extends EventEmitter {
  statusCode: number | undefined
  headers: Record<string, string | string[] | undefined>
  destroyed = false

  constructor(
    statusCode: number | undefined,
    headers: Record<string, string | string[] | undefined> = {},
  ) {
    super()
    this.statusCode = statusCode
    this.headers = headers
  }

  destroy(): this {
    this.destroyed = true
    return this
  }
}

test('ReaderHttpError preserves error name, code, and guidance message', () => {
  const error = new ReaderHttpError('READER_TEST_CODE')
  assert.equal(error.name, 'ReaderHttpError')
  assert.equal(error.code, 'READER_TEST_CODE')
  assert.match(error.message, /READER_TEST_CODE/)
})

test('readerAddressIsPublic accepts public IPv4/IPv6 and rejects private/reserved/invalid addresses', () => {
  assert.equal(readerAddressIsPublic('93.184.216.34'), true)
  assert.equal(readerAddressIsPublic('8.8.8.8'), true)
  assert.equal(readerAddressIsPublic('2606:4700:4700::1111'), true)

  for (const denied of [
    '0.0.0.1',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '192.0.0.1',
    '192.0.2.1',
    '192.88.99.1',
    '192.168.1.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '240.0.0.1',
    '::1',
    'fe80::1',
    'fc00::1',
    '2001::1',
    '2002::1',
    '2001:db8::1',
    '3fff::1',
    'not-an-ip',
  ]) {
    assert.equal(readerAddressIsPublic(denied), false, denied)
  }
})

test('readerPageUrl validates https, port, credentials, IP literals, and strips hash', () => {
  const clean = readerPageUrl('https://example.com:443/docs?q=1#section')
  assert.equal(clean.href, 'https://example.com/docs?q=1')
  assert.equal(clean.hash, '')

  assert.equal(
    readerPageUrl('https://[2606:4700:4700::1111]/index.html').hostname,
    '[2606:4700:4700::1111]',
  )

  for (const rejected of [
    'not a url',
    'ftp://example.com/file',
    'http://example.com/page',
    'https://user@example.com/page',
    'https://:secret@example.com/page',
    'https://example.com:8443/page',
  ]) {
    assert.throws(
      () => readerPageUrl(rejected),
      (err: unknown) =>
        err instanceof ReaderHttpError && err.code === 'READER_URL_REJECTED',
    )
  }

  for (const privateUrl of [
    'https://127.0.0.1/secret',
    'https://[::1]/secret',
    'https://[2001:db8::1]/secret',
  ]) {
    assert.throws(
      () => readerPageUrl(privateUrl),
      (err: unknown) =>
        err instanceof ReaderHttpError &&
        err.code === 'READER_ADDRESS_REJECTED',
    )
  }
})

test('readerSafeLookup enforces public addresses, family filtering, and DNS error handling', t => {
  type LookupEntry = { address: string; family: number }
  let nextError: NodeJS.ErrnoException | null = null
  let nextAddresses: LookupEntry[] = []

  t.mock.method(
    dns,
    'lookup',
    (
      _hostname: string,
      _options: dns.LookupAllOptions,
      callback: (
        error: NodeJS.ErrnoException | null,
        addresses: LookupEntry[],
      ) => void,
    ) => {
      callback(nextError, nextAddresses)
    },
  )

  const invoke = (family?: number | 'IPv4' | 'IPv6') => {
    let result:
      | { error: NodeJS.ErrnoException | null; address: string; family: number }
      | undefined
    readerSafeLookup(
      'example.com',
      family === undefined ? {} : { family },
      (error, address, resolvedFamily) => {
        result = { error, address, family: resolvedFamily }
      },
    )
    assert.ok(result)
    return result
  }

  nextError = new Error('ENOTFOUND') as NodeJS.ErrnoException
  nextAddresses = []
  const dnsErr = invoke()
  assert.ok(dnsErr.error instanceof ReaderHttpError)
  assert.equal(dnsErr.error.code, 'READER_DNS_FAILED')
  assert.equal(dnsErr.address, '')
  assert.equal(dnsErr.family, 0)

  nextError = null
  nextAddresses = []
  const emptyErr = invoke()
  assert.ok(emptyErr.error instanceof ReaderHttpError)
  assert.equal(emptyErr.error.code, 'READER_ADDRESS_REJECTED')

  nextAddresses = [
    { address: '93.184.216.34', family: 4 },
    { address: '127.0.0.1', family: 4 },
  ]
  const mixedErr = invoke()
  assert.ok(mixedErr.error instanceof ReaderHttpError)
  assert.equal(mixedErr.error.code, 'READER_ADDRESS_REJECTED')

  nextAddresses = [{ address: '93.184.216.34', family: 4 }]
  const mismatchFamily = invoke(6)
  assert.ok(mismatchFamily.error instanceof ReaderHttpError)
  assert.equal(mismatchFamily.error.code, 'READER_DNS_FAILED')

  nextAddresses = [
    { address: '93.184.216.34', family: 4 },
    { address: '2606:4700:4700::1111', family: 6 },
  ]
  const ipv4Match = invoke('IPv4')
  assert.equal(ipv4Match.error, null)
  assert.equal(ipv4Match.address, '93.184.216.34')
  assert.equal(ipv4Match.family, 4)

  const ipv6Match = invoke('IPv6')
  assert.equal(ipv6Match.error, null)
  assert.equal(ipv6Match.address, '2606:4700:4700::1111')
  assert.equal(ipv6Match.family, 6)

  const anyMatch = invoke()
  assert.equal(anyMatch.error, null)
  assert.equal(anyMatch.address, '93.184.216.34')
  assert.equal(anyMatch.family, 4)
})

test('fetchReaderPage validates limits and pre-aborted signals', async () => {
  for (const badOptions of [
    { maxBytes: 0 },
    { maxBytes: 524_289 },
    { maxBytes: 1.5 },
    { timeoutMs: 0 },
    { timeoutMs: 60_001 },
    { timeoutMs: 2.5 },
  ]) {
    await assert.rejects(
      () => fetchReaderPage('https://example.com', badOptions),
      (err: unknown) =>
        err instanceof ReaderHttpError && err.code === 'READER_HTTP_LIMITS',
    )
  }

  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    () => fetchReaderPage('https://example.com', { signal: controller.signal }),
    (err: unknown) =>
      err instanceof ReaderHttpError && err.code === 'READER_HTTP_ABORTED',
  )
})

test('fetchReaderPage decodes valid UTF-8 response and normalizes headers', async t => {
  let lastRequest: FakeRequest | undefined
  t.mock.method(https, 'request', () => {
    const req = new FakeRequest()
    lastRequest = req
    queueMicrotask(() => {
      const res = new FakeIncoming(200, {
        'content-type': 'text/plain; charset=utf-8',
        'content-encoding': 'identity',
        'content-length': '11',
        'x-multi': ['one', 'two'],
        'x-empty': undefined,
      })
      req.emit('response', res)
      res.emit('data', Buffer.from('\uFEFFhello '))
      res.emit('data', Buffer.from('world'))
      res.emit('end')
      // Subsequent errors after settlement are ignored safely.
      req.emit('error', new Error('late error'))
    })
    return req as unknown as ReturnType<typeof https.request>
  })

  const page = await fetchReaderPage('https://example.com/doc#frag')
  assert.equal(page.url, 'https://example.com/doc')
  assert.equal(page.status, 200)
  assert.equal(page.body, '\uFEFFhello world')
  assert.equal(page.headers['x-multi'], 'one, two')
  assert.equal('x-empty' in page.headers, false)
  assert.ok(!Number.isNaN(Date.parse(page.retrievedAt)))
  assert.equal(lastRequest?.ended, true)
})

test('fetchReaderPage defaults missing statusCode to 0', async t => {
  t.mock.method(https, 'request', () => {
    const req = new FakeRequest()
    queueMicrotask(() => {
      const res = new FakeIncoming(undefined, {})
      req.emit('response', res)
      res.emit('end')
    })
    return req as unknown as ReturnType<typeof https.request>
  })

  const page = await fetchReaderPage('https://example.com/empty')
  assert.equal(page.status, 0)
  assert.equal(page.body, '')
})

test('fetchReaderPage handles request errors, timeouts, and abort signals', async t => {
  t.mock.method(https, 'request', () => {
    const req = new FakeRequest()
    queueMicrotask(() => {
      req.emit('error', new ReaderHttpError('READER_DNS_FAILED'))
    })
    return req as unknown as ReturnType<typeof https.request>
  })
  await assert.rejects(
    () => fetchReaderPage('https://example.com'),
    (err: unknown) =>
      err instanceof ReaderHttpError && err.code === 'READER_DNS_FAILED',
  )

  t.mock.restoreAll()
  t.mock.method(https, 'request', () => {
    const req = new FakeRequest()
    queueMicrotask(() => {
      req.emit('error', new Error('socket hang up'))
    })
    return req as unknown as ReturnType<typeof https.request>
  })
  await assert.rejects(
    () => fetchReaderPage('https://example.com'),
    (err: unknown) =>
      err instanceof ReaderHttpError && err.code === 'READER_HTTP_FAILED',
  )

  t.mock.restoreAll()
  let timedOutReq: FakeRequest | undefined
  t.mock.method(https, 'request', () => {
    const req = new FakeRequest()
    timedOutReq = req
    return req as unknown as ReturnType<typeof https.request>
  })
  await assert.rejects(
    () => fetchReaderPage('https://example.com', { timeoutMs: 10 }),
    (err: unknown) =>
      err instanceof ReaderHttpError && err.code === 'READER_HTTP_TIMEOUT',
  )
  assert.equal(timedOutReq?.destroyed, true)

  // Abort triggered synchronously during https.request setup.
  t.mock.restoreAll()
  const syncController = new AbortController()
  t.mock.method(https, 'request', () => {
    syncController.abort()
    return new FakeRequest() as unknown as ReturnType<typeof https.request>
  })
  await assert.rejects(
    () =>
      fetchReaderPage('https://example.com', { signal: syncController.signal }),
    (err: unknown) =>
      err instanceof ReaderHttpError && err.code === 'READER_HTTP_ABORTED',
  )

  // Abort triggered asynchronously after request start, followed by late response.
  t.mock.restoreAll()
  const asyncController = new AbortController()
  let lateRes: FakeIncoming | undefined
  t.mock.method(https, 'request', () => {
    const req = new FakeRequest()
    queueMicrotask(() => {
      asyncController.abort()
      lateRes = new FakeIncoming(200, {})
      req.emit('response', lateRes)
    })
    return req as unknown as ReturnType<typeof https.request>
  })
  await assert.rejects(
    () =>
      fetchReaderPage('https://example.com', {
        signal: asyncController.signal,
      }),
    (err: unknown) =>
      err instanceof ReaderHttpError && err.code === 'READER_HTTP_ABORTED',
  )
  assert.equal(lateRes?.destroyed, true)
})

test('fetchReaderPage rejects unsupported encoding, oversized responses, stream errors, and binary bodies', async t => {
  const runWithIncoming = (
    headers: Record<string, string>,
    emitBody: (res: FakeIncoming) => void,
    maxBytes = 16,
  ) => {
    t.mock.restoreAll()
    t.mock.method(https, 'request', () => {
      const req = new FakeRequest()
      queueMicrotask(() => {
        const res = new FakeIncoming(200, headers)
        req.emit('response', res)
        emitBody(res)
      })
      return req as unknown as ReturnType<typeof https.request>
    })
    return fetchReaderPage('https://example.com', { maxBytes })
  }

  await assert.rejects(
    () => runWithIncoming({ 'content-encoding': 'gzip' }, () => {}),
    (err: unknown) =>
      err instanceof ReaderHttpError && err.code === 'READER_HTTP_ENCODING',
  )

  await assert.rejects(
    () => runWithIncoming({ 'content-length': 'invalid' }, () => {}),
    (err: unknown) =>
      err instanceof ReaderHttpError && err.code === 'READER_HTTP_TOO_LARGE',
  )

  await assert.rejects(
    () => runWithIncoming({ 'content-length': '100' }, () => {}, 16),
    (err: unknown) =>
      err instanceof ReaderHttpError && err.code === 'READER_HTTP_TOO_LARGE',
  )

  await assert.rejects(
    () =>
      runWithIncoming(
        {},
        res => {
          res.emit('data', Buffer.from('0123456789'))
          res.emit('data', Buffer.from('0123456789'))
          // Late 'end' after already failing on oversized chunk.
          res.emit('end')
        },
        16,
      ),
    (err: unknown) =>
      err instanceof ReaderHttpError && err.code === 'READER_HTTP_TOO_LARGE',
  )

  await assert.rejects(
    () =>
      runWithIncoming({}, res => {
        res.emit('error', new Error('stream failed'))
      }),
    (err: unknown) =>
      err instanceof ReaderHttpError && err.code === 'READER_HTTP_FAILED',
  )

  await assert.rejects(
    () =>
      runWithIncoming({}, res => {
        res.emit('aborted')
      }),
    (err: unknown) =>
      err instanceof ReaderHttpError && err.code === 'READER_HTTP_FAILED',
  )

  await assert.rejects(
    () =>
      runWithIncoming({}, res => {
        res.emit('data', Buffer.from([0x41, 0x00, 0x42]))
        res.emit('end')
      }),
    (err: unknown) =>
      err instanceof ReaderHttpError && err.code === 'READER_HTTP_BINARY',
  )

  await assert.rejects(
    () =>
      runWithIncoming({}, res => {
        res.emit('data', Buffer.from([0xff, 0xfe]))
        res.emit('end')
      }),
    (err: unknown) =>
      err instanceof ReaderHttpError && err.code === 'READER_HTTP_BINARY',
  )
})
