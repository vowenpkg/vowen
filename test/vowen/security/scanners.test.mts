import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { scanner as aubeScanner } from '../../../packages/aube-security-scanner/index.mts'
import { scanner as bunScanner } from '../../../packages/bun-security-scanner/index.mts'
import {
  FILTER_RESULT,
  PURL_MALWARE_BATCH_SIZE,
  PURL_MALWARE_CACHE_TTL_MS,
  PURL_MALWARE_FILTER_URL,
  PURL_RESULT_STATUS,
  RESULT_PRECEDENCE,
  advisoryForPurlResult,
  cacheFilePath,
  createPurlMalwareClient,
  createSecurityScanner,
  isAlertResult,
  isClearResult,
  isRecord,
  loadWasmMalwareFilter,
  mergePurlResult,
  npmPackagePurl,
  readLimitedBody,
  responseReason,
  safeCachedResult,
  scanner as coreScanner,
} from '../../../packages/core-security-scanner/index.mts'

function cleanResult(inputPurl) {
  return {
    inputPurl,
    type: 'npm',
    alerts: [],
  }
}

function response(records) {
  return {
    ok: true,
    status: 200,
    text: async () => records.map(record => JSON.stringify(record)).join('\n'),
  }
}

test('npmPackagePurl requires exact versions and encodes scoped names', () => {
  assert.equal(
    npmPackagePurl('@scope/pkg', '1.2.3-beta.1+build.5'),
    'pkg:npm/%40scope/pkg@1.2.3-beta.1%2Bbuild.5',
  )
  assert.equal(npmPackagePurl('plain-pkg', '2.0.0'), 'pkg:npm/plain-pkg@2.0.0')
  assert.throws(() => npmPackagePurl('bad name', '1.0.0'), /package name/u)
  assert.throws(() => npmPackagePurl('pkg', 'latest'), /semantic version/u)
})

test('result validators accept complete clean and actionable findings only', () => {
  const purl = 'pkg:npm/pkg@1.0.0'
  const clear = {
    findings: [],
    inputPurl: purl,
    reasonCodes: [],
    status: 'no_known_malware',
  }
  const alert = {
    findings: [
      {
        action: 'error',
        code: 'malware',
        description: 'Known issue.',
        type: 'malware',
      },
    ],
    inputPurl: purl,
    status: 'alerts_found',
  }
  assert.equal(isClearResult(clear), true)
  assert.equal(isClearResult({ ...clear, reasonCodes: ['missing'] }), false)
  assert.equal(isAlertResult(alert), true)
  assert.equal(
    isAlertResult({
      ...alert,
      findings: [{ ...alert.findings[0], action: 'monitor' }],
    }),
    false,
  )
  assert.equal(safeCachedResult(clear), true)
  assert.equal(safeCachedResult(alert), true)
  assert.equal(safeCachedResult({ inputPurl: purl, status: 'unknown' }), false)
})

test('scanner result and cache helpers validate and merge every decision shape', async () => {
  assert.equal(isRecord({ ok: true }), true)
  assert.equal(isRecord([]), false)
  assert.equal(isRecord(null), false)
  assert.equal(
    cacheFilePath({ XDG_CACHE_HOME: '/cache' }, '/home/user'),
    path.join('/cache', 'vowen', 'security-scanner', 'purl-cache-v1.json'),
  )
  assert.equal(responseReason({ reasonCodes: ['one', 'two'] }), 'one, two')
  assert.equal(responseReason({ status: 'unknown' }), 'status=unknown')

  const purl = 'pkg:npm/pkg@1.0.0'
  const clean = {
    inputPurl: purl,
    findings: [],
    reasonCodes: [],
    status: 'no_known_malware',
  }
  const finding = {
    action: 'error',
    code: 'bad',
    description: 'Blocked.',
    type: 'malware',
  }
  const alert = { inputPurl: purl, findings: [finding], status: 'alerts_found' }
  assert.equal(mergePurlResult(clean, alert)?.status, 'alerts_found')
  assert.equal(mergePurlResult(alert, clean)?.status, 'alerts_found')
  assert.equal(
    mergePurlResult(alert, {
      inputPurl: purl,
      reasonCodes: ['incomplete'],
      status: 'unknown',
    })?.status,
    'unknown',
  )
  assert.equal(
    advisoryForPurlResult({ name: 'pkg', version: '1.0.0' }, clean),
    undefined,
  )
  assert.equal(
    advisoryForPurlResult({ name: 'pkg', version: '1.0.0' }, alert)?.level,
    'fatal',
  )
  assert.equal(
    advisoryForPurlResult({ name: 'pkg', version: '1.0.0' }, null)?.level,
    'fatal',
  )

  assert.equal(
    await readLimitedBody({
      headers: { get: () => '2' },
      text: async () => 'ok',
    }),
    'ok',
  )
  await assert.rejects(
    readLimitedBody({
      headers: { get: () => '2000001' },
      text: async () => '',
    }),
    /2 MB limit/u,
  )
})

test('client batches requests, preserves order, and caches complete verdicts', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vowen-scanner-'))
  try {
    const purls = Array.from(
      { length: PURL_MALWARE_BATCH_SIZE + 1 },
      (_, index) => `pkg:npm/pkg-${index}@1.0.0`,
    )
    const calls = []
    const client = createPurlMalwareClient({
      cachePath: path.join(directory, 'cache.json'),
      fetch: async (url, options) => {
        calls.push({ url, options, body: JSON.parse(options.body) })
        const batch = JSON.parse(options.body).components
        return response(batch.map(entry => cleanResult(entry.purl)))
      },
    })
    const first = await client.check([...purls, purls[0]!])
    assert.equal(first.size, purls.length)
    assert.equal(calls.length, 2)
    assert.equal(calls[0]?.body.components.length, PURL_MALWARE_BATCH_SIZE)
    assert.equal(calls[1]?.body.components.length, 1)
    assert.equal(calls[0]?.options.method, 'POST')
    assert.equal(new URL(calls[0]!.url).pathname, '/batch')
    assert.equal(new URL(calls[0]!.url).searchParams.get('alerts'), 'true')
    assert.equal(new URL(calls[0]!.url).searchParams.get('purlErrors'), 'true')
    await client.check(purls)
    assert.equal(calls.length, 2)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('client shares concurrent checks for the same PURL', async () => {
  let release
  let calls = 0
  const gate = new Promise(resolve => {
    release = resolve
  })
  const purl = 'pkg:npm/shared@1.0.0'
  const client = createPurlMalwareClient({
    cache: false,
    fetch: async (_url, options) => {
      calls += 1
      await gate
      const components = JSON.parse(options.body).components
      return response(components.map(entry => cleanResult(entry.purl)))
    },
  })

  const first = client.check([purl])
  const second = client.check([purl])
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 1)
  release()
  const [firstResult, secondResult] = await Promise.all([first, second])
  assert.equal(firstResult.get(purl)?.status, 'no_known_malware')
  assert.equal(secondResult.get(purl)?.status, 'no_known_malware')
  assert.equal(calls, 1)
})

test('scanner blocks malware and refuses unknown or incomplete verdicts', async () => {
  const packages = [
    { name: 'bad-pkg', version: '1.0.0' },
    { name: 'unknown-pkg', version: '1.0.0' },
  ]
  const purls = packages.map(pkg => npmPackagePurl(pkg.name, pkg.version))
  const client = {
    check: async () =>
      new Map([
        [
          purls[0]!,
          {
            inputPurl: purls[0]!,
            status: 'alerts_found',
            findings: [
              {
                action: 'error',
                code: 'reviewed_malware',
                description: 'Known malicious package version.',
                type: 'malware',
              },
            ],
          },
        ],
        [
          purls[1]!,
          {
            inputPurl: purls[1]!,
            status: 'unknown',
            reasonCodes: ['coverage_incomplete'],
          },
        ],
      ]),
  }
  const scanner = createSecurityScanner({ client })
  const advisories = await scanner.scan({ packages })
  assert.deepEqual(
    advisories.map(advisory => advisory.level),
    ['fatal', 'fatal'],
  )
  assert.match(
    advisories[0]?.description,
    /malware: Known malicious package version/u,
  )
  assert.match(advisories[1]?.description, /coverage_incomplete/u)
})

test('scanner fails closed on API errors and unsupported package sources', async () => {
  const scanner = createSecurityScanner({
    client: {
      check: async () => {
        throw new Error('service unavailable')
      },
    },
  })
  const apiError = await scanner.scan({
    packages: [{ name: 'pkg', version: '1.0.0' }],
  })
  assert.equal(apiError[0]?.level, 'fatal')
  assert.match(apiError[0]?.description, /service unavailable/u)
  const unsupported = await scanner.scan({
    packages: [{ name: 'pkg', version: 'github:user/pkg#abc' }],
  })
  assert.equal(unsupported[0]?.level, 'fatal')
  assert.match(unsupported[0]?.description, /exact semantic version/u)
})

test('scanner fails closed on malformed requests and missing API results', async () => {
  const malformed = await createSecurityScanner().scan({
    packages: 'not-an-array',
  })
  assert.equal(malformed[0]?.level, 'fatal')
  assert.match(malformed[0]?.description, /invalid package list/u)

  const missing = await createSecurityScanner({
    client: { check: async () => new Map() },
  }).scan({ packages: [{ name: 'pkg', version: '1.0.0' }] })
  assert.equal(missing[0]?.level, 'fatal')
  assert.match(missing[0]?.description, /no valid malware result/u)
})

test('client does not cache incomplete verdicts and expires complete entries', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vowen-scanner-'))
  try {
    const purl = 'pkg:npm/pkg@1.0.0'
    let now = 10
    let calls = 0
    let incomplete = false
    const client = createPurlMalwareClient({
      cachePath: path.join(directory, 'cache.json'),
      now: () => now,
      fetch: async (_url, options) => {
        calls += 1
        const [entry] = JSON.parse(options.body).components
        const result = cleanResult(entry.purl)
        if (incomplete) {
          result.alerts = [{ type: 'pendingScan' }]
        }
        return response([result])
      },
    })
    incomplete = true
    await client.check([purl])
    await client.check([purl])
    assert.equal(calls, 2)
    incomplete = false
    await client.check([purl])
    assert.equal(calls, 3)
    now += PURL_MALWARE_CACHE_TTL_MS + 1
    await client.check([purl])
    assert.equal(calls, 4)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('client rejects mismatched responses and non-success HTTP status', async () => {
  const purl = 'pkg:npm/pkg@1.0.0'
  const mismatch = createPurlMalwareClient({
    cache: false,
    fetch: async () => response([cleanResult('pkg:npm/other@1.0.0')]),
  })
  await assert.rejects(mismatch.check([purl]), /did not match/u)
  const failed = createPurlMalwareClient({
    cache: false,
    fetch: async () => ({ ok: false, status: 503 }),
  })
  await assert.rejects(failed.check([purl]), /HTTP 503/u)
})

test('client maps malware and PURL error records to blocking verdicts', async () => {
  const malwarePurl = 'pkg:npm/evil@1.0.0'
  const invalidPurl = 'pkg:npm/private-package@1.0.0'
  const client = createPurlMalwareClient({
    cache: false,
    fetch: async () =>
      response([
        {
          inputPurl: malwarePurl,
          type: 'npm',
          alerts: [
            {
              action: 'error',
              type: 'malware',
              key: 'known_malware',
              props: { description: 'Reviewed malicious release.' },
            },
          ],
        },
        {
          _type: 'purlError',
          value: { inputPurl: invalidPurl, error: 'private_package' },
        },
        { _type: 'summary', resolved: 1, malformed: 1 },
      ]),
  })
  const results = await client.check([malwarePurl, invalidPurl])
  assert.equal(results.get(malwarePurl)?.status, 'alerts_found')
  assert.deepEqual(results.get(malwarePurl)?.findings, [
    {
      action: 'error',
      code: 'known_malware',
      description: 'Reviewed malicious release.',
      type: 'malware',
    },
  ])
  assert.equal(results.get(invalidPurl)?.status, 'error')
  assert.deepEqual(results.get(invalidPurl)?.reasonCodes, ['private_package'])
})

test('client merges repeated PURL records without replacing findings with a clean record', async () => {
  const purl = 'pkg:nuget/newtonsoft.json@13.0.3'
  const client = createPurlMalwareClient({
    cache: false,
    fetch: async () =>
      response([
        {
          inputPurl: purl,
          type: 'nuget',
          alerts: [
            {
              action: 'error',
              key: 'deprecated',
              type: 'deprecated',
              props: { description: 'First alert.' },
            },
          ],
        },
        { inputPurl: purl, type: 'nuget', alerts: [] },
        {
          inputPurl: purl,
          type: 'nuget',
          alerts: [
            {
              action: 'warn',
              key: 'malware',
              type: 'malware',
              props: { description: 'Second alert.' },
            },
          ],
        },
      ]),
  })
  const result = (await client.check([purl])).get(purl)
  assert.equal(result?.status, 'alerts_found')
  assert.deepEqual(
    result?.findings.map(finding => finding.description),
    ['First alert.', 'Second alert.'],
  )
})

test('scanner preserves PURL error and warning policy levels', async () => {
  const packages = [
    { name: 'blocked-pkg', version: '1.0.0' },
    { name: 'warned-pkg', version: '2.0.0' },
  ]
  const [blockedPurl, warnedPurl] = packages.map(pkg =>
    npmPackagePurl(pkg.name, pkg.version),
  )
  const client = createPurlMalwareClient({
    cache: false,
    fetch: async () =>
      response([
        {
          inputPurl: blockedPurl,
          type: 'npm',
          alerts: [
            {
              action: 'error',
              type: 'malware',
              key: 'malware',
              props: { description: 'Known malware.' },
            },
          ],
        },
        {
          inputPurl: warnedPurl,
          type: 'npm',
          alerts: [
            {
              action: 'warn',
              type: 'installScripts',
              key: 'install_script',
              severity: 'middle',
              props: { description: 'Runs an install script.' },
              fix: { description: 'Review the install script.' },
            },
            { action: 'ignore', type: 'unmaintained', key: 'old_package' },
          ],
        },
      ]),
  })
  const advisories = await createSecurityScanner({ client }).scan({ packages })
  assert.deepEqual(
    advisories.map(advisory => advisory.level),
    ['fatal', 'warn'],
  )
  assert.match(advisories[0]?.description, /Known malware/u)
  assert.match(advisories[1]?.description, /Fix: Review the install script/u)
})

test('client rejects oversized API bodies before parsing', async () => {
  const client = createPurlMalwareClient({
    cache: false,
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': '2000001' }),
      text: async () => '',
    }),
  })
  await assert.rejects(client.check(['pkg:npm/pkg@1.0.0']), /2 MB limit/u)
})

test('bun and aube security scanners re-export the shared scanner instance', () => {
  assert.equal(bunScanner, coreScanner)
  assert.equal(aubeScanner, coreScanner)
  assert.equal(coreScanner.version, '1')
  assert.equal(typeof coreScanner.scan, 'function')
})

test('cacheFilePath, mergePurlResult, responseReason, and advisoryForPurlResult handle all variants', () => {
  assert.match(cacheFilePath(), /purl-cache-v1\.json$/u)
  assert.equal(
    cacheFilePath({ LOCALAPPDATA: '/local' }, '/home/user'),
    path.join('/local', 'vowen', 'security-scanner', 'purl-cache-v1.json'),
  )
  assert.equal(
    cacheFilePath({}, '/home/user'),
    path.join(
      '/home/user',
      '.cache',
      'vowen',
      'security-scanner',
      'purl-cache-v1.json',
    ),
  )

  const purl = 'pkg:npm/pkg@1.0.0'
  const clean = {
    inputPurl: purl,
    findings: [],
    reasonCodes: [],
    status: 'no_known_malware',
  }
  const errOnly = { inputPurl: purl, status: 'error' }
  const unknownOnly = { inputPurl: purl, status: 'unknown' }

  assert.equal(mergePurlResult(clean, clean), clean)
  assert.deepEqual(mergePurlResult(errOnly, clean), {
    inputPurl: purl,
    reasonCodes: [],
    status: 'error',
  })
  assert.deepEqual(
    mergePurlResult(clean, {
      inputPurl: purl,
      reasonCodes: ['bad'],
      status: 'error',
    }),
    { inputPurl: purl, reasonCodes: ['bad'], status: 'error' },
  )
  assert.deepEqual(mergePurlResult(unknownOnly, clean), {
    inputPurl: purl,
    reasonCodes: [],
    status: 'unknown',
  })

  assert.equal(responseReason({ reasonCodes: [123, 'bad'] }), 'bad')
  assert.equal(responseReason({}), 'status=invalid_response')

  const notedAdvisory = advisoryForPurlResult(
    { name: 'pkg', version: '1.0.0' },
    {
      inputPurl: purl,
      status: 'alerts_found',
      findings: [
        {
          action: 'warn',
          code: 'note_code',
          description: 'Desc.',
          notes: 'Extra note.',
          type: 'supplyChain',
        },
      ],
    },
  )
  assert.equal(notedAdvisory?.level, 'warn')
  assert.match(notedAdvisory?.description ?? '', /Extra note\./u)
})

test('readLimitedBody streams chunks and rejects oversized text or stream bodies', async () => {
  assert.equal(await readLimitedBody({ text: async () => 'plain' }), 'plain')
  await assert.rejects(
    readLimitedBody({ text: async () => 'x'.repeat(2_000_001) }),
    /2 MB limit/u,
  )

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('hello '))
      controller.enqueue(new TextEncoder().encode('world'))
      controller.close()
    },
  })
  assert.equal(await readLimitedBody(new Response(stream)), 'hello world')

  let cancelled = false
  const hugeStream = {
    headers: new Headers(),
    body: {
      getReader() {
        return {
          async read() {
            return { done: false, value: new Uint8Array(2_000_001) }
          },
          async cancel() {
            cancelled = true
          },
        }
      },
    },
  }
  await assert.rejects(readLimitedBody(hugeStream), /2 MB limit/u)
  assert.equal(cancelled, true)
})

test('client handles disk cache edge cases, reload, and write failures gracefully', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vowen-disk-cache-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const cachePath = path.join(directory, 'cache.json')
  const purl = 'pkg:npm/cached@1.0.0'
  const otherPurl = 'pkg:npm/fresh@1.0.0'
  const now = 1000
  let fetchCalls = 0

  await writeFile(cachePath, 'x'.repeat(2_000_001))
  const c1 = createPurlMalwareClient({
    cachePath,
    now: () => now,
    fetch: async () => {
      fetchCalls += 1
      return response([cleanResult(purl)])
    },
  })
  assert.equal((await c1.check([purl])).get(purl)?.status, 'no_known_malware')
  assert.equal(fetchCalls, 1)

  const c2 = createPurlMalwareClient({
    cachePath,
    now: () => now,
    fetch: async () => {
      fetchCalls += 1
      return response([cleanResult(purl)])
    },
  })
  assert.equal((await c2.check([purl])).get(purl)?.status, 'no_known_malware')
  assert.equal(fetchCalls, 1)

  await writeFile(cachePath, '{not-json')
  await writeFile(cachePath, JSON.stringify({ version: 2, entries: [] }))
  const c3 = createPurlMalwareClient({
    cachePath,
    now: () => now,
    fetch: async () => {
      fetchCalls += 1
      return response([cleanResult(otherPurl)])
    },
  })
  assert.equal(
    (await c3.check([otherPurl])).get(otherPurl)?.status,
    'no_known_malware',
  )
  assert.equal(fetchCalls, 2)

  await writeFile(
    cachePath,
    JSON.stringify({
      version: 1,
      entries: [
        null,
        {
          purl,
          expiresAt: now + 5000,
          result: {
            inputPurl: 'pkg:npm/wrong@1.0.0',
            status: 'no_known_malware',
            findings: [],
            reasonCodes: [],
          },
        },
        {
          purl: otherPurl,
          expiresAt: now + 500_000,
          result: cleanResult(otherPurl),
        },
        {
          purl,
          expiresAt: now + 500_000,
          result: {
            inputPurl: purl,
            status: 'no_known_malware',
            findings: [],
            reasonCodes: [],
          },
        },
      ],
    }),
  )
  await c1.check([purl])
  assert.equal(fetchCalls, 2)

  const blockingFile = path.join(directory, 'not-a-dir')
  await writeFile(blockingFile, 'x')
  const cWriteFail = createPurlMalwareClient({
    cachePath: path.join(blockingFile, 'nested', 'cache.json'),
    fetch: async () => response([cleanResult(purl)]),
  })
  assert.equal(
    (await cWriteFail.check([purl])).get(purl)?.status,
    'no_known_malware',
  )
})

test('client validates inputs, NDJSON records, alert defaults, and concurrent rejections', async () => {
  const purl = 'pkg:npm/pkg@1.0.0'
  const baseClient = createPurlMalwareClient({
    cache: false,
    fetch: async () => response([]),
  })
  await assert.rejects(baseClient.check('bad'), TypeError)
  await assert.rejects(baseClient.check([123]), TypeError)
  assert.deepEqual(await baseClient.check([]), new Map())

  const undefinedResp = createPurlMalwareClient({
    cache: false,
    fetch: async () => undefined,
  })
  await assert.rejects(undefinedResp.check([purl]), /HTTP unknown/u)

  const unreadableResp = createPurlMalwareClient({
    cache: false,
    fetch: async () => ({
      ok: true,
      status: 200,
      text: async () => {
        throw new Error('stream failure')
      },
    }),
  })
  await assert.rejects(unreadableResp.check([purl]), /unreadable response/u)

  const invalidJson = createPurlMalwareClient({
    cache: false,
    fetch: async () => ({ ok: true, status: 200, text: async () => '\n{bad' }),
  })
  await assert.rejects(invalidJson.check([purl]), /invalid JSON/u)

  const nonObject = createPurlMalwareClient({
    cache: false,
    fetch: async () => ({ ok: true, status: 200, text: async () => '123' }),
  })
  await assert.rejects(nonObject.check([purl]), /was not an object/u)

  const badErrorRecord = createPurlMalwareClient({
    cache: false,
    fetch: async () => response([{ _type: 'purlError', value: {} }]),
  })
  await assert.rejects(badErrorRecord.check([purl]), /did not match/u)

  const malformedArtifact = createPurlMalwareClient({
    cache: false,
    fetch: async () => response([{ inputPurl: purl, alerts: 'nope' }]),
  })
  await assert.rejects(malformedArtifact.check([purl]), /was malformed/u)

  const missingResult = createPurlMalwareClient({
    cache: false,
    fetch: async () => response([]),
  })
  await assert.rejects(missingResult.check([purl]), /returned no result/u)

  const richClient = createPurlMalwareClient({
    cache: false,
    fetch: async () =>
      response([
        { _type: 'purlError', value: { inputPurl: 'pkg:npm/err@1.0.0' } },
        {
          inputPurl: 'pkg:npm/missing@1.0.0',
          type: 'npm',
          alerts: [{ type: 'notFound' }],
        },
        {
          inputPurl: 'pkg:npm/defaults@1.0.0',
          type: 'npm',
          alerts: [
            {
              action: 'warn',
              props: { notes: 'Props notes.' },
            },
            {
              action: 'error',
              type: 'malware',
              key: 'mal',
              props: { note: 'Singular note.' },
            },
          ],
        },
      ]),
  })
  const rich = await richClient.check([
    'pkg:npm/err@1.0.0',
    'pkg:npm/missing@1.0.0',
    'pkg:npm/defaults@1.0.0',
  ])
  assert.deepEqual(rich.get('pkg:npm/err@1.0.0')?.reasonCodes, [
    'lookup_failed',
  ])
  assert.deepEqual(rich.get('pkg:npm/missing@1.0.0')?.reasonCodes, [
    'package_not_found',
  ])
  assert.deepEqual(rich.get('pkg:npm/defaults@1.0.0')?.findings, [
    {
      action: 'warn',
      code: 'alert',
      description: 'security alert (unknown severity)',
      notes: 'Props notes.',
      type: 'security',
    },
    {
      action: 'error',
      code: 'mal',
      description: 'malware alert (unknown severity)',
      notes: 'Singular note.',
      type: 'malware',
    },
  ])

  let release
  const gate = new Promise(resolve => {
    release = resolve
  })
  const failingShared = createPurlMalwareClient({
    cache: false,
    fetch: async () => {
      await gate
      throw new Error('upstream down')
    },
  })
  const p1 = failingShared.check([purl])
  const p2 = failingShared.check([purl])
  release()
  await assert.rejects(p1, /upstream down/u)
  await assert.rejects(p2, /upstream down/u)

  const timedOut = createPurlMalwareClient({
    cache: false,
    timeoutMs: 5,
    fetch: async (_url, options) =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          reject(new Error('request timed out'))
        })
      }),
  })
  await assert.rejects(timedOut.check([purl]), /timed out/u)
})

test('scanner handles non-string package names and non-Error client failures', async () => {
  const scanner = createSecurityScanner({
    client: {
      check: async () => {
        throw 'network down'
      },
    },
  })
  const invalidPkg = await scanner.scan({
    packages: [{ name: 123, version: '1.0.0' }],
  })
  assert.equal(invalidPkg[0]?.package, '(unknown package)')
  assert.equal(invalidPkg[0]?.level, 'fatal')

  const nonErrorFail = await scanner.scan({
    packages: [{ name: 'good-pkg', version: '1.0.0' }],
  })
  assert.equal(nonErrorFail[0]?.level, 'fatal')
  assert.match(nonErrorFail[0]?.description ?? '', /network down/u)
})

test('mergePurlResult enforces monotonic RESULT_PRECEDENCE lattice across all status pairs', () => {
  assert.equal(Object.isFrozen(PURL_RESULT_STATUS), true)
  assert.equal(Object.isFrozen(RESULT_PRECEDENCE), true)
  assert.deepEqual(PURL_RESULT_STATUS, {
    NO_KNOWN_MALWARE: 'no_known_malware',
    ALERTS_FOUND: 'alerts_found',
    UNKNOWN: 'unknown',
    ERROR: 'error',
  })
  assert.ok(
    RESULT_PRECEDENCE[PURL_RESULT_STATUS.NO_KNOWN_MALWARE] <
      RESULT_PRECEDENCE[PURL_RESULT_STATUS.ALERTS_FOUND] &&
      RESULT_PRECEDENCE[PURL_RESULT_STATUS.ALERTS_FOUND] <
        RESULT_PRECEDENCE[PURL_RESULT_STATUS.UNKNOWN] &&
      RESULT_PRECEDENCE[PURL_RESULT_STATUS.UNKNOWN] <
        RESULT_PRECEDENCE[PURL_RESULT_STATUS.ERROR],
  )

  const purl = 'pkg:npm/lattice@1.0.0'
  const states = {
    [PURL_RESULT_STATUS.NO_KNOWN_MALWARE]: {
      inputPurl: purl,
      findings: [],
      reasonCodes: [],
      status: PURL_RESULT_STATUS.NO_KNOWN_MALWARE,
    },
    [PURL_RESULT_STATUS.ALERTS_FOUND]: {
      inputPurl: purl,
      findings: [
        {
          action: 'error',
          code: 'malware',
          description: 'Bad.',
          type: 'malware',
        },
      ],
      status: PURL_RESULT_STATUS.ALERTS_FOUND,
    },
    [PURL_RESULT_STATUS.UNKNOWN]: {
      inputPurl: purl,
      reasonCodes: ['coverage_incomplete'],
      status: PURL_RESULT_STATUS.UNKNOWN,
    },
    [PURL_RESULT_STATUS.ERROR]: {
      inputPurl: purl,
      reasonCodes: ['lookup_failed'],
      status: PURL_RESULT_STATUS.ERROR,
    },
  }

  for (const prevStatus of Object.values(PURL_RESULT_STATUS)) {
    for (const nextStatus of Object.values(PURL_RESULT_STATUS)) {
      const merged = mergePurlResult(states[prevStatus], states[nextStatus])
      const expectedStatus =
        RESULT_PRECEDENCE[prevStatus] >= RESULT_PRECEDENCE[nextStatus]
          ? prevStatus
          : nextStatus
      assert.equal(merged?.status, expectedStatus)
    }
  }

  const emptyAlert = {
    inputPurl: purl,
    findings: [],
    status: PURL_RESULT_STATUS.ALERTS_FOUND,
  }
  assert.equal(
    mergePurlResult(emptyAlert, states[PURL_RESULT_STATUS.NO_KNOWN_MALWARE]),
    states[PURL_RESULT_STATUS.NO_KNOWN_MALWARE],
  )
  assert.equal(
    mergePurlResult(
      { inputPurl: purl, status: 'unrecognized' },
      states[PURL_RESULT_STATUS.NO_KNOWN_MALWARE],
    ),
    states[PURL_RESULT_STATUS.NO_KNOWN_MALWARE],
  )
})

function testWasmFilterBytes() {
  // Exports: memory (1 page), get_input_ptr() -> 0,
  // check_purl(ptr, len) -> 3 (POSSIBLE_MATCH) if byte[0] == 'p' else 2 (NO_FILTER_MATCH)
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x0b, 0x02, 0x60,
    0x00, 0x01, 0x7f, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f, 0x03, 0x03, 0x02,
    0x00, 0x01, 0x05, 0x03, 0x01, 0x00, 0x01, 0x07, 0x27, 0x03, 0x06, 0x6d,
    0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00, 0x0d, 0x67, 0x65, 0x74, 0x5f,
    0x69, 0x6e, 0x70, 0x75, 0x74, 0x5f, 0x70, 0x74, 0x72, 0x00, 0x00, 0x0a,
    0x63, 0x68, 0x65, 0x63, 0x6b, 0x5f, 0x70, 0x75, 0x72, 0x6c, 0x00, 0x01,
    0x0a, 0x1a, 0x02, 0x04, 0x00, 0x41, 0x00, 0x0b, 0x13, 0x00, 0x20, 0x00,
    0x2d, 0x00, 0x00, 0x41, 0xf0, 0x00, 0x46, 0x04, 0x7f, 0x41, 0x03, 0x05,
    0x41, 0x02, 0x0b, 0x0b,
  ])
}

test('loadWasmMalwareFilter validates exports, inputs, and check_purl results', async () => {
  const filter = await loadWasmMalwareFilter(testWasmFilterBytes())
  assert.equal(filter.checkPurl(''), FILTER_RESULT.INVALID_INPUT)
  assert.equal(filter.checkPurl('x'.repeat(5000)), FILTER_RESULT.INVALID_INPUT)
  assert.equal(
    filter.checkPurl('pkg:npm/lodash@4.17.21'),
    FILTER_RESULT.POSSIBLE_MATCH,
  )
  assert.equal(
    filter.checkPurl('xkg:npm/lodash@4.17.21'),
    FILTER_RESULT.NO_FILTER_MATCH,
  )

  const minimalNoExports = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  ])
  await assert.rejects(
    () => loadWasmMalwareFilter(minimalNoExports),
    /Invalid WASM malware filter exports/,
  )
})

test('createPurlMalwareClient prefilters with WASM filter, caches 304, and falls back on errors', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vowen-wasm-filter-'))
  try {
    const wasm = testWasmFilterBytes()
    const sha = createHash('sha256').update(wasm).digest('hex')
    let filterCalls = 0
    let batchCalls = 0

    const client = createPurlMalwareClient({
      cachePath: path.join(dir, 'purl-cache.json'),
      filterCacheDir: dir,
      filterUrl: PURL_MALWARE_FILTER_URL,
      fetch: async (url, init) => {
        if (url === PURL_MALWARE_FILTER_URL) {
          filterCalls += 1
          if (init?.headers?.['If-None-Match'] === '"v1"') {
            return new Response(null, { status: 304 })
          }
          return new Response(wasm, {
            status: 200,
            headers: {
              etag: '"v1"',
              'x-filter-sha256': sha,
              'x-filter-expires-at': String(
                Math.floor(Date.now() / 1000) + 3600,
              ),
            },
          })
        }
        batchCalls += 1
        return new Response(
          `${JSON.stringify(cleanResult('pkg:npm/evil@1.0.0'))}\n`,
          { status: 200 },
        )
      },
    })

    // First call fetches WASM filter (200) and escalates pkg:npm/evil@1.0.0 (starts with 'p' -> POSSIBLE_MATCH)
    const r1 = await client.check(['pkg:npm/evil@1.0.0'])
    assert.equal(
      r1.get('pkg:npm/evil@1.0.0')?.status,
      PURL_RESULT_STATUS.NO_KNOWN_MALWARE,
    )
    assert.equal(filterCalls, 1)
    assert.equal(batchCalls, 1)

    // Non-'p' PURL returns NO_FILTER_MATCH and short-circuits without /batch
    const r2 = await client.check(['xkg:npm/clean@1.0.0'])
    assert.equal(
      r2.get('xkg:npm/clean@1.0.0')?.status,
      PURL_RESULT_STATUS.NO_KNOWN_MALWARE,
    )
    assert.equal(filterCalls, 1)
    assert.equal(batchCalls, 1)

    // New client with cached etag hits 304 Not Modified
    const client304 = createPurlMalwareClient({
      cachePath: path.join(dir, 'purl-cache-2.json'),
      filterCacheDir: dir,
      filterUrl: PURL_MALWARE_FILTER_URL,
      fetch: async (url, init) => {
        if (url === PURL_MALWARE_FILTER_URL) {
          assert.equal(init?.headers?.['If-None-Match'], '"v1"')
          return new Response(null, { status: 304 })
        }
        return new Response(
          `${JSON.stringify(cleanResult('pkg:npm/other@1.0.0'))}\n`,
          { status: 200 },
        )
      },
    })
    const r3 = await client304.check(['xkg:npm/fast@1.0.0'])
    assert.equal(
      r3.get('xkg:npm/fast@1.0.0')?.status,
      PURL_RESULT_STATUS.NO_KNOWN_MALWARE,
    )

    // Digest mismatch falls back cleanly to /batch
    const clientBadSha = createPurlMalwareClient({
      cache: false,
      filterUrl: PURL_MALWARE_FILTER_URL,
      fetch: async url => {
        if (url === PURL_MALWARE_FILTER_URL) {
          return new Response(wasm, {
            status: 200,
            headers: { 'x-filter-sha256': '0000' },
          })
        }
        return new Response(
          `${JSON.stringify(cleanResult('xkg:npm/fallback@1.0.0'))}\n`,
          { status: 200 },
        )
      },
    })
    const r4 = await clientBadSha.check(['xkg:npm/fallback@1.0.0'])
    assert.equal(
      r4.get('xkg:npm/fallback@1.0.0')?.status,
      PURL_RESULT_STATUS.NO_KNOWN_MALWARE,
    )

    // Non-OK HTTP status and oversized payload fall back cleanly to /batch
    for (const badFilterResp of [
      () => new Response(null, { status: 500 }),
      () => new Response(new Uint8Array(1024 * 1024 + 1), { status: 200 }),
    ]) {
      const clientFallback = createPurlMalwareClient({
        cache: false,
        filterUrl: PURL_MALWARE_FILTER_URL,
        fetch: async url => {
          if (url === PURL_MALWARE_FILTER_URL) {
            return badFilterResp()
          }
          return new Response(
            `${JSON.stringify(cleanResult('xkg:npm/fallback@1.0.0'))}\n`,
            { status: 200 },
          )
        },
      })
      const rFallback = await clientFallback.check(['xkg:npm/fallback@1.0.0'])
      assert.equal(
        rFallback.get('xkg:npm/fallback@1.0.0')?.status,
        PURL_RESULT_STATUS.NO_KNOWN_MALWARE,
      )
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
