import crypto from 'node:crypto'

import { readerError } from '../errors.mts'
import { READER_MAX_INPUT_BYTES } from '../types.mts'
import {
  inspectReaderDocument,
  rankReaderLinks,
  readerIndexCandidates,
} from './discovery.mts'
import { fetchReaderPage, readerPageUrl } from './http.mts'
import { readerRobotsAllow } from './robots.mts'

import type { ReaderSource } from '../types.mts'
import type { WebResponse } from './http.mts'

export interface ReaderWebDocument {
  readonly url: string
  readonly title: string
  readonly retrievedAt: string
  readonly contentType: string
  readonly etag?: string | undefined
  readonly lastModified?: string | undefined
  readonly sha256: string
}

export interface ReaderWebSelection {
  readonly sources: ReaderSource[]
  readonly documents: ReaderWebDocument[]
  readonly limitations: string[]
  readonly cacheable: boolean
}

export interface ReaderWebInput {
  readonly urls: readonly string[]
  readonly question: string
  readonly discover?: boolean | undefined
}

interface WebReadState {
  readonly fetch: typeof fetchReaderPage
  readonly signal: AbortSignal
  readonly robots: Map<string, string>
  readonly seen: Set<string>
  readonly selection: ReaderWebSelection
  requests: number
  cacheable: boolean
}

function readerCacheableResponse(response: WebResponse): boolean {
  return (
    // Match complete cache-control directives, including valued private directives.
    !/(?:^|,)\s*(?:no-store|private)(?:\s|,|=|$)/i.test(
      response.headers['cache-control'] ?? '',
    ) &&
    !(response.headers['vary'] ?? '')
      .split(',')
      .some(value => value.trim() === '*')
  )
}

async function fetchWebResponse(
  state: WebReadState,
  rawUrl: string,
  maxBytes = 524_288,
): Promise<WebResponse> {
  const url = readerPageUrl(rawUrl).href
  state.requests += 1
  if (state.requests > 24 || state.signal.aborted) {
    throw readerError(
      'READER_WEB_BUDGET',
      'webpage request budget or deadline exceeded',
    )
  }
  const response = await state.fetch(url, {
    maxBytes,
    timeoutMs: 10_000,
    signal: state.signal,
  })
  if (readerPageUrl(response.url).href !== url) {
    throw readerError(
      'READER_WEB_REDIRECT',
      'transport followed an unchecked redirect',
    )
  }
  if (!readerCacheableResponse(response)) {
    state.cacheable = false
  }
  return response
}

function webRedirect(response: WebResponse): string | undefined {
  if (![301, 302, 303, 307, 308].includes(response.status)) {
    return undefined
  }
  const location = response.headers['location']
  if (!location) {
    throw readerError('READER_WEB_REDIRECT', 'redirect location is missing')
  }
  return readerPageUrl(new URL(location, response.url).href).href
}

async function loadReaderRobots(
  state: WebReadState,
  origin: string,
): Promise<string> {
  const existing = state.robots.get(origin)
  if (existing !== undefined) {
    return existing
  }
  let url = new URL('/robots.txt', origin).href
  for (let hop = 0; hop <= 5; hop += 1) {
    const response = await fetchWebResponse(state, url, 65_536)
    const redirect = webRedirect(response)
    if (redirect) {
      url = redirect
      continue
    }
    if (response.status === 404 || response.status === 410) {
      state.robots.set(origin, '')
      return ''
    }
    if (
      response.status !== 200 ||
      (response.headers['content-type'] ?? '')
        .split(';')[0]!
        .trim()
        .toLowerCase() !== 'text/plain'
    ) {
      throw readerError(
        'READER_WEB_ROBOTS',
        'robots policy is unavailable or not plain text',
      )
    }
    state.robots.set(origin, response.body)
    return response.body
  }
  throw readerError('READER_WEB_REDIRECT', 'robots redirect limit exceeded')
}

async function fetchReaderDocument(
  state: WebReadState,
  rawUrl: string,
): Promise<WebResponse> {
  let url = readerPageUrl(rawUrl).href
  for (let hop = 0; hop <= 5; hop += 1) {
    const robots = await loadReaderRobots(state, new URL(url).origin)
    if (!readerRobotsAllow(robots, url)) {
      throw readerError(
        'READER_WEB_ROBOTS',
        'robots policy excludes the requested document',
      )
    }
    const response = await fetchWebResponse(state, url)
    const redirect = webRedirect(response)
    if (!redirect) {
      return response
    }
    url = redirect
  }
  throw readerError('READER_WEB_REDIRECT', 'document redirect limit exceeded')
}

function inspectWebResponse(response: WebResponse) {
  if (response.status !== 200) {
    throw readerError(
      'READER_WEB_HTTP',
      `document returned HTTP ${response.status}`,
    )
  }
  if (/\bai-input\s*=\s*no\b/i.test(response.headers['content-signal'] ?? '')) {
    throw readerError('READER_WEB_POLICY', 'document excludes AI input')
  }
  return inspectReaderDocument({
    url: response.url,
    body: response.body,
    contentType: response.headers['content-type'] ?? '',
    linkHeader: response.headers['link'],
  })
}

async function optionalWebDocument(state: WebReadState, url: string) {
  try {
    const response = await fetchReaderDocument(state, url)
    // Accept Markdown or plain text with optional content-type parameters.
    if (
      !/^(?:text\/markdown|text\/plain)(?:;|$)/i.test(
        response.headers['content-type'] ?? '',
      )
    ) {
      return undefined
    }
    return {
      __proto__: null,
      response,
      inspected: inspectWebResponse(response),
    }
  } catch {
    return undefined
  }
}

async function selectWebDocument(state: WebReadState, rawUrl: string) {
  let response = await fetchReaderDocument(state, rawUrl)
  let inspected = inspectWebResponse(response)
  if (inspected.markdownUrl && inspected.markdownUrl !== response.url) {
    const alternate = await optionalWebDocument(state, inspected.markdownUrl)
    if (alternate) {
      response = alternate.response
      inspected = {
        ...alternate.inspected,
        indexUrl: alternate.inspected.indexUrl ?? inspected.indexUrl,
      }
    } else {
      state.selection.limitations.push(
        `Markdown alternative unavailable for ${response.url}; extracted HTML instead.`,
      )
    }
  }
  if (!state.seen.has(response.url)) {
    if (state.selection.sources.length >= 5) {
      throw readerError('READER_WEB_BUDGET', 'selected document limit exceeded')
    }
    const source = {
      path: response.url,
      content: inspected.content,
      sha256: crypto
        .createHash('sha256')
        .update(inspected.content)
        .digest('hex'),
    }
    const candidates = [...state.selection.sources, source]
    if (
      Buffer.byteLength(JSON.stringify(candidates)) >
      READER_MAX_INPUT_BYTES - 16_384
    ) {
      throw readerError(
        'READER_WEB_BUDGET',
        'readable documents exceed the input byte limit; select a narrower page',
      )
    }
    state.seen.add(response.url)
    state.selection.sources.push(source)
    state.selection.documents.push({
      url: response.url,
      title: inspected.title,
      retrievedAt: response.retrievedAt,
      contentType: response.headers['content-type']!,
      etag: response.headers['etag'],
      lastModified: response.headers['last-modified'],
      sha256: source.sha256,
    })
    state.selection.limitations.push(...inspected.limitations)
  }
  return { __proto__: null, response, inspected }
}

async function discoverWebDocuments(
  state: WebReadState,
  input: ReaderWebInput,
  response: WebResponse,
  inspected: ReturnType<typeof inspectReaderDocument>,
): Promise<void> {
  let index = inspected
  let indexUrl = response.url
  if (!readerPageUrl(response.url).pathname.endsWith('/llms.txt')) {
    const candidates = inspected.indexUrl
      ? [inspected.indexUrl]
      : readerIndexCandidates(response.url)
    let found = false
    for (const candidate of candidates) {
      const result = await optionalWebDocument(state, candidate)
      if (!result) {
        continue
      }
      index = result.inspected
      indexUrl = result.response.url
      found = true
      break
    }
    if (!found) {
      state.selection.limitations.push(
        `No llms.txt index found for ${response.url}.`,
      )
      return
    }
  }
  const origin = new URL(indexUrl).origin
  const sameOrigin = index.links.filter(
    link => new URL(link.url).origin === origin,
  )
  const selected = rankReaderLinks(sameOrigin, input.question, {
    limit: Math.min(3, 5 - state.selection.sources.length),
  })
  for (const link of selected) {
    try {
      await selectWebDocument(state, link.url)
    } catch {
      state.selection.limitations.push(
        `Discovered document unavailable: ${link.url}.`,
      )
    }
  }
  const omitted = index.links.length - selected.length
  if (omitted > 0) {
    state.selection.limitations.push(
      `${omitted} index links were not selected from ${indexUrl}.`,
    )
  }
}

export async function selectReaderWebSources(
  input: ReaderWebInput,
  options?: { readonly fetch?: typeof fetchReaderPage | undefined } | undefined,
): Promise<ReaderWebSelection> {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  if (
    input.urls.length < 1 ||
    input.urls.length > 4 ||
    !input.question.trim() ||
    Buffer.byteLength(input.question) > 8192
  ) {
    throw readerError(
      'READER_WEB_INPUT',
      'one to four URLs and a bounded question are required',
    )
  }
  const state: WebReadState = {
    fetch: opts.fetch ?? fetchReaderPage,
    signal: AbortSignal.timeout(30_000),
    robots: new Map(),
    seen: new Set(),
    requests: 0,
    cacheable: true,
    selection: { sources: [], documents: [], limitations: [], cacheable: true },
  }
  const pages = []
  for (const url of new Set(input.urls)) {
    pages.push({ url, ...(await selectWebDocument(state, url)) })
  }
  for (const { url, response, inspected } of pages) {
    const documentRoute = readerPageUrl(url).pathname
    if (
      input.discover ||
      documentRoute.endsWith('/llms.txt') ||
      documentRoute === '/'
    ) {
      await discoverWebDocuments(state, input, response, inspected)
    }
  }
  return { ...state.selection, cacheable: state.cacheable }
}
