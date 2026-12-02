import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  fetchToolResponse,
  parseIntegrity,
  readToolArchive,
  toolCacheDirectory,
  toolDownloadHeaders,
  toolIntegrityMatches,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/install-tool.mts'

const installToolPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/install-tool.mts',
    import.meta.url,
  ),
)

function sriFor(
  algo: 'sha256' | 'sha384' | 'sha512',
  data: string | Uint8Array,
): string {
  const digest = crypto.createHash(algo).update(data).digest('base64')
  return `${algo}-${digest}`
}

function hexFor(
  algo: 'sha256' | 'sha384' | 'sha512',
  data: string | Uint8Array,
): string {
  return crypto.createHash(algo).update(data).digest('hex')
}

function nullProto<T extends object>(obj: T): T {
  return Object.assign(Object.create(null) as T, obj)
}

test('parseIntegrity parses SRI base64, algo-hex, bare 64-hex, and rejects invalid formats', () => {
  const payload = 'hello-vowen'
  for (const algo of ['sha256', 'sha384', 'sha512'] as const) {
    const b64 = crypto.createHash(algo).update(payload).digest('base64')
    const hex = hexFor(algo, payload)
    assert.deepEqual(
      parseIntegrity(`${algo}-${b64}`),
      nullProto({ algo, expected: b64 }),
    )
    assert.deepEqual(
      parseIntegrity(`${algo}-${hex}`),
      nullProto({ algo, expected: b64 }),
    )
  }

  const bareHex = hexFor('sha256', payload)
  const sha256B64 = crypto.createHash('sha256').update(payload).digest('base64')
  assert.deepEqual(
    parseIntegrity(bareHex),
    nullProto({ algo: 'sha256', expected: sha256B64 }),
  )

  assert.throws(
    () => parseIntegrity('md5-deadbeef'),
    /unrecognized integrity format: md5-deadbeef/,
  )
})

test('toolDownloadHeaders, toolCacheDirectory, and toolIntegrityMatches behave deterministically', () => {
  assert.deepEqual(
    toolDownloadHeaders('https://api.github.com/repos/a/b/releases', 'tok'),
    { Authorization: 'Bearer tok' },
  )
  assert.deepEqual(
    toolDownloadHeaders(
      'https://github.com/a/b/releases/download/v1/t.tgz',
      'tok',
    ),
    { Authorization: 'Bearer tok' },
  )
  assert.deepEqual(
    toolDownloadHeaders('https://example.com/tool.tgz', 'tok'),
    {},
  )
  assert.deepEqual(
    toolDownloadHeaders('https://github.com/a/b/releases', undefined),
    {},
  )

  const dirA = toolCacheDirectory({
    root: '/tmp/cache',
    url: 'https://example.com/a.tgz',
    integrity: 'sha256-abc=',
  })
  const dirB = toolCacheDirectory({
    root: '/tmp/cache',
    url: 'https://example.com/b.tgz',
    integrity: 'sha256-abc=',
  })
  assert.equal(path.dirname(dirA), '/tmp/cache')
  assert.notEqual(dirA, dirB)

  const bytes = new TextEncoder().encode('archive-bytes')
  const b64 = crypto.createHash('sha256').update(bytes).digest('base64')
  assert.equal(
    toolIntegrityMatches(bytes, { algo: 'sha256', expected: b64 }),
    true,
  )
  assert.equal(
    toolIntegrityMatches(bytes, {
      algo: 'sha256',
      expected: b64.replace(/=+$/, ''),
    }),
    true,
  )
  assert.equal(
    toolIntegrityMatches(bytes, { algo: 'sha256', expected: 'wrong' }),
    false,
  )
})

test('readToolArchive and fetchToolResponse handle cache hits/misses, retries, and errors without network', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-install-tool-unit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
  })

  globalThis.setTimeout = ((fn: (...args: unknown[]) => void) => {
    fn()
    return 0 as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout

  const payload = new TextEncoder().encode('cached-payload')
  const b64 = crypto.createHash('sha256').update(payload).digest('base64')
  const cacheHitPath = path.join(dir, 'hit.bin')
  writeFileSync(cacheHitPath, payload)

  let fetchCalls = 0
  globalThis.fetch = (async () => {
    fetchCalls += 1
    return new Response('downloaded-payload', { status: 200 })
  }) as typeof fetch

  const cached = await readToolArchive({
    url: 'https://example.com/tool.bin',
    headers: {},
    algo: 'sha256',
    expected: b64,
    cachePath: cacheHitPath,
  })
  assert.deepEqual(new Uint8Array(cached), payload)
  assert.equal(fetchCalls, 0)

  const staleCachePath = path.join(dir, 'stale.bin')
  writeFileSync(staleCachePath, 'stale-data')
  const redownloaded = await readToolArchive({
    url: 'https://example.com/tool.bin',
    headers: {},
    algo: 'sha256',
    expected: b64,
    cachePath: staleCachePath,
  })
  assert.equal(new TextDecoder().decode(redownloaded), 'downloaded-payload')
  assert.equal(fetchCalls, 1)

  const missingCacheBytes = await readToolArchive({
    url: 'https://example.com/tool.bin',
    headers: {},
    algo: 'sha256',
    expected: b64,
    cachePath: path.join(dir, 'missing.bin'),
  })
  assert.equal(
    new TextDecoder().decode(missingCacheBytes),
    'downloaded-payload',
  )

  const noCacheBytes = await readToolArchive({
    url: 'https://example.com/tool.bin',
    headers: {},
    algo: 'sha256',
    expected: b64,
    cachePath: undefined,
  })
  assert.equal(new TextDecoder().decode(noCacheBytes), 'downloaded-payload')

  const dirCachePath = path.join(dir, 'cache-dir')
  mkdirSync(dirCachePath)
  await assert.rejects(
    () =>
      readToolArchive({
        url: 'https://example.com/tool.bin',
        headers: {},
        algo: 'sha256',
        expected: b64,
        cachePath: dirCachePath,
      }),
    (err: NodeJS.ErrnoException) => err.code === 'EISDIR',
  )

  let attempt = 0
  globalThis.fetch = (async () => {
    attempt += 1
    if (attempt === 1) {
      return {
        status: 503,
        ok: false,
        statusText: 'Service Unavailable',
        body: { cancel: async () => undefined },
      } as unknown as Response
    }
    if (attempt === 2) {
      const err = new Error('reset') as Error & { cause?: { code?: string } }
      err.cause = { code: 'ECONNRESET' }
      throw err
    }
    return new Response('ok-after-retry', { status: 200 })
  }) as typeof fetch

  const res = await fetchToolResponse('https://example.com/ok', {})
  assert.equal(await res.text(), 'ok-after-retry')
  assert.equal(attempt, 3)

  attempt = 0
  globalThis.fetch = (async () => {
    attempt += 1
    return new Response('still failing', {
      status: 502,
      statusText: 'Bad Gateway',
    })
  }) as typeof fetch
  await assert.rejects(
    () =>
      readToolArchive({
        url: 'https://example.com/502.tgz',
        headers: {},
        algo: 'sha256',
        expected: b64,
        cachePath: undefined,
      }),
    /Tool download failed at https:\/\/example\.com\/502\.tgz: saw HTTP 502 Bad Gateway/,
  )
  assert.equal(attempt, 3)

  attempt = 0
  globalThis.fetch = (async () => {
    attempt += 1
    return new Response('missing', { status: 404, statusText: 'Not Found' })
  }) as typeof fetch
  await assert.rejects(
    () =>
      readToolArchive({
        url: 'https://example.com/404.tgz',
        headers: {},
        algo: 'sha256',
        expected: b64,
        cachePath: undefined,
      }),
    /saw HTTP 404 Not Found/,
  )
  assert.equal(attempt, 1)

  attempt = 0
  globalThis.fetch = (async () => {
    attempt += 1
    const timeoutErr = new Error('timed out')
    timeoutErr.name = 'TimeoutError'
    throw timeoutErr
  }) as typeof fetch
  await assert.rejects(
    () => fetchToolResponse('https://example.com/timeout', {}),
    /timed out/,
  )
  assert.equal(attempt, 3)

  attempt = 0
  globalThis.fetch = (async () => {
    attempt += 1
    const err = new Error('wrapper') as Error & { cause?: Error }
    const inner = new Error('cause timeout')
    inner.name = 'TimeoutError'
    err.cause = inner
    throw err
  }) as typeof fetch
  await assert.rejects(
    () => fetchToolResponse('https://example.com/cause-timeout', {}),
    /wrapper/,
  )
  assert.equal(attempt, 3)

  attempt = 0
  globalThis.fetch = (async () => {
    attempt += 1
    throw new Error('fatal-non-retryable')
  }) as typeof fetch
  await assert.rejects(
    () => fetchToolResponse('https://example.com/fatal', {}),
    /fatal-non-retryable/,
  )
  assert.equal(attempt, 1)
})

test('CLI pipeline handles --directory, archives, bare binaries, cache, atomic, provenance, and failures', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-install-tool-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'cli-preload.mjs')
  const spawnLogPath = path.join(dir, 'spawn-log.jsonl')
  writeFileSync(
    preloadPath,
    `import { appendFileSync, chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'

if (process.env.MOCK_WIN32 === '1') {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
}

globalThis.fetch = async (url) => {
  const u = String(url)
  if (u === 'https://example.com/checksums.txt') {
    const body = process.env.MOCK_PROVENANCE_BODY || ''
    return new Response(body, { status: 200 })
  }
  if (u === 'https://example.com/fail-404.bin') {
    return new Response('missing', { status: 404, statusText: 'Not Found' })
  }
  const content = process.env.MOCK_ASSET_BODY || 'tool-bytes'
  return new Response(content, { status: 200 })
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === 'node:child_process' &&
      context.parentURL?.includes('/_shared/install-tool.mjs')
    ) {
      return { shortCircuit: true, url: 'mock:install-tool-child-process' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:install-tool-child-process') {
      return {
        shortCircuit: true,
        format: 'module',
        source: \`import { appendFileSync, chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
export function spawnSync(cmd, args, opts) {
  appendFileSync(${JSON.stringify(spawnLogPath)}, JSON.stringify({ cmd, args, cwd: opts?.cwd, archiveEnv: opts?.env?.VOWEN_TOOL_ARCHIVE, destEnv: opts?.env?.VOWEN_TOOL_DESTINATION }) + '\\\\n')
  const status = Number(process.env.MOCK_EXTRACT_STATUS ?? '0')
  if (status === 0 && process.env.MOCK_WRITE_EXE) {
    const exePath = path.join(opts.cwd, process.env.MOCK_WRITE_EXE)
    mkdirSync(path.dirname(exePath), { recursive: true })
    writeFileSync(exePath, '#!/bin/sh\\\\n')
    chmodSync(exePath, 0o755)
  }
  return { status }
}\`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const preloadUrl = pathToFileURL(preloadPath).href
  const runCli = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(
      process.execPath,
      ['--import', preloadUrl, installToolPath, ...args],
      {
        encoding: 'utf8',
        env: { ...process.env, ...env },
      },
    )

  const payload = 'tarball-bytes'
  const payloadSri = sriFor('sha256', payload)
  const payloadHex = hexFor('sha256', payload)

  // 1. --directory success and error
  const dirOk = runCli([
    '--directory',
    '/tmp/root',
    'https://example.com/a.tgz',
    payloadSri,
  ])
  assert.equal(dirOk.status, 0, dirOk.stderr)
  assert.equal(
    dirOk.stdout.trim(),
    toolCacheDirectory({
      root: '/tmp/root',
      url: 'https://example.com/a.tgz',
      integrity: payloadSri,
    }),
  )

  const dirBad = runCli(['--directory', '/tmp/root'])
  assert.notEqual(dirBad.status, 0)

  // 2. Missing positional arguments
  const usageRes = runCli(['https://example.com/only-url'])
  assert.equal(usageRes.status, 1)
  assert.match(usageRes.stderr, /usage: install-tool\.mjs/)

  // 3. Invalid --atomic flag value
  const badAtomic1 = runCli([
    'https://example.com/tool.tgz',
    payloadSri,
    path.join(dir, 'bad-atomic-1'),
    '--atomic',
  ])
  assert.notEqual(badAtomic1.status, 0)
  assert.match(
    badAtomic1.stderr,
    /Atomic installation needs an executable path/,
  )

  const badAtomic2 = runCli([
    'https://example.com/tool.tgz',
    payloadSri,
    path.join(dir, 'bad-atomic-2'),
    '--atomic',
    '--cache',
  ])
  assert.notEqual(badAtomic2.status, 0)
  assert.match(
    badAtomic2.stderr,
    /Atomic installation needs an executable path/,
  )

  // 4. Bare binary without binName and with binName
  const bareDir = path.join(dir, 'bare')
  const bareRes = runCli(['https://example.com/mytool', payloadSri, bareDir], {
    MOCK_ASSET_BODY: payload,
  })
  assert.equal(bareRes.status, 0, bareRes.stderr)
  assert.equal(readFileSync(path.join(bareDir, 'mytool'), 'utf8'), payload)
  assert.equal(
    (statSync(path.join(bareDir, 'mytool')).mode & 0o111) !== 0,
    true,
  )

  const renamedDir = path.join(dir, 'renamed')
  const renamedRes = runCli(
    ['https://example.com/mytool', payloadSri, renamedDir, 'vowen-tool'],
    { MOCK_ASSET_BODY: payload },
  )
  assert.equal(renamedRes.status, 0, renamedRes.stderr)
  assert.equal(existsSync(path.join(renamedDir, 'mytool')), false)
  assert.equal(
    readFileSync(path.join(renamedDir, 'vowen-tool'), 'utf8'),
    payload,
  )

  // 5. .tar.gz with --cache + --atomic + provenance pass
  const atomicDir = path.join(dir, 'atomic-tar')
  const today = new Date().toISOString().slice(0, 10)
  const tarAtomicRes = runCli(
    [
      'https://example.com/tool.tar.gz',
      payloadSri,
      atomicDir,
      '--cache',
      '--atomic',
      'bin/tool',
      '--src',
      'https://example.com/checksums.txt',
      '--date',
      today,
    ],
    {
      MOCK_ASSET_BODY: payload,
      MOCK_PROVENANCE_BODY: `${payloadHex}  tool.tar.gz\n`,
      MOCK_WRITE_EXE: 'bin/tool',
    },
  )
  assert.equal(tarAtomicRes.status, 0, tarAtomicRes.stderr)
  assert.equal(existsSync(path.join(atomicDir, 'bin/tool')), true)
  assert.equal(existsSync(path.join(atomicDir, '.verified-archive')), true)
  assert.equal(existsSync(path.join(atomicDir, 'tool.tar.gz')), false)

  // 6. .tgz with --cache hit and custom maxAgeDays
  const cacheDir = path.join(dir, 'cache-tgz')
  const tgzFirst = runCli(
    ['https://example.com/tool.tgz', payloadSri, cacheDir, '--cache'],
    { MOCK_ASSET_BODY: payload },
  )
  assert.equal(tgzFirst.status, 0, tgzFirst.stderr)
  const tgzSecond = runCli(
    ['https://example.com/tool.tgz', payloadSri, cacheDir, '--cache'],
    { MOCK_ASSET_BODY: 'different-bytes-unused-due-to-cache' },
  )
  assert.equal(tgzSecond.status, 0, tgzSecond.stderr)

  // 7. .zip on POSIX and win32 + extraction failure
  const zipPosixDir = path.join(dir, 'zip-posix')
  const zipPosix = runCli(
    ['https://example.com/tool.zip', payloadSri, zipPosixDir],
    { MOCK_ASSET_BODY: payload },
  )
  assert.equal(zipPosix.status, 0, zipPosix.stderr)

  const zipWinDir = path.join(dir, 'zip-win')
  const zipWin = runCli(
    ['https://example.com/tool.zip', payloadSri, zipWinDir],
    { MOCK_ASSET_BODY: payload, MOCK_WIN32: '1' },
  )
  assert.equal(zipWin.status, 0, zipWin.stderr)

  const extractFailDir = path.join(dir, 'extract-fail')
  const extractFail = runCli(
    ['https://example.com/tool.tgz', payloadSri, extractFailDir],
    { MOCK_ASSET_BODY: payload, MOCK_EXTRACT_STATUS: '2' },
  )
  assert.equal(extractFail.status, 1)
  assert.match(extractFail.stderr, /extraction failed: tar exited 2/)

  const spawnRecords = readFileSync(spawnLogPath, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as { cmd: string; args: string[] })
  assert.equal(
    spawnRecords.some(r => r.cmd === 'tar'),
    true,
  )
  assert.equal(
    spawnRecords.some(r => r.cmd === 'unzip'),
    true,
  )
  assert.equal(
    spawnRecords.some(r => r.cmd === 'powershell'),
    true,
  )

  // 8. Integrity mismatch (exit 2)
  const mismatchRes = runCli(
    ['https://example.com/tool.bin', payloadSri, path.join(dir, 'mismatch')],
    { MOCK_ASSET_BODY: 'tampered-bytes' },
  )
  assert.equal(mismatchRes.status, 2)
  assert.match(mismatchRes.stderr, /integrity mismatch/)

  // 9. Provenance failure (exit 2) with strict staleness & maxAgeDays
  const provFailRes = runCli(
    [
      'https://example.com/tool.bin',
      payloadSri,
      path.join(dir, 'prov-fail'),
      '--date',
      '2020-01-01',
    ],
    {
      MOCK_ASSET_BODY: payload,
      VPG_INTEGRITY_MAX_AGE_DAYS: '30',
      VPG_INTEGRITY_STRICT: '1',
    },
  )
  assert.equal(provFailRes.status, 2)
  assert.match(provFailRes.stderr, /integrity provenance check failed/)

  // 10. Download rejection caught by installation.catch -> exit 1
  const dlErrRes = runCli([
    'https://example.com/fail-404.bin',
    payloadSri,
    path.join(dir, 'dl-err'),
  ])
  assert.equal(dlErrRes.status, 1)
  assert.match(dlErrRes.stderr, /saw HTTP 404 Not Found/)

  // 11. isMainModule false branches (no argv[1] and missing argv[1])
  const noArgvRes = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const m = await import(${JSON.stringify(pathToFileURL(installToolPath).href)}); console.log(m.parseIntegrity(${JSON.stringify(payloadSri)}).algo);`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(noArgvRes.status, 0, noArgvRes.stderr)
  assert.equal(noArgvRes.stdout, 'sha256\n')

  const missingArgvRes = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `process.argv[1] = ${JSON.stringify(path.join(dir, 'missing-entry.mjs'))}; const m = await import(${JSON.stringify(pathToFileURL(installToolPath).href)}); console.log(m.parseIntegrity(${JSON.stringify(payloadSri)}).algo);`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(missingArgvRes.status, 0, missingArgvRes.stderr)
  assert.equal(missingArgvRes.stdout, 'sha256\n')
})
