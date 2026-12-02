import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

export const PURL_API_BATCH_URL = 'https://purl-api.socket.dev/batch'
export const PURL_MALWARE_FILTER_URL =
  'https://purl-api.socket.dev/v1/packages/malware/filter'
export const PURL_MALWARE_BATCH_SIZE = 100
export const PURL_MALWARE_CACHE_TTL_MS = 60_000
export const PURL_MALWARE_TIMEOUT_MS = 10_000
export const PURL_API_MAX_RESPONSE_BYTES = 2_000_000
const MAX_WASM_FILTER_BYTES = 1024 * 1024
const MAX_WASM_FILTER_INPUT_LENGTH = 4096

export const FILTER_RESULT = Object.freeze({
  FILTER_UNAVAILABLE: 0,
  INVALID_INPUT: 1,
  NO_FILTER_MATCH: 2,
  POSSIBLE_MATCH: 3,
  UNSUPPORTED_ECOSYSTEM: 4,
})

export const PURL_RESULT_STATUS = Object.freeze({
  NO_KNOWN_MALWARE: 'no_known_malware',
  ALERTS_FOUND: 'alerts_found',
  UNKNOWN: 'unknown',
  ERROR: 'error',
})

export const RESULT_PRECEDENCE = Object.freeze({
  [PURL_RESULT_STATUS.NO_KNOWN_MALWARE]: 0,
  [PURL_RESULT_STATUS.ALERTS_FOUND]: 1,
  [PURL_RESULT_STATUS.UNKNOWN]: 2,
  [PURL_RESULT_STATUS.ERROR]: 3,
})

const PURL_SEMVER_RE =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u
const NPM_NAME_RE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/u
const API_CACHE_VERSION = 1
const API_CACHE_LIMIT = 2000

export function cacheFilePath(env = process.env, home = os.homedir()) {
  const root =
    env['XDG_CACHE_HOME'] || env['LOCALAPPDATA'] || path.join(home, '.cache')
  return path.join(root, 'vowen', 'security-scanner', 'purl-cache-v1.json')
}

export function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isClearResult(result) {
  return (
    result?.status === PURL_RESULT_STATUS.NO_KNOWN_MALWARE &&
    Array.isArray(result.reasonCodes) &&
    result.reasonCodes.length === 0 &&
    Array.isArray(result.findings) &&
    result.findings.length === 0 &&
    typeof result.inputPurl === 'string'
  )
}

export function isAlertResult(result) {
  return (
    result?.status === PURL_RESULT_STATUS.ALERTS_FOUND &&
    Array.isArray(result.findings) &&
    result.findings.length > 0 &&
    result.findings.every(
      finding =>
        isRecord(finding) &&
        typeof finding.code === 'string' &&
        typeof finding.type === 'string' &&
        ['error', 'warn'].includes(finding.action) &&
        typeof finding.description === 'string',
    )
  )
}

export function safeCachedResult(result) {
  return isClearResult(result) || isAlertResult(result)
}

function resultPrecedence(status) {
  return Object.hasOwn(RESULT_PRECEDENCE, status)
    ? RESULT_PRECEDENCE[status]
    : -1
}

function mergeReasonCodes(previous, incoming) {
  return [
    ...new Set([
      ...(previous.reasonCodes ?? []),
      ...(incoming.reasonCodes ?? []),
    ]),
  ]
}

function mergeFindings(previous, incoming) {
  const findings = [...(previous.findings ?? []), ...(incoming.findings ?? [])]
  return [
    ...new Map(
      findings.map(finding => [
        `${finding.action}\0${finding.code}\0${finding.type}\0${finding.description}`,
        finding,
      ]),
    ).values(),
  ]
}

export function mergePurlResult(previous, incoming) {
  if (!previous) {
    return incoming
  }
  const status =
    resultPrecedence(previous.status) >= resultPrecedence(incoming.status)
      ? previous.status
      : incoming.status
  switch (status) {
    case PURL_RESULT_STATUS.ERROR:
    case PURL_RESULT_STATUS.UNKNOWN: {
      return {
        inputPurl: incoming.inputPurl,
        reasonCodes: mergeReasonCodes(previous, incoming),
        status,
      }
    }
    case PURL_RESULT_STATUS.ALERTS_FOUND: {
      const findings = mergeFindings(previous, incoming)
      return findings.length > 0
        ? {
            findings,
            inputPurl: incoming.inputPurl,
            status: PURL_RESULT_STATUS.ALERTS_FOUND,
          }
        : incoming
    }
    default: {
      return incoming
    }
  }
}

export function npmPackagePurl(name, version) {
  if (typeof name !== 'string' || !NPM_NAME_RE.test(name)) {
    throw new TypeError('Unsupported npm package name.')
  }
  if (typeof version !== 'string' || !PURL_SEMVER_RE.test(version)) {
    throw new TypeError(
      'An exact semantic version that has already resolved is required.',
    )
  }
  const encodedName = name.startsWith('@') ? `%40${name.slice(1)}` : name
  const encodedVersion = version.replaceAll('+', '%2B')
  return `pkg:npm/${encodedName}@${encodedVersion}`
}

export function responseReason(result) {
  const reasons = Array.isArray(result.reasonCodes)
    ? result.reasonCodes.filter(reason => typeof reason === 'string')
    : []
  return reasons.length > 0
    ? reasons.join(', ')
    : `status=${String(result?.status ?? 'invalid_response')}`
}

export function advisoryForPurlResult(packageInfo, result) {
  const packageName = `${packageInfo.name}@${packageInfo.version}`
  if (!isRecord(result)) {
    return {
      level: 'fatal',
      package: packageInfo.name,
      description: `Vowen received no valid malware result for ${packageName}.`,
    }
  }
  if (isClearResult(result)) {
    return undefined
  }
  if (isAlertResult(result)) {
    const findings = result.findings
    return {
      level: findings.some(finding => finding.action === 'error')
        ? 'fatal'
        : 'warn',
      package: packageInfo.name,
      description: findings
        .map(finding => {
          const lines = [`${finding.type}: ${finding.description}`]
          if (finding.notes) {
            lines.push(finding.notes)
          }
          if (finding.fix) {
            lines.push(`Fix: ${finding.fix}`)
          }
          return lines.join('\n')
        })
        .join('\n\n'),
    }
  }
  return {
    level: 'fatal',
    package: packageInfo.name,
    description: `Vowen could not establish a clean malware result for ${packageName} (${responseReason(result)}).`,
  }
}

export async function readLimitedBody(response) {
  const announcedSize = Number(response.headers?.get?.('content-length'))
  if (
    Number.isFinite(announcedSize) &&
    announcedSize > PURL_API_MAX_RESPONSE_BYTES
  ) {
    throw new Error('PURL API response exceeded the 2 MB limit.')
  }
  if (!response.body?.getReader) {
    const text = await response.text()
    if (
      new TextEncoder().encode(text).byteLength > PURL_API_MAX_RESPONSE_BYTES
    ) {
      throw new Error('PURL API response exceeded the 2 MB limit.')
    }
    return text
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    size += value.byteLength
    if (size > PURL_API_MAX_RESPONSE_BYTES) {
      await reader.cancel()
      throw new Error('PURL API response exceeded the 2 MB limit.')
    }
    text += decoder.decode(value, { stream: true })
  }
  return text + decoder.decode()
}

function alertNotes(props) {
  if (typeof props?.notes === 'string') {
    return props.notes
  }
  if (typeof props?.note === 'string') {
    return props.note
  }
  return undefined
}

function buildAlertFinding(alert) {
  const notes = alertNotes(alert.props)
  const fix =
    typeof alert.fix?.description === 'string'
      ? alert.fix.description
      : undefined
  return {
    action: alert.action,
    code: String(alert.key ?? alert.type ?? 'alert'),
    description:
      typeof alert.props?.description === 'string'
        ? alert.props.description
        : `${String(alert.type ?? 'security')} alert (${String(alert.severity ?? 'unknown')} severity)`,
    ...(notes !== undefined ? { notes } : {}),
    ...(fix !== undefined ? { fix } : {}),
    type: String(alert.type ?? 'security'),
  }
}

function parseNdjsonRecord(line, lineIndex) {
  let record
  try {
    record = JSON.parse(line)
  } catch {
    throw new Error(`PURL API record ${lineIndex} was invalid JSON.`)
  }
  if (!isRecord(record)) {
    throw new Error(`PURL API record ${lineIndex} was not an object.`)
  }
  return record
}

function artifactResultFromRecord(record, inputPurl, lineIndex) {
  if (!Array.isArray(record.alerts) || typeof record.type !== 'string') {
    throw new Error(`PURL API artifact ${lineIndex} was malformed.`)
  }
  const alerts = record.alerts.filter(isRecord)
  const incompleteAlert = alerts.find(alert =>
    ['pendingScan', 'notFound'].includes(alert.type),
  )
  const actionableAlerts = alerts.filter(alert =>
    ['error', 'warn'].includes(alert.action),
  )
  if (actionableAlerts.length > 0) {
    return {
      findings: actionableAlerts.map(buildAlertFinding),
      inputPurl,
      status: PURL_RESULT_STATUS.ALERTS_FOUND,
    }
  }
  if (incompleteAlert) {
    return {
      inputPurl,
      reasonCodes: [
        incompleteAlert.type === 'notFound'
          ? 'package_not_found'
          : 'coverage_incomplete',
      ],
      status: PURL_RESULT_STATUS.UNKNOWN,
    }
  }
  return {
    findings: [],
    inputPurl,
    reasonCodes: [],
    status: PURL_RESULT_STATUS.NO_KNOWN_MALWARE,
  }
}

function parseBatchResults(body, purls) {
  const results = new Map()
  for (const [lineIndex, line] of body.split(/\r?\n/u).entries()) {
    if (line.trim() === '') {
      continue
    }
    const record = parseNdjsonRecord(line, lineIndex)
    if (record._type === 'summary') {
      continue
    }
    const errorRecord = record._type === 'purlError' ? record.value : undefined
    const inputPurl = errorRecord?.inputPurl ?? record.inputPurl
    if (typeof inputPurl !== 'string' || !purls.includes(inputPurl)) {
      throw new Error(`PURL API record ${lineIndex} did not match the request.`)
    }
    const nextResult = errorRecord
      ? {
          inputPurl,
          reasonCodes: [String(errorRecord.error ?? 'lookup_failed')],
          status: PURL_RESULT_STATUS.ERROR,
        }
      : artifactResultFromRecord(record, inputPurl, lineIndex)
    results.set(inputPurl, mergePurlResult(results.get(inputPurl), nextResult))
  }
  for (const purl of purls) {
    if (!results.has(purl)) {
      throw new Error(`PURL API returned no result for ${purl}.`)
    }
  }
  return results
}

export async function loadWasmMalwareFilter(wasmBytes) {
  const { instance } = await WebAssembly.instantiate(wasmBytes)
  const { memory, get_input_ptr: getInputPtr, check_purl: checkPurlFn } =
    instance.exports
  if (
    !(memory instanceof WebAssembly.Memory) ||
    typeof getInputPtr !== 'function' ||
    typeof checkPurlFn !== 'function'
  ) {
    throw new Error('Invalid WASM malware filter exports.')
  }
  const inputAddr = getInputPtr()
  if (!Number.isInteger(inputAddr) || inputAddr < 0) {
    throw new Error('Invalid WASM malware filter input pointer.')
  }
  const encoder = new TextEncoder()
  return Object.freeze({
    checkPurl(purl) {
      if (
        typeof purl !== 'string' ||
        purl.length === 0 ||
        purl.length > MAX_WASM_FILTER_INPUT_LENGTH
      ) {
        return FILTER_RESULT.INVALID_INPUT
      }
      const encoded = encoder.encode(purl)
      const view = new Uint8Array(memory.buffer, inputAddr, encoded.length)
      view.set(encoded)
      return checkPurlFn(inputAddr, encoded.length)
    },
  })
}

export function createPurlMalwareClient(options = {}) {
  const opts = { __proto__: null, ...options }
  const fetchImpl = opts.fetch ?? globalThis.fetch
  const now = opts.now ?? Date.now
  const cacheTtlMs = opts.cacheTtlMs ?? PURL_MALWARE_CACHE_TTL_MS
  const timeoutMs = opts.timeoutMs ?? PURL_MALWARE_TIMEOUT_MS
  const endpoint = opts.endpoint ?? PURL_API_BATCH_URL
  const filterUrl =
    opts.filterUrl === undefined
      ? opts.fetch === undefined
        ? PURL_MALWARE_FILTER_URL
        : null
      : opts.filterUrl
  const cachePath = opts.cachePath ?? cacheFilePath()
  const filterCacheDir = opts.filterCacheDir ?? path.dirname(cachePath)
  const memoryCache = new Map()
  let loadedFilter = null
  let loadedFilterExpiresAtMs = 0
  // A proxy can receive the same artifact request from concurrent package
  // manager workers before the first verdict reaches the cache. Share the
  // in-flight check so that overlap does not multiply PURL API traffic.
  const inFlight = new Map()

  async function readDiskCache() {
    try {
      const text = await readFile(cachePath, 'utf8')
      if (text.length > 2_000_000) {
        return new Map()
      }
      const data = JSON.parse(text)
      if (
        !isRecord(data) ||
        data.version !== API_CACHE_VERSION ||
        !Array.isArray(data.entries)
      ) {
        return new Map()
      }
      const cache = new Map()
      const time = now()
      for (const entry of data.entries.slice(-API_CACHE_LIMIT)) {
        if (
          isRecord(entry) &&
          typeof entry.purl === 'string' &&
          Number.isFinite(entry.expiresAt) &&
          entry.expiresAt > time &&
          safeCachedResult(entry.result) &&
          entry.result.inputPurl === entry.purl
        ) {
          cache.set(entry.purl, entry)
        }
      }
      return cache
    } catch {
      return new Map()
    }
  }

  async function writeDiskCache() {
    const entries = [...memoryCache.values()]
      .filter(
        entry => entry.expiresAt > now() && safeCachedResult(entry.result),
      )
      .slice(-API_CACHE_LIMIT)
    try {
      await mkdir(path.dirname(cachePath), { recursive: true, mode: 0o700 })
      const tempPath = `${cachePath}.${process.pid}.${randomUUID()}.tmp`
      await writeFile(
        tempPath,
        JSON.stringify({ version: API_CACHE_VERSION, entries }),
        { encoding: 'utf8', mode: 0o600, flag: 'wx' },
      )
      await rename(tempPath, cachePath)
    } catch {
      // Cache persistence is an optimization. The live API decision remains
      // authoritative and must not be converted into a scan failure.
    }
  }

  async function requestBatch(purls) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()
    try {
      const url = new URL(endpoint)
      url.searchParams.set('alerts', 'true')
      url.searchParams.set('purlErrors', 'true')
      const response = await fetchImpl(url, {
        headers: {
          accept: 'application/x-ndjson, application/json',
          'content-type': 'application/json',
          'user-agent': 'vowen-security-scanner/0.1.0',
        },
        method: 'POST',
        body: JSON.stringify({ components: purls.map(purl => ({ purl })) }),
        signal: controller.signal,
      })
      if (!response?.ok) {
        throw new Error(
          `PURL malware API returned HTTP ${response?.status ?? 'unknown'}.`,
        )
      }
      let body
      try {
        body = await readLimitedBody(response)
      } catch (error) {
        if (error instanceof Error && error.message.includes('2 MB limit')) {
          throw error
        }
        throw new Error('PURL API returned an unreadable response.')
      }
      return parseBatchResults(body, purls)
    } finally {
      clearTimeout(timer)
    }
  }

  function claimInFlightChecks(unique) {
    const owned = []
    const ownedSet = new Set()
    const waiting = []
    for (const purl of unique) {
      const active = inFlight.get(purl)
      if (active) {
        waiting.push(active.promise.then(result => [purl, result]))
        continue
      }
      let resolve
      let reject
      const promise = new Promise((resolvePromise, rejectPromise) => {
        resolve = resolvePromise
        reject = rejectPromise
      })
      // An owner may be the only caller. Mark the shared rejection handled
      // locally while preserving it for any concurrent waiters.
      promise.catch(() => {})
      inFlight.set(purl, { promise, resolve, reject })
      owned.push(purl)
      ownedSet.add(purl)
    }
    return { owned, ownedSet, waiting }
  }

  async function resolveCachedChecks(unique, ownedSet, results) {
    const disk = opts.cache === false ? new Map() : await readDiskCache()
    const time = now()
    for (const [purl, entry] of disk) {
      if (
        !memoryCache.has(purl) ||
        memoryCache.get(purl).expiresAt < entry.expiresAt
      ) {
        memoryCache.set(purl, entry)
      }
    }
    const missing = []
    for (const purl of unique) {
      if (!ownedSet.has(purl)) {
        continue
      }
      const entry = memoryCache.get(purl)
      if (opts.cache !== false && entry && entry.expiresAt > time) {
        results.set(purl, entry.result)
      } else {
        memoryCache.delete(purl)
        missing.push(purl)
      }
    }
    return missing
  }

  async function fetchMissingBatches(missing, results) {
    for (
      let start = 0;
      start < missing.length;
      start += PURL_MALWARE_BATCH_SIZE
    ) {
      const batch = missing.slice(start, start + PURL_MALWARE_BATCH_SIZE)
      const batchResults = await requestBatch(batch)
      for (const purl of batch) {
        const result = batchResults.get(purl)
        results.set(purl, result)
        const active = inFlight.get(purl)
        if (active) {
          active.resolve(result)
        }
        if (opts.cache !== false && safeCachedResult(result)) {
          memoryCache.set(purl, {
            purl,
            result,
            expiresAt: now() + cacheTtlMs,
          })
        }
      }
    }
  }

  async function loadOrFetchFilter() {
    if (
      loadedFilter &&
      (loadedFilterExpiresAtMs === 0 || now() < loadedFilterExpiresAtMs)
    ) {
      return loadedFilter
    }
    const wasmPath = path.join(filterCacheDir, 'malware-filter.wasm')
    const etagPath = path.join(filterCacheDir, 'malware-filter.etag')
    let cachedEtag = ''
    if (opts.cache !== false) {
      try {
        cachedEtag = (await readFile(etagPath, 'utf8')).trim()
      } catch {
        cachedEtag = ''
      }
    }
    try {
      const headers = cachedEtag ? { 'If-None-Match': cachedEtag } : undefined
      const response = await fetchImpl(filterUrl, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (response.status === 304 && opts.cache !== false) {
        const bytes = await readFile(wasmPath)
        loadedFilter = await loadWasmMalwareFilter(bytes)
        loadedFilterExpiresAtMs = 0
        return loadedFilter
      }
      if (!response.ok) {
        return null
      }
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (bytes.byteLength > MAX_WASM_FILTER_BYTES) {
        return null
      }
      const expectedSha = response.headers
        ?.get?.('x-filter-sha256')
        ?.toLowerCase()
      if (expectedSha) {
        const actualSha = createHash('sha256').update(bytes).digest('hex')
        if (actualSha !== expectedSha) {
          return null
        }
      }
      const filter = await loadWasmMalwareFilter(bytes)
      const expiresHeader = response.headers?.get?.('x-filter-expires-at')
      const expiresSec = expiresHeader ? Number(expiresHeader) : 0
      loadedFilter = filter
      loadedFilterExpiresAtMs =
        Number.isFinite(expiresSec) && expiresSec > 0 ? expiresSec * 1000 : 0
      if (opts.cache !== false) {
        await mkdir(filterCacheDir, { recursive: true })
        await writeFile(wasmPath, bytes)
        const etag = response.headers?.get?.('etag')
        if (etag) {
          await writeFile(etagPath, etag, 'utf8')
        }
      }
      return filter
    } catch {
      return null
    }
  }

  return Object.freeze({
    async check(purls) {
      if (
        !Array.isArray(purls) ||
        purls.some(purl => typeof purl !== 'string')
      ) {
        throw new TypeError('PURL checks require an array of strings.')
      }
      if (purls.length === 0) {
        return new Map()
      }

      const unique = [...new Set(purls)]
      const { owned, ownedSet, waiting } = claimInFlightChecks(unique)
      try {
        const results = new Map()
        const missing = await resolveCachedChecks(unique, ownedSet, results)
        let batchMissing = missing
        if (missing.length > 0 && filterUrl) {
          const filter = await loadOrFetchFilter()
          if (filter) {
            batchMissing = []
            const expiresAt = now() + cacheTtlMs
            for (const purl of missing) {
              if (filter.checkPurl(purl) === FILTER_RESULT.NO_FILTER_MATCH) {
                const clearResult = {
                  inputPurl: purl,
                  status: PURL_RESULT_STATUS.NO_KNOWN_MALWARE,
                  reasonCodes: [],
                  findings: [],
                }
                results.set(purl, clearResult)
                if (opts.cache !== false) {
                  memoryCache.set(purl, { purl, expiresAt, result: clearResult })
                }
              } else {
                batchMissing.push(purl)
              }
            }
          }
        }
        await fetchMissingBatches(batchMissing, results)
        for (const purl of owned) {
          const active = inFlight.get(purl)
          if (active) {
            const result = results.get(purl)
            if (result !== undefined) {
              active.resolve(result)
            }
            inFlight.delete(purl)
          }
        }
        if (opts.cache !== false && missing.length > 0) {
          await writeDiskCache()
        }
        const shared = await Promise.all(waiting)
        for (const [purl, result] of shared) {
          results.set(purl, result)
        }
        return new Map(purls.map(purl => [purl, results.get(purl)]))
      } catch (error) {
        for (const purl of owned) {
          const active = inFlight.get(purl)
          if (active) {
            active.reject(error)
            inFlight.delete(purl)
          }
        }
        throw error
      }
    },
  })
}

function prepareCheckedPackages(packages, advisories) {
  const checked = []
  for (const pkg of packages) {
    try {
      checked.push({
        packageInfo: pkg,
        purl: npmPackagePurl(pkg?.name, pkg?.version),
      })
    } catch (error) {
      advisories.push({
        level: 'fatal',
        package: typeof pkg?.name === 'string' ? pkg.name : '(unknown package)',
        description: `Vowen cannot verify this package with the npm malware service: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  }
  return checked
}

export function createSecurityScanner(options = {}) {
  const client = options.client ?? createPurlMalwareClient(options)
  return Object.freeze({
    version: '1',
    async scan(input) {
      if (!Array.isArray(input?.packages)) {
        return [
          {
            level: 'fatal',
            package: '(request)',
            description:
              'Vowen received an invalid package list for malware scanning.',
          },
        ]
      }
      const advisories = []
      const checked = prepareCheckedPackages(input.packages, advisories)
      if (checked.length === 0) {
        return advisories
      }
      let results
      try {
        results = await client.check(checked.map(entry => entry.purl))
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        for (const { packageInfo } of checked) {
          advisories.push({
            level: 'fatal',
            package: packageInfo.name,
            description: `Vowen malware lookup failed; package safety is unknown: ${detail}`,
          })
        }
        return advisories
      }
      for (const { packageInfo, purl } of checked) {
        const advisory = advisoryForPurlResult(packageInfo, results.get(purl))
        if (advisory) {
          advisories.push(advisory)
        }
      }
      return advisories
    },
  })
}

export const scanner = createSecurityScanner()
