import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, test, vi } from 'vitest'

import {
  clearReaderDigests,
  readReaderDigest,
  writeReaderDigest,
} from '../../../../../../../.vowen/scripts/ai/bounded-reader/cache.mts'
import { readerPageUrl } from '../../../../../../../.vowen/scripts/ai/bounded-reader/web/http.mts'
import { requestReaderHttp } from '../../../../../../../.vowen/scripts/ai/bounded-reader/worker.mts'
import {
  clearPath,
  setPath,
} from '../../../../../../../.vowen/scripts/paths/runtime.mts'
import { isOdaiLoopbackUrl } from '../../../../../../../.vowen/scripts/ai/odai.mts'

describe('bounded reader runtime', () => {
  test('accepts only HTTP(S) pages and removes fragments', () => {
    expect(readerPageUrl('https://example.test/page#section').hash).toBe('')
    expect(() => readerPageUrl('file:///etc/passwd')).toThrow()
    expect(() => readerPageUrl('https://user:pass@example.test/page')).toThrow()
  })

  test('disables redirects and stops oversized responses', async () => {
    const fetchMock = vi.fn(async (_url: string, options: RequestInit) => {
      expect(options.redirect).toBe('manual')
      return new Response('ok', { status: 302 })
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const response = await requestReaderHttp('https://example.test', {
        followRedirects: false,
        maxResponseSize: 16,
        retries: 0,
        timeout: 1000,
      })
      expect(response.status).toBe(302)
      expect(response.body.toString()).toBe('ok')

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(new Uint8Array(17))),
      )
      await expect(
        requestReaderHttp('https://example.test', { maxResponseSize: 16 }),
      ).rejects.toThrow('Reader response exceeds its byte limit')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test('persists and clears validated digests in the Vowen cache', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-cache-test-'))
    setPath('socket-tool-cache-dir', root)
    const identity = {
      repository: 'fixture/repository',
      question: 'What does the fixture do?',
      provider: 'synthetic',
      model: 'fixture-model',
      sources: [{ path: 'README.md', sha256: 'a'.repeat(64) }],
      maxDigestBytes: 1024,
    }
    const digest = {
      summary: 'A fixture summary.',
      citations: [{ path: 'README.md', startLine: 1, endLine: 1 }],
      limitations: [],
    }
    try {
      await expect(writeReaderDigest(identity, digest)).resolves.toBe(true)
      await expect(readReaderDigest(identity)).resolves.toEqual(digest)
      await clearReaderDigests()
      await expect(readReaderDigest(identity)).resolves.toBeUndefined()
    } finally {
      clearPath('socket-tool-cache-dir')
      await fs.rm(root, { force: true, recursive: true })
    }
  })
})

describe('on-device AI loopback URLs', () => {
  test('admits loopback hosts and rejects remote hosts', () => {
    expect(isOdaiLoopbackUrl('http://127.0.0.1:8080')).toBe(true)
    expect(isOdaiLoopbackUrl('http://[::1]:8080')).toBe(true)
    expect(isOdaiLoopbackUrl('http://service.localhost:8080')).toBe(true)
    expect(isOdaiLoopbackUrl('http://192.168.1.2:8080')).toBe(false)
    expect(isOdaiLoopbackUrl('http://example.test:8080')).toBe(false)
  })
})
