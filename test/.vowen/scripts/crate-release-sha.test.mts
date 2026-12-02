import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/crate-release-sha.mts', import.meta.url),
)

const MOCK_HTTPS_KEY = Symbol.for('vowen.test.mockHttpsRequest')

interface MockIncomingMessage extends EventEmitter {
  headers: { location?: string }
  resume: () => void
  statusCode?: number | undefined
}

interface MockClientRequest extends EventEmitter {
  end: () => void
}

type MockRequestHandler = (
  url: URL,
  options: { headers?: Record<string, string> },
  callback: (response: MockIncomingMessage) => void,
) => MockClientRequest

const mockState = globalThis as Record<symbol, MockRequestHandler | undefined>

const httpsHook = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:node-https') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function request(...args) {
  const fn = globalThis[Symbol.for('vowen.test.mockHttpsRequest')]
  if (!fn) {
    throw new Error('Unexpected real https.request call in test')
  }
  return fn(...args)
}
`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === 'node:https' &&
      context.parentURL?.endsWith('/crate-release-sha.mts')
    ) {
      return { shortCircuit: true, url: 'mock:node-https' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  cargoVcsInfoFromTar,
  crateReleaseInfo,
  main,
  newestPublishedVersion,
  parseCli,
  resolveCrateReleaseSha,
} = await import('../../../.vowen/scripts/crate-release-sha.mts')

test.after(() => {
  delete mockState[MOCK_HTTPS_KEY]
  httpsHook.deregister()
})

const VALID_SHA = 'A'.repeat(40)
const VALID_SHA_LOWER = VALID_SHA.toLowerCase()

interface TarEntrySpec {
  content: Uint8Array | string
  name: string
  prefix?: string | undefined
  rawSize?: string | undefined
}

function makeTarBlock(entries: TarEntrySpec[]): Uint8Array {
  const blocks: Uint8Array[] = []
  for (const entry of entries) {
    const header = new Uint8Array(512)
    const data =
      typeof entry.content === 'string'
        ? Buffer.from(entry.content, 'utf8')
        : entry.content
    header.set(Buffer.from(entry.name, 'utf8').subarray(0, 100), 0)
    if (entry.prefix) {
      header.set(Buffer.from(entry.prefix, 'utf8').subarray(0, 155), 345)
    }
    const sizeText = entry.rawSize ?? data.length.toString(8).padStart(11, '0')
    header.set(Buffer.from(sizeText, 'utf8').subarray(0, 12), 124)
    blocks.push(header)
    if (data.length > 0) {
      const paddedLen = Math.ceil(data.length / 512) * 512
      const padded = new Uint8Array(paddedLen)
      padded.set(data, 0)
      blocks.push(padded)
    }
  }
  blocks.push(new Uint8Array(512))
  return Buffer.concat(blocks)
}

function createMockResponse(
  statusCode: number | undefined,
  options: {
    chunks?: Uint8Array[]
    error?: Error
    location?: string
  } = {},
): MockIncomingMessage {
  const res = new EventEmitter() as MockIncomingMessage
  res.statusCode = statusCode
  res.headers = options.location ? { location: options.location } : {}
  res.resume = () => {}
  queueMicrotask(() => {
    if (options.error) {
      res.emit('error', options.error)
      return
    }
    for (const chunk of options.chunks ?? []) {
      res.emit('data', chunk)
    }
    res.emit('end')
  })
  return res
}

function setMockRequests(
  handler: (
    url: URL,
    options: { headers?: Record<string, string> },
  ) => { reqError?: Error; response?: MockIncomingMessage },
): void {
  mockState[MOCK_HTTPS_KEY] = (url, options, callback) => {
    const req = new EventEmitter() as MockClientRequest
    req.end = () => {
      const outcome = handler(url, options)
      if (outcome.reqError) {
        queueMicrotask(() => req.emit('error', outcome.reqError))
        return
      }
      if (outcome.response) {
        callback(outcome.response)
      }
    }
    return req
  }
}

test('cargoVcsInfoFromTar parses root, prefixed, full-length header fields, and optional metadata', () => {
  const tar1 = makeTarBlock([
    { content: '', name: 'empty.txt' },
    { content: 'hello', name: 'readme.md' },
    {
      content: JSON.stringify({
        git: { dirty: true, sha1: VALID_SHA },
        path_in_vcs: 'crates/demo',
      }),
      name: '.cargo_vcs_info.json',
      prefix: 'demo-1.0.0',
    },
  ])
  assert.deepEqual(cargoVcsInfoFromTar(tar1), {
    dirty: true,
    pathInVcs: 'crates/demo',
    sha: VALID_SHA_LOWER,
  })

  // Test root `.cargo_vcs_info.json` and 12-byte non-null-terminated size field
  const rootTar = makeTarBlock([
    {
      content: JSON.stringify({
        git: { dirty: 'yes', sha1: VALID_SHA_LOWER },
        path_in_vcs: 42,
      }),
      name: '.cargo_vcs_info.json',
      rawSize: JSON.stringify({
        git: { dirty: 'yes', sha1: VALID_SHA_LOWER },
        path_in_vcs: 42,
      })
        .length.toString(8)
        .padStart(12, '0'),
    },
  ])
  assert.deepEqual(cargoVcsInfoFromTar(rootTar), {
    dirty: undefined,
    pathInVcs: undefined,
    sha: VALID_SHA_LOWER,
  })
})

test('cargoVcsInfoFromTar rejects malformed headers, truncated entries, missing file, and invalid JSON', () => {
  const emptyTar = new Uint8Array(512)
  assert.throws(
    () => cargoVcsInfoFromTar(emptyTar),
    /the archive has no `\.cargo_vcs_info\.json`/,
  )

  const badSizeTar = makeTarBlock([
    { content: 'abc', name: 'a.txt', rawSize: 'not-octal' },
  ])
  assert.throws(() => cargoVcsInfoFromTar(badSizeTar), /invalid tar size field/)

  const truncatedHeader = new Uint8Array(512)
  truncatedHeader.set(Buffer.from('demo/file.txt', 'utf8'), 0)
  truncatedHeader.set(Buffer.from('00000001000', 'utf8'), 124)
  assert.throws(
    () => cargoVcsInfoFromTar(truncatedHeader),
    /exceeds the archive/,
  )

  for (const payload of [
    '[]',
    '{}',
    JSON.stringify({ git: [] }),
    JSON.stringify({ git: { sha1: 'short' } }),
  ]) {
    const badJsonTar = makeTarBlock([
      { content: payload, name: '.cargo_vcs_info.json' },
    ])
    assert.throws(() => cargoVcsInfoFromTar(badJsonTar))
  }
})

test('newestPublishedVersion picks the newest non-yanked valid release and rejects invalid payloads', () => {
  assert.throws(() => newestPublishedVersion(null), /has no `versions` array/)
  assert.throws(
    () => newestPublishedVersion({ versions: 'nope' }),
    /has no `versions` array/,
  )
  assert.throws(
    () =>
      newestPublishedVersion({
        versions: [
          null,
          { created_at: '2026-01-01T00:00:00Z', num: '1.0.0', yanked: true },
          { created_at: '2026-01-01T00:00:00Z', num: 123 },
          { created_at: 123, num: '1.0.1' },
          { created_at: 'not-a-date', num: '1.0.2' },
        ],
      }),
    /no non-yanked release/,
  )

  assert.equal(
    newestPublishedVersion({
      versions: [
        { created_at: '2026-02-01T00:00:00Z', num: '1.1.0', yanked: false },
        { created_at: '2026-03-01T00:00:00Z', num: '1.2.0', yanked: false },
        { created_at: '2026-01-01T00:00:00Z', num: '1.0.0', yanked: false },
      ],
    }),
    '1.2.0',
  )
})

test('parseCli parses crate, --version, --json, and rejects invalid arguments', () => {
  assert.deepEqual(parseCli(['serde']), {
    crate: 'serde',
    json: false,
    version: undefined,
  })
  assert.deepEqual(parseCli(['--json', 'serde', '--version', '1.0.0']), {
    crate: 'serde',
    json: true,
    version: '1.0.0',
  })

  assert.throws(() => parseCli([]), /no crate name was provided/)
  assert.throws(() => parseCli(['serde', '--version']), /requires a value/)
  assert.throws(() => parseCli(['serde', '--version', '']), /requires a value/)
  assert.throws(() => parseCli(['--bogus', 'serde']), /unknown option/)
  assert.throws(() => parseCli(['serde', 'tokio']), /unexpected argument/)
})

test('crateReleaseInfo and resolveCrateReleaseSha handle downloads, redirects, and errors', async () => {
  const archiveBytes = gzipSync(
    makeTarBlock([
      {
        content: JSON.stringify({ git: { dirty: false, sha1: VALID_SHA } }),
        name: '.cargo_vcs_info.json',
        prefix: 'demo-2.0.0',
      },
    ]),
  )

  let redirectHops = 0
  setMockRequests(url => {
    if (url.pathname === '/api/v1/crates/demo') {
      return {
        response: createMockResponse(200, {
          chunks: [
            Buffer.from('{"versions":[{"num":"2.0.0",'),
            Buffer.from(
              '"created_at":"2026-05-01T00:00:00Z","yanked":false}]}',
            ),
          ],
        }),
      }
    }
    if (url.pathname === '/api/v1/crates/demo/2.0.0/download') {
      redirectHops += 1
      return {
        response: createMockResponse(302, {
          location: 'https://static.crates.io/crates/demo/demo-2.0.0.crate',
        }),
      }
    }
    if (url.hostname === 'static.crates.io') {
      return {
        response: createMockResponse(200, {
          chunks: [archiveBytes.subarray(0, 10), archiveBytes.subarray(10)],
        }),
      }
    }
    return { response: createMockResponse(404) }
  })

  const info = await crateReleaseInfo({ crate: 'demo', json: false })
  assert.equal(redirectHops, 1)
  assert.deepEqual(info, {
    crate: 'demo',
    dirty: false,
    pathInVcs: undefined,
    sha: VALID_SHA_LOWER,
    version: '2.0.0',
  })

  const explicit = await resolveCrateReleaseSha('demo', { version: '2.0.0' })
  assert.equal(explicit?.sha, VALID_SHA_LOWER)

  // Too many redirects
  setMockRequests(() => ({
    response: createMockResponse(302, { location: 'https://crates.io/loop' }),
  }))
  await assert.rejects(
    () => crateReleaseInfo({ crate: 'demo', json: false, version: '1.0.0' }),
    /too many redirects/,
  )

  // Non-2xx / undefined statusCode
  setMockRequests(() => ({
    response: createMockResponse(undefined),
  }))
  await assert.rejects(
    () => crateReleaseInfo({ crate: 'demo', json: false, version: '1.0.0' }),
    /HTTP 0/,
  )

  // Response stream error
  setMockRequests(() => ({
    response: createMockResponse(200, { error: new Error('stream aborted') }),
  }))
  await assert.rejects(
    () => crateReleaseInfo({ crate: 'demo', json: false, version: '1.0.0' }),
    /stream aborted/,
  )

  // Request error -> resolveCrateReleaseSha returns undefined
  setMockRequests(() => ({
    reqError: new Error('connect ECONNREFUSED'),
  }))
  assert.equal(
    await resolveCrateReleaseSha('demo', { version: '1.0.0' }),
    undefined,
  )
})

test('main prints SHA, JSON, or diagnostic error with exitCode 1', async t => {
  const origArgv = process.argv
  const origExitCode = process.exitCode
  const stdoutChunks: string[] = []
  const stderrChunks: string[] = []

  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    stdoutChunks.push(String(chunk))
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderrChunks.push(String(chunk))
    return true
  })
  t.after(() => {
    process.argv = origArgv
    process.exitCode = origExitCode
  })

  const archiveBytes = gzipSync(
    makeTarBlock([
      {
        content: JSON.stringify({ git: { sha1: VALID_SHA } }),
        name: '.cargo_vcs_info.json',
      },
    ]),
  )
  setMockRequests(() => ({
    response: createMockResponse(200, { chunks: [archiveBytes] }),
  }))

  process.argv = ['node', 'crate-release-sha.mts', 'demo', '--version', '1.0.0']
  await main()
  assert.equal(stdoutChunks.join(''), `${VALID_SHA_LOWER}\n`)

  stdoutChunks.length = 0
  process.argv = [
    'node',
    'crate-release-sha.mts',
    'demo',
    '--version',
    '1.0.0',
    '--json',
  ]
  await main()
  const parsed = JSON.parse(stdoutChunks.join('')) as {
    crate: string
    sha: string
    version: string
  }
  assert.equal(parsed.crate, 'demo')
  assert.equal(parsed.sha, VALID_SHA_LOWER)
  assert.equal(parsed.version, '1.0.0')

  process.argv = ['node', 'crate-release-sha.mts']
  await main()
  assert.equal(process.exitCode, 1)
  assert.match(
    stderrChunks.join(''),
    /could not resolve the published source commit/,
  )
})

test('CLI supports --describe and --help via subprocess', () => {
  const describeResult = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe'],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(
    describeResult.stdout,
    /prints the git commit Cargo recorded in a published crates\.io archive/,
  )

  const helpResult = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpResult.status, 0, helpResult.stderr)
  assert.match(
    helpResult.stdout,
    /Usage: node \.vowen\/scripts\/crate-release-sha\.mts/,
  )
})
