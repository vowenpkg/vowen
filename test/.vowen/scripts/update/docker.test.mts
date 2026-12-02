import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

interface MockHttpResponse {
  headers: Record<string, string | string[] | undefined>
  json: <T>() => T
  ok: boolean
  status: number
}

interface HttpCall {
  kind: 'json' | 'request'
  options: Record<string, unknown> | undefined
  url: string
}

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface DockerMockState {
  httpCalls: HttpCall[]
  httpJsonHandler: (
    url: string,
    options?: Record<string, unknown>,
  ) => Promise<unknown>
  httpRequestHandler: (
    url: string,
    options?: Record<string, unknown>,
  ) => Promise<MockHttpResponse>
  logs: LogEntry[]
  mirrorWrites: Array<{ content: string; targetPath: string }>
  scriptArgs: string[]
  setRepoRoot: (root: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.updateDockerMocks')
const INITIAL_ROOT = path.join(os.tmpdir(), 'vowen-docker-init')

const mockState: DockerMockState = {
  httpCalls: [],
  httpJsonHandler: async () => ({}),
  httpRequestHandler: async () => ({
    headers: {},
    json: () => ({}) as never,
    ok: true,
    status: 200,
  }),
  logs: [],
  mirrorWrites: [],
  scriptArgs: [],
  setRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:docker-http-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateDockerMocks')]
          export async function httpJson(url, options) {
            state.httpCalls.push({ kind: 'json', url, options })
            return state.httpJsonHandler(url, options)
          }
          export async function httpRequest(url, options) {
            state.httpCalls.push({ kind: 'request', url, options })
            return state.httpRequestHandler(url, options)
          }
        `,
      }
    }
    if (url === 'mock:docker-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateDockerMocks')]
          const loggerProxy = {
            error(message) { state.logs.push({ level: 'error', message: String(message) }) },
            fail(message) { state.logs.push({ level: 'fail', message: String(message) }) },
            info(message) { state.logs.push({ level: 'info', message: String(message) }) },
            log(message) { state.logs.push({ level: 'log', message: String(message) }) },
            success(message) { state.logs.push({ level: 'success', message: String(message) }) },
            warn(message) { state.logs.push({ level: 'warn', message: String(message) }) },
          }
          export function getScriptArgs() { return state.scriptArgs }
          export function getScriptLogger() { return loggerProxy }
        `,
      }
    }
    if (url === 'mock:docker-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateDockerMocks')]
          export let REPO_ROOT = ${JSON.stringify(INITIAL_ROOT)}
          state.setRepoRoot = nextRoot => { REPO_ROOT = nextRoot }
        `,
      }
    }
    if (url === 'mock:docker-mirror-lock') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateDockerMocks')]
          export function writeThroughMirrorLock(targetPath, content) {
            state.mirrorWrites.push({ targetPath, content })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/update/docker.mts')) {
      if (specifier === '../http-request.mts') {
        return { shortCircuit: true, url: 'mock:docker-http-request' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:docker-script-output' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:docker-paths' }
      }
      if (specifier === '../fs/mirror-lock.mts') {
        return { shortCircuit: true, url: 'mock:docker-mirror-lock' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  dockerHubTokenUrl,
  findOwnDockerfiles,
  getRegistryToken,
  imageCreatedTime,
  listTags,
  newestSoakClearedTag,
  parseFromLines,
  parseWwwAuthenticate,
  planRepinForRef,
  repinFrom,
  resolveRegistryRepo,
} = await import('../../../../.vowen/scripts/update/docker.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function mockJsonResponse(
  body: unknown,
  headers: Record<string, string | string[] | undefined> = {},
  status = 200,
): MockHttpResponse {
  return {
    headers,
    json: <T,>() => body as T,
    ok: status >= 200 && status < 300,
    status,
  }
}

function resetMocks(): void {
  mockState.httpCalls.length = 0
  mockState.httpJsonHandler = async () => ({})
  mockState.httpRequestHandler = async () => ({
    headers: {},
    json: () => ({}) as never,
    ok: true,
    status: 200,
  })
  mockState.logs.length = 0
  mockState.mirrorWrites.length = 0
  mockState.scriptArgs = []
  mockState.setRepoRoot(INITIAL_ROOT)
}

test('dockerHubTokenUrl builds anonymous pull token URL', () => {
  assert.equal(
    dockerHubTokenUrl('library/node'),
    'https://auth.docker.io/token?service=registry.docker.io&scope=repository:library/node:pull',
  )
})

test('parseWwwAuthenticate parses Bearer challenges and rejects invalid headers', () => {
  assert.equal(parseWwwAuthenticate(''), undefined)
  assert.equal(parseWwwAuthenticate('Basic realm="example"'), undefined)
  assert.equal(parseWwwAuthenticate('Bearer service="ghcr.io"'), undefined)

  assert.deepEqual(
    parseWwwAuthenticate(
      'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:a/b:pull"',
    ),
    {
      realm: 'https://ghcr.io/token',
      scope: 'repository:a/b:pull',
      service: 'ghcr.io',
    },
  )

  assert.deepEqual(
    parseWwwAuthenticate('  bearer realm="https://example.test/tok"'),
    {
      realm: 'https://example.test/tok',
      scope: undefined,
      service: undefined,
    },
  )
})

test('resolveRegistryRepo resolves official, org, host-with-dot, host-with-port, and localhost refs', () => {
  assert.deepEqual(resolveRegistryRepo('node'), {
    registry: 'registry-1.docker.io',
    repo: 'library/node',
  })
  assert.deepEqual(resolveRegistryRepo('myorg/app'), {
    registry: 'registry-1.docker.io',
    repo: 'myorg/app',
  })
  assert.deepEqual(resolveRegistryRepo('ghcr.io/owner/app'), {
    registry: 'ghcr.io',
    repo: 'owner/app',
  })
  assert.deepEqual(resolveRegistryRepo('myreg:5000/app'), {
    registry: 'myreg:5000',
    repo: 'app',
  })
  assert.deepEqual(resolveRegistryRepo('localhost/team/app'), {
    registry: 'localhost',
    repo: 'team/app',
  })
})

test('parseFromLines extracts real FROM refs and skips stages, scratch, build args, empty FROM, and heredoc bodies', () => {
  const dockerfile = [
    '# comment',
    'FROM --platform=linux/amd64',
    'FROM --platform=linux/amd64 node:22-alpine AS builder',
    'FROM scratch AS empty',
    'FROM empty',
    'FROM builder',
    'FROM ${BASE_IMAGE}',
    'FROM localhost:5000/myimg',
    'FROM ghcr.io/org/tool:1.2@sha256:abc123 AS runtime',
    'RUN echo "usage: cat <<EOF" && cat <<\'HEREDOC\' > /tmp/Dockerfile',
    'FROM ubuntu:24.04',
    'HEREDOC',
    'RUN echo "unterminated <<FAKE_EOF" && cat <<UNCLOSED',
    'FROM alpine:3.20',
    'RUN cat <<< "here-string"',
    'FROM python',
  ].join('\r\n')

  const refs = parseFromLines(dockerfile)
  assert.deepEqual(refs, [
    {
      digest: undefined,
      image: 'node',
      raw: 'FROM --platform=linux/amd64 node:22-alpine AS builder',
      registry: 'registry-1.docker.io',
      repo: 'library/node',
      stage: 'builder',
      tag: '22-alpine',
    },
    {
      digest: undefined,
      image: 'localhost:5000/myimg',
      raw: 'FROM localhost:5000/myimg',
      registry: 'localhost:5000',
      repo: 'myimg',
      stage: undefined,
      tag: 'latest',
    },
    {
      digest: 'sha256:abc123',
      image: 'ghcr.io/org/tool',
      raw: 'FROM ghcr.io/org/tool:1.2@sha256:abc123 AS runtime',
      registry: 'ghcr.io',
      repo: 'org/tool',
      stage: 'runtime',
      tag: '1.2',
    },
    {
      digest: undefined,
      image: 'alpine',
      raw: 'FROM alpine:3.20',
      registry: 'registry-1.docker.io',
      repo: 'library/alpine',
      stage: undefined,
      tag: '3.20',
    },
    {
      digest: undefined,
      image: 'python',
      raw: 'FROM python',
      registry: 'registry-1.docker.io',
      repo: 'library/python',
      stage: undefined,
      tag: 'latest',
    },
  ])
})

test('getRegistryToken handles Docker Hub, generic Bearer challenges, array headers, and errors', async () => {
  resetMocks()
  mockState.httpJsonHandler = async () => ({ token: 'hub-tok' })
  assert.equal(
    await getRegistryToken('registry-1.docker.io', 'library/node'),
    'hub-tok',
  )
  assert.equal(
    mockState.httpCalls[0]?.url,
    'https://auth.docker.io/token?service=registry.docker.io&scope=repository:library/node:pull',
  )

  resetMocks()
  mockState.httpJsonHandler = async () => ({ access_token: 'access-tok' })
  assert.equal(
    await getRegistryToken('docker.io', 'library/alpine'),
    'access-tok',
  )

  resetMocks()
  mockState.httpRequestHandler = async () => ({
    headers: {
      'www-authenticate': [
        'Bearer realm="https://ghcr.io/token",service="ghcr.io"',
      ],
    },
    json: () => ({}) as never,
    ok: false,
    status: 401,
  })
  mockState.httpJsonHandler = async () => ({ token: 'ghcr-tok' })
  assert.equal(await getRegistryToken('ghcr.io', 'org/app'), 'ghcr-tok')
  assert.equal(
    mockState.httpCalls[1]?.url,
    'https://ghcr.io/token?service=ghcr.io&scope=repository%3Aorg%2Fapp%3Apull',
  )

  resetMocks()
  mockState.httpRequestHandler = async () => ({
    headers: {
      'www-authenticate': 'Bearer realm="https://reg.test/tok"',
    },
    json: () => ({}) as never,
    ok: false,
    status: 401,
  })
  mockState.httpJsonHandler = async () => ({})
  assert.equal(await getRegistryToken('reg.test', 'ns/pkg'), '')
  assert.equal(
    mockState.httpCalls[1]?.url,
    'https://reg.test/tok?scope=repository%3Ans%2Fpkg%3Apull',
  )

  resetMocks()
  mockState.httpRequestHandler = async () => ({
    headers: {},
    json: () => ({}) as never,
    ok: false,
    status: 401,
  })
  await assert.rejects(
    () => getRegistryToken('bad.reg', 'ns/pkg'),
    /Cannot authenticate to registry/,
  )
})

test('listTags returns advertised tags or empty array when omitted', async () => {
  resetMocks()
  mockState.httpJsonHandler = async () => ({ tags: ['1.0', '2.0'] })
  assert.deepEqual(await listTags('ghcr.io', 'org/app', 'tok'), ['1.0', '2.0'])

  resetMocks()
  mockState.httpJsonHandler = async () => ({})
  assert.deepEqual(await listTags('ghcr.io', 'org/app', 'tok'), [])
})

test('imageCreatedTime resolves single manifests, multi-arch indexes, fallbacks, and error paths', async () => {
  // Single manifest with array digest header and created timestamp.
  resetMocks()
  mockState.httpRequestHandler = async () =>
    mockJsonResponse(
      { config: { digest: 'sha256:cfg1' } },
      { 'docker-content-digest': ['sha256:top1'] },
    )
  mockState.httpJsonHandler = async () => ({
    created: '2026-01-01T00:00:00.000Z',
  })
  const single = await imageCreatedTime(
    'registry-1.docker.io',
    'library/node',
    '22',
    'tok',
  )
  assert.equal(single.digest, 'sha256:top1')
  assert.equal(single.created.toISOString(), '2026-01-01T00:00:00.000Z')

  // Multi-arch index preferring linux/amd64, keeping top-level digest.
  resetMocks()
  mockState.httpRequestHandler = async url => {
    if (url.endsWith('/manifests/22')) {
      return mockJsonResponse(
        {
          manifests: [
            {
              digest: 'sha256:arm',
              platform: { architecture: 'arm64', os: 'linux' },
            },
            {
              digest: 'sha256:amd',
              platform: { architecture: 'amd64', os: 'linux' },
            },
          ],
        },
        { 'docker-content-digest': 'sha256:indexdigest' },
      )
    }
    return mockJsonResponse(
      { config: { digest: 'sha256:cfg-amd' } },
      { 'docker-content-digest': 'sha256:amd' },
    )
  }
  mockState.httpJsonHandler = async () => ({
    created: '2026-02-01T00:00:00.000Z',
  })
  const multi = await imageCreatedTime(
    'registry-1.docker.io',
    'library/node',
    '22',
    'tok',
  )
  assert.equal(multi.digest, 'sha256:indexdigest')
  assert.equal(multi.created.toISOString(), '2026-02-01T00:00:00.000Z')

  // Multi-arch index falling back to non-unknown platform, then entries[0] when all unknown,
  // plus missing docker-content-digest and missing config.created -> epoch 0.
  resetMocks()
  mockState.httpRequestHandler = async url => {
    if (url.endsWith('/manifests/arm')) {
      return mockJsonResponse({
        manifests: [
          { digest: 'sha256:unk', platform: { os: 'unknown' } },
          {
            digest: 'sha256:arm64',
            platform: { architecture: 'arm64', os: 'linux' },
          },
        ],
      })
    }
    return mockJsonResponse({ config: { digest: 'sha256:cfg-arm64' } })
  }
  mockState.httpJsonHandler = async () => ({})
  const fallbackReal = await imageCreatedTime(
    'ghcr.io',
    'org/app',
    'arm',
    'tok',
  )
  assert.equal(fallbackReal.digest, '')
  assert.equal(fallbackReal.created.getTime(), 0)

  // Multi-arch index where all entries have unknown/missing os -> uses entries[0].
  resetMocks()
  mockState.httpRequestHandler = async url => {
    if (url.endsWith('/manifests/unk')) {
      return mockJsonResponse(
        {
          manifests: [{ digest: 'sha256:first', platform: { os: 'unknown' } }],
        },
        { 'docker-content-digest': 'sha256:idx2' },
      )
    }
    return mockJsonResponse({ config: { digest: 'sha256:cfg-first' } })
  }
  mockState.httpJsonHandler = async () => ({
    created: '2026-03-01T00:00:00.000Z',
  })
  const fallbackFirst = await imageCreatedTime(
    'ghcr.io',
    'org/app',
    'unk',
    'tok',
  )
  assert.equal(fallbackFirst.digest, 'sha256:idx2')

  // Error: HTTP non-ok manifest fetch.
  resetMocks()
  mockState.httpRequestHandler = async () => mockJsonResponse({}, {}, 404)
  await assert.rejects(
    () => imageCreatedTime('ghcr.io', 'org/app', 'missing', 'tok'),
    /Manifest fetch failed/,
  )

  // Error: manifest index entry has no digest.
  resetMocks()
  mockState.httpRequestHandler = async () =>
    mockJsonResponse({ manifests: [{ platform: { os: 'linux' } }] })
  await assert.rejects(
    () => imageCreatedTime('ghcr.io', 'org/app', 'broken-idx', 'tok'),
    /Manifest index had no platform entry/,
  )

  // Error: manifest has no config digest.
  resetMocks()
  mockState.httpRequestHandler = async () => mockJsonResponse({})
  await assert.rejects(
    () => imageCreatedTime('ghcr.io', 'org/app', 'no-cfg', 'tok'),
    /Manifest carried no config digest/,
  )
})

test('newestSoakClearedTag enforces soak gate, skips non-semver/unverified tags, and compares semverish versions and flavors', () => {
  const now = new Date('2026-06-15T00:00:00.000Z')
  const old = new Date('2026-06-01T00:00:00.000Z')
  const tooYoung = new Date('2026-06-14T00:00:00.000Z')

  const tags = [
    'latest',
    'stable',
    '.hidden',
    'v',
    '22..1',
    '22.alpine',
    '22-bookworm',
    '22-alpine',
    '22',
    '22.1',
    'v22.1',
    '22.1.0',
    '23.0-alpine',
    '24.0',
  ]
  const createdByTag: Record<string, Date> = {
    '22': old,
    '22-alpine': old,
    '22-bookworm': old,
    '22.1': old,
    '22.1.0': old,
    '22..1': old,
    '22.alpine': old,
    '23.0-alpine': old,
    // 24.0 is too young, v22.1 has no entry -> both must be skipped
    '24.0': tooYoung,
  }

  assert.equal(newestSoakClearedTag(tags, createdByTag, 7, now), '23.0-alpine')

  // Bare flavor outranks suffixed flavor at the same numeric version.
  assert.equal(
    newestSoakClearedTag(
      ['22-alpine', '22', '22-bookworm'],
      { '22': old, '22-alpine': old, '22-bookworm': old },
      7,
      now,
    ),
    '22',
  )
  assert.equal(
    newestSoakClearedTag(
      ['22', '22-alpine'],
      { '22': old, '22-alpine': old },
      7,
      now,
    ),
    '22',
  )
  // Lexical flavor ordering when both have flavors and same version.
  assert.equal(
    newestSoakClearedTag(
      ['22-bookworm', '22-alpine', '22-alpine'],
      { '22-alpine': old, '22-bookworm': old },
      7,
      now,
    ),
    '22-alpine',
  )
  // Returns undefined when nothing clears soak.
  assert.equal(
    newestSoakClearedTag(['24.0', 'latest'], { '24.0': tooYoung }, 7, now),
    undefined,
  )
})

test('repinFrom rewrites FROM lines with canonical sha256 digest and leaves invalid lines intact', () => {
  assert.equal(repinFrom('RUN echo hi', '22', 'abc'), 'RUN echo hi')
  assert.equal(
    repinFrom('FROM --platform=linux/amd64', '22', 'abc'),
    'FROM --platform=linux/amd64',
  )
  assert.equal(
    repinFrom(
      '  FROM --platform=linux/amd64 node:20-alpine AS build',
      '22.1-alpine',
      'deadbeef',
    ),
    '  FROM --platform=linux/amd64 node:22.1-alpine@sha256:deadbeef AS build',
  )
  assert.equal(
    repinFrom('FROM ghcr.io/org/app:1.0@sha256:111', '1.2', 'sha256:222'),
    'FROM ghcr.io/org/app:1.2@sha256:222',
  )
})

test('findOwnDockerfiles discovers Dockerfile variants and skips vendored trees', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-docker-find-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  mkdirSync(path.join(dir, 'app'), { recursive: true })
  mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true })
  writeFileSync(path.join(dir, 'Dockerfile'), 'FROM node:22\n', 'utf8')
  writeFileSync(path.join(dir, 'Dockerfile.dev'), 'FROM node:22\n', 'utf8')
  writeFileSync(
    path.join(dir, 'app', 'worker.Dockerfile'),
    'FROM node:22\n',
    'utf8',
  )
  writeFileSync(path.join(dir, 'README.md'), 'ignore\n', 'utf8')
  writeFileSync(
    path.join(dir, 'node_modules', 'pkg', 'Dockerfile'),
    'FROM node:22\n',
    'utf8',
  )

  const found = findOwnDockerfiles(dir)
  assert.equal(found.length, 3)
  assert.ok(found.some(p => p.endsWith('/Dockerfile')))
  assert.ok(found.some(p => p.endsWith('/Dockerfile.dev')))
  assert.ok(found.some(p => p.endsWith('/app/worker.Dockerfile')))
})

test('planRepinForRef filters candidates by flavor and version and handles unversioned current tags', async () => {
  const now = new Date('2026-06-15T00:00:00.000Z')

  // Versioned tag with matching flavor upgrade.
  resetMocks()
  mockState.httpJsonHandler = async url => {
    if (url.includes('auth.docker.io')) {
      return { token: 'tok' }
    }
    if (url.includes('/tags/list')) {
      return {
        tags: [
          'latest',
          'edge',
          '20-alpine',
          '22-alpine',
          '22-bookworm',
          '24-alpine',
          '25-alpine',
        ],
      }
    }
    if (url.includes('cfg-24')) {
      return { created: '2026-06-01T00:00:00.000Z' }
    }
    return { created: '2026-06-14T00:00:00.000Z' }
  }
  mockState.httpRequestHandler = async url => {
    if (url.endsWith('/manifests/24-alpine')) {
      return mockJsonResponse(
        { config: { digest: 'sha256:cfg-24' } },
        { 'docker-content-digest': 'sha256:d24' },
      )
    }
    return mockJsonResponse(
      { config: { digest: 'sha256:cfg-25' } },
      { 'docker-content-digest': 'sha256:d25' },
    )
  }

  const [ref] = parseFromLines('FROM node:22-alpine')
  const plan = await planRepinForRef(ref!, 7, now)
  assert.deepEqual(plan, {
    digest: 'sha256:d24',
    newTag: '24-alpine',
    ref,
  })

  // Unversioned current tag (`latest`) considers all semverish tags, returns undefined when none clear soak.
  resetMocks()
  mockState.httpJsonHandler = async url => {
    if (url.includes('auth.docker.io')) {
      return { token: 'tok' }
    }
    if (url.includes('/tags/list')) {
      return { tags: ['latest', '1.0'] }
    }
    return { created: '2026-06-14T00:00:00.000Z' }
  }
  mockState.httpRequestHandler = async () =>
    mockJsonResponse(
      { config: { digest: 'sha256:cfg-1' } },
      { 'docker-content-digest': 'sha256:d1' },
    )
  const [latestRef] = parseFromLines('FROM node:latest')
  assert.equal(await planRepinForRef(latestRef!, 7, now), undefined)
})

test('CLI entrypoint executes main via isMainModule for no-op, plan-only, and --fix modes', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-docker-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const emptyRoot = path.join(dir, 'empty-repo')
  const appRoot = path.join(dir, 'app-repo')
  mkdirSync(emptyRoot, { recursive: true })
  mkdirSync(appRoot, { recursive: true })

  const dockerfileA = path.join(appRoot, 'Dockerfile')
  const dockerfileB = path.join(appRoot, 'Dockerfile.noop')
  writeFileSync(dockerfileA, 'FROM node:20\n', 'utf8')
  writeFileSync(dockerfileB, 'FROM node:99\n', 'utf8')

  const writesLogPath = path.join(dir, 'writes.json')
  const hookPath = path.join(dir, 'docker-cli-hooks.mjs')
  const dockerEntryPath = path.resolve(
    process.cwd(),
    '.vowen/scripts/update/docker.mts',
  )
  const scriptOutputUrl = pathToFileURL(
    path.resolve(process.cwd(), '.vowen/scripts/process/script-output.mts'),
  ).href

  writeFileSync(
    hookPath,
    `
import { registerHooks } from 'node:module'

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`export const REPO_ROOT = \${JSON.stringify(process.env.VOWEN_TEST_REPO_ROOT ?? '')}\`,
      }
    }
    if (url === 'mock:cli-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export async function httpJson(targetUrl) {
            if (targetUrl.includes('auth.docker.io')) return { token: 'cli-tok' }
            if (targetUrl.includes('/tags/list')) return { tags: ['22'] }
            return { created: '2020-01-01T00:00:00.000Z' }
          }
          export async function httpRequest() {
            return {
              ok: true,
              status: 200,
              headers: { 'docker-content-digest': 'sha256:cli22' },
              json: () => ({ config: { digest: 'sha256:clicfg22' } }),
            }
          }
        \`,
      }
    }
    if (url === 'mock:cli-mirror') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          export function writeThroughMirrorLock(targetPath, content) {
            appendFileSync(${JSON.stringify(writesLogPath)}, JSON.stringify({ targetPath, content }) + '\\\\n')
          }
        \`,
      }
    }
    if (url === 'mock:cli-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import * as real from ${JSON.stringify(scriptOutputUrl)}
          export const getScriptArgs = real.getScriptArgs
          export function getScriptLogger() {
            const base = real.getScriptLogger()
            return { ...base, success: base.info }
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/update/docker.mts')) {
      if (specifier === '../paths.mts') return { shortCircuit: true, url: 'mock:cli-paths' }
      if (specifier === '../http-request.mts') return { shortCircuit: true, url: 'mock:cli-http' }
      if (specifier === '../fs/mirror-lock.mts') return { shortCircuit: true, url: 'mock:cli-mirror' }
      if (specifier === '../process/script-output.mts') return { shortCircuit: true, url: 'mock:cli-script-output' }
    }
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const runCli = (args: string[], repoRoot: string) =>
    spawnSync(
      process.execPath,
      ['--import', hookPath, dockerEntryPath, ...args],
      {
        encoding: 'utf8',
        env: { ...process.env, VOWEN_TEST_REPO_ROOT: repoRoot },
      },
    )

  // 1. No --root flag (falls back to REPO_ROOT) with empty repo -> no updates found.
  const emptyRes = runCli(['--soak-days', '7'], emptyRoot)
  assert.equal(emptyRes.status, 0, emptyRes.stderr)
  assert.match(emptyRes.stdout, /no soak-cleared base-image updates found/)

  // 2. Plan-only mode with --root -> reports 1 planned repin, writes nothing.
  const planRes = runCli(['--soak-days', '7', '--root', appRoot], emptyRoot)
  assert.equal(planRes.status, 0, planRes.stderr)
  assert.match(planRes.stdout, /node:20 -> node:22@sha256:cli22/)
  assert.match(
    planRes.stdout,
    /1 repin\(s\) planned; re-run with --fix to write/,
  )

  // 3. --fix mode -> writes updated Dockerfile via writeThroughMirrorLock and leaves noop file untouched.
  const fixRes = runCli(
    ['--soak-days', '7', '--root', appRoot, '--fix'],
    emptyRoot,
  )
  assert.equal(fixRes.status, 0, fixRes.stderr)
  assert.match(fixRes.stdout, /wrote 1 repin\(s\)/)

  const writes = readFileSync(writesLogPath, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as { content: string; targetPath: string })
  assert.deepEqual(writes, [
    {
      content: 'FROM node:22@sha256:cli22\n',
      targetPath: dockerfileA,
    },
  ])
})
