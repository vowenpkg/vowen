import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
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
import test from 'node:test'
import { withEnv } from '../../../../.vowen/scripts/env/rewire.mts'
import type { CodeqlBundle } from '../../../../.vowen/scripts/codeql/policy.mts'

interface HttpCall {
  url: string
  options: Record<string, unknown> | undefined
}

interface HttpMockResponse {
  ok: boolean
  status: number
  json: () => Promise<unknown>
}

interface PrepareMockState {
  calls: HttpCall[]
  handler: (
    url: string,
    options: Record<string, unknown> | undefined,
  ) => Promise<HttpMockResponse> | HttpMockResponse
}

const MOCK_KEY = Symbol.for('vowen.test.codeqlPrepareMocks')
const mockState: PrepareMockState = {
  calls: [],
  handler: () => ({
    ok: true,
    status: 200,
    json: async () => [],
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:codeql-prepare-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.codeqlPrepareMocks')]
          export async function httpRequest(url, options) {
            state.calls.push({ url, options })
            return await state.handler(url, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/codeql/prepare.mts') &&
      specifier === '../http-request.mts'
    ) {
      return { shortCircuit: true, url: 'mock:codeql-prepare-http' }
    }
    return nextResolve(specifier, context)
  },
})

const { assertBundleSource, prepareCodeqlBundle } =
  await import('../../../../.vowen/scripts/codeql/prepare.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function createTempRepo(
  t: test.TestContext,
  files: Record<string, string> = {
    'src/app.ts': 'const a = 1\nconst b = eval(input)\nconst c = 3\n',
  },
): { repoDir: string; commit: string } {
  const repoDir = mkdtempSync(path.join(os.tmpdir(), 'codeql-prepare-'))
  t.after(() => {
    mockState.calls.length = 0
    mockState.handler = () => ({ ok: true, status: 200, json: async () => [] })
    rmSync(repoDir, { recursive: true, force: true })
  })
  git(repoDir, 'init')
  git(repoDir, 'config', 'user.name', 'Test User')
  git(repoDir, 'config', 'user.email', 'test@example.com')
  git(repoDir, 'config', 'commit.gpgsign', 'false')
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(repoDir, relPath)
    mkdirSync(path.dirname(absPath), { recursive: true })
    writeFileSync(absPath, content, 'utf8')
  }
  git(repoDir, 'add', '-A')
  git(repoDir, 'commit', '-m', 'init')
  const commit = git(repoDir, 'rev-parse', 'HEAD')
  return { repoDir, commit }
}

function baseEnv(
  commit: string,
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    GITHUB_REPOSITORY: 'owner/repo',
    GITHUB_REPOSITORY_ID: '12345',
    DEFAULT_BRANCH: 'main',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_SHA: commit,
    GITHUB_RUN_ID: '9001',
    GITHUB_RUN_ATTEMPT: '2',
    GITHUB_TOKEN: 'test-token',
    GITHUB_API_URL: undefined,
    GITHUB_OUTPUT: undefined,
    ...overrides,
  }
}

function makeAlert(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    number: 7,
    state: 'open',
    fixed_at: null,
    dismissed_at: null,
    rule: {
      id: 'js/code-injection',
      security_severity_level: 'high',
      description: 'Fallback rule description',
      help: 'Avoid dynamic eval.',
    },
    most_recent_instance: {
      ref: 'refs/heads/main',
      message: { text: 'Unsafe eval call' },
      location: {
        path: 'src/app.ts',
        start_line: 2,
        end_line: 2,
      },
    },
    ...overrides,
  }
}

function resetHttp(handler: PrepareMockState['handler']): void {
  mockState.calls.length = 0
  mockState.handler = handler
}

test('prepareCodeqlBundle prepares a bundle with GITHUB_OUTPUT and helpText, and validates via assertBundleSource', async t => {
  const { repoDir, commit } = createTempRepo(t)
  const outDir = mkdtempSync(path.join(os.tmpdir(), 'codeql-prepare-out-'))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  const bundlePath = path.join(outDir, 'bundle.json')
  const githubOutputPath = path.join(outDir, 'github-output.txt')
  writeFileSync(githubOutputPath, '', 'utf8')

  resetHttp(url => {
    if (url.includes('/code-scanning/alerts')) {
      return {
        ok: true,
        status: 200,
        json: async () => [makeAlert()],
      }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  })

  const result = await withEnv(
    baseEnv(commit, { GITHUB_OUTPUT: githubOutputPath }),
    () => prepareCodeqlBundle(repoDir, { output: bundlePath }),
  )

  assert.equal(result.status, 'prepared')
  assert.ok(result.bundle)
  assert.equal(result.bundle.repository.id, 12_345)
  assert.equal(result.bundle.alert.number, 7)
  assert.equal(result.bundle.modelInput.alert.helpText, 'Avoid dynamic eval.')
  assert.equal(mockState.calls.length, 2)
  assert.match(
    mockState.calls[0]!.url,
    /^https:\/\/api\.github\.com\/repos\/owner\/repo\/code-scanning\/alerts/,
  )
  assert.match(mockState.calls[1]!.url, /\/git\/ref\/heads\/codeql-autofix-7$/)

  const written = JSON.parse(readFileSync(bundlePath, 'utf8')) as CodeqlBundle
  assert.deepEqual(written, result.bundle)
  assert.equal(
    readFileSync(githubOutputPath, 'utf8'),
    'prepared=true\nalert-number=7\nbranch=codeql-autofix-7\n',
  )

  // assertBundleSource succeeds on valid bundle
  const verified = assertBundleSource(repoDir, result.bundle)
  assert.equal(
    verified.toString('utf8'),
    'const a = 1\nconst b = eval(input)\nconst c = 3\n',
  )

  // assertBundleSource detects tampered file digest / blob sha / byte length
  assert.throws(
    () =>
      assertBundleSource(repoDir, {
        ...result.bundle!,
        sourceBinding: {
          ...result.bundle!.sourceBinding,
          fileSha256: '0'.repeat(64),
        },
      }),
    /full source blob no longer matches its trusted binding/,
  )

  // assertBundleSource detects tampered excerpt / line offset / digest
  assert.throws(
    () =>
      assertBundleSource(repoDir, {
        ...result.bundle!,
        sourceBinding: {
          ...result.bundle!.sourceBinding,
          contextSha256: 'f'.repeat(64),
        },
      }),
    /excerpt, line offset or source digest changed/,
  )
})

test('prepareCodeqlBundle selects highest-severity alert, handles custom GITHUB_API_URL, message fallback, and omits optional fields', async t => {
  const { repoDir, commit } = createTempRepo(t)
  const outDir = mkdtempSync(path.join(os.tmpdir(), 'codeql-prepare-sort-'))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  const bundlePath = path.join(outDir, 'bundle.json')

  const alerts = [
    makeAlert({
      number: 20,
      rule: {
        id: 'js/low',
        security_severity_level: 'low',
        description: 'low',
      },
    }),
    makeAlert({
      number: 15,
      rule: {
        id: 'js/med',
        security_severity_level: 'medium',
        description: 'med',
      },
    }),
    makeAlert({
      number: 10,
      rule: {
        id: 'js/unk',
        security_severity_level: 'note',
        description: 'unk',
      },
    }),
    makeAlert({
      number: 9,
      rule: 'not-an-object',
      most_recent_instance: { ref: 'refs/heads/other' },
    }),
    makeAlert({
      number: 8,
      most_recent_instance: 'not-an-object',
    }),
    makeAlert({
      number: 12,
      rule: {
        id: 'js/critical-2',
        security_severity_level: 'critical',
        description: 'crit 2',
      },
    }),
    makeAlert({
      number: 5,
      rule: {
        id: 'js/critical-1',
        security_severity_level: 'critical',
        description: 'Fallback message from description',
        help: 42,
      },
      most_recent_instance: {
        ref: 'refs/heads/main',
        location: {
          path: 'src/app.ts',
          start_line: 2,
        },
      },
    }),
  ]

  resetHttp(url => {
    if (url.includes('/code-scanning/alerts')) {
      return { ok: true, status: 200, json: async () => alerts }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  })

  const result = await withEnv(
    baseEnv(commit, { GITHUB_API_URL: 'https://api.enterprise.local/' }),
    () => prepareCodeqlBundle(repoDir, { output: bundlePath }),
  )

  assert.equal(result.status, 'prepared')
  assert.equal(result.bundle?.alert.number, 5)
  assert.equal(result.bundle?.alert.endLine, 2)
  assert.equal(
    result.bundle?.alert.message,
    'Fallback message from description',
  )
  assert.equal('helpText' in (result.bundle?.modelInput.alert ?? {}), false)
})

test('prepareCodeqlBundle skips when no alerts match or branch already exists, and filters by alertNumber', async t => {
  const { repoDir, commit } = createTempRepo(t)
  const outDir = mkdtempSync(path.join(os.tmpdir(), 'codeql-prepare-skip-'))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  const bundlePath = path.join(outDir, 'skip.json')

  // 1. Empty alert list -> skip
  resetHttp(() => ({ ok: true, status: 200, json: async () => [] }))
  const emptyRes = await withEnv(baseEnv(commit), () =>
    prepareCodeqlBundle(repoDir, { output: bundlePath }),
  )
  assert.deepEqual(emptyRes, { status: 'skip' })
  assert.deepEqual(JSON.parse(readFileSync(bundlePath, 'utf8')), {
    schemaVersion: 1,
    status: 'skip',
  })

  // 2. Requested alertNumber not found -> throws
  await assert.rejects(
    () =>
      withEnv(baseEnv(commit), () =>
        prepareCodeqlBundle(repoDir, { alertNumber: 99, output: bundlePath }),
      ),
    /Open CodeQL alert 99 was not found on the default branch/,
  )

  // 3. Requested alertNumber found, but branch already exists (HTTP 200) -> skip
  resetHttp(url => {
    if (url.includes('/code-scanning/alerts')) {
      return {
        ok: true,
        status: 200,
        json: async () => [makeAlert({ number: 3 }), makeAlert({ number: 7 })],
      }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ ref: 'refs/heads/codeql-autofix-7' }),
    }
  })
  const existsRes = await withEnv(baseEnv(commit), () =>
    prepareCodeqlBundle(repoDir, { alertNumber: 7, output: bundlePath }),
  )
  assert.deepEqual(existsRes, { status: 'skip' })
})

test('prepareCodeqlBundle handles pagination, scan limit, API errors, and branch check errors', async t => {
  const { repoDir, commit } = createTempRepo(t)
  const outDir = mkdtempSync(path.join(os.tmpdir(), 'codeql-prepare-api-'))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  const bundlePath = path.join(outDir, 'out.json')

  // 1. Multi-page pagination (100 items on page 1, 1 item on page 2)
  let pageCount = 0
  resetHttp(url => {
    if (url.includes('/code-scanning/alerts')) {
      pageCount += 1
      if (pageCount === 1) {
        return {
          ok: true,
          status: 200,
          json: async () =>
            Array.from({ length: 100 }, (_, i) =>
              makeAlert({
                number: i + 100,
                most_recent_instance: { ref: 'refs/heads/other' },
              }),
            ),
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => [makeAlert({ number: 1 })],
      }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  })
  const paged = await withEnv(baseEnv(commit), () =>
    prepareCodeqlBundle(repoDir, { output: bundlePath }),
  )
  assert.equal(paged.status, 'prepared')
  assert.equal(paged.bundle?.alert.number, 1)

  // 2. Exceeds 10-page (1000-alert) limit
  resetHttp(() => ({
    ok: true,
    status: 200,
    json: async () =>
      Array.from({ length: 100 }, (_, i) => makeAlert({ number: i + 1 })),
  }))
  await assert.rejects(
    () =>
      withEnv(baseEnv(commit), () =>
        prepareCodeqlBundle(repoDir, { output: bundlePath }),
      ),
    /exceeded the 1000-alert scan limit/,
  )

  // 3. Non-OK API response
  resetHttp(() => ({ ok: false, status: 403, json: async () => ({}) }))
  await assert.rejects(
    () =>
      withEnv(baseEnv(commit), () =>
        prepareCodeqlBundle(repoDir, { output: bundlePath }),
      ),
    /GitHub CodeQL API request failed/,
  )

  // 4. Non-array API response
  resetHttp(() => ({
    ok: true,
    status: 200,
    json: async () => ({ items: [] }),
  }))
  await assert.rejects(
    () =>
      withEnv(baseEnv(commit), () =>
        prepareCodeqlBundle(repoDir, { output: bundlePath }),
      ),
    /alerts response is not an array/,
  )

  // 5. Branch check unexpected HTTP status (e.g. 500)
  resetHttp(url => {
    if (url.includes('/code-scanning/alerts')) {
      return { ok: true, status: 200, json: async () => [makeAlert()] }
    }
    return { ok: false, status: 500, json: async () => ({}) }
  })
  await assert.rejects(
    () =>
      withEnv(
        baseEnv(commit, { GITHUB_API_URL: 'https://api.github.com' }),
        () => prepareCodeqlBundle(repoDir, { output: bundlePath }),
      ),
    /Cannot verify the existing CodeQL repair branch/,
  )
})

test('prepareCodeqlBundle validates required env vars, default-branch run identity, and working-tree blob equality', async t => {
  const { repoDir, commit } = createTempRepo(t)
  const outDir = mkdtempSync(path.join(os.tmpdir(), 'codeql-prepare-env-'))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  const bundlePath = path.join(outDir, 'out.json')

  // Missing required env var
  await assert.rejects(
    () =>
      withEnv(baseEnv(commit, { GITHUB_TOKEN: undefined }), () =>
        prepareCodeqlBundle(repoDir, { output: bundlePath }),
      ),
    /Missing required GitHub Actions environment value: GITHUB_TOKEN/,
  )

  // Invalid captured default-branch run configs
  const invalidEnvs: Array<Record<string, string | undefined>> = [
    { GITHUB_REPOSITORY: 'invalid' },
    { GITHUB_REPOSITORY_ID: '0' },
    { DEFAULT_BRANCH: 'feat..main' },
    { DEFAULT_BRANCH: 'feat\\main' },
    { GITHUB_REF: 'refs/heads/feature' },
    { GITHUB_SHA: 'not-a-sha' },
    { GITHUB_RUN_ID: 'abc' },
    { GITHUB_RUN_ATTEMPT: 'xyz' },
  ]
  for (const overrides of invalidEnvs) {
    await assert.rejects(
      () =>
        withEnv(baseEnv(commit, overrides), () =>
          prepareCodeqlBundle(repoDir, { output: bundlePath }),
        ),
      /only runs on the captured default-branch revision/,
    )
  }

  // Checked-out source differs from captured Git blob after assertCleanSource passes
  resetHttp(url => {
    if (url.includes('/code-scanning/alerts')) {
      return { ok: true, status: 200, json: async () => [makeAlert()] }
    }
    writeFileSync(
      path.join(repoDir, 'src', 'app.ts'),
      'const modified = true\n',
      'utf8',
    )
    return { ok: false, status: 404, json: async () => ({}) }
  })
  await assert.rejects(
    () =>
      withEnv(baseEnv(commit), () =>
        prepareCodeqlBundle(repoDir, { output: bundlePath }),
      ),
    /Checked-out source differs from its captured Git blob/,
  )
})

test('prepareCodeqlBundle rejects malformed alerts, locations, rules, messages, and helpText', async t => {
  const { repoDir, commit } = createTempRepo(t)
  const outDir = mkdtempSync(path.join(os.tmpdir(), 'codeql-prepare-alert-'))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  const bundlePath = path.join(outDir, 'out.json')

  const badCases: Array<{ alert: Record<string, unknown>; pattern: RegExp }> = [
    {
      alert: makeAlert({ state: 'dismissed' }),
      pattern: /no longer open or has an invalid number/,
    },
    {
      alert: makeAlert({ fixed_at: '2026-01-01T00:00:00Z' }),
      pattern: /no longer open or has an invalid number/,
    },
    {
      alert: makeAlert({ dismissed_at: '2026-01-01T00:00:00Z' }),
      pattern: /no longer open or has an invalid number/,
    },
    {
      alert: makeAlert({ number: 0 }),
      pattern: /no longer open or has an invalid number/,
    },
    {
      alert: makeAlert({
        most_recent_instance: { ref: 'refs/heads/main', location: 'bad' },
      }),
      pattern: /location is invalid or outside supported scope/,
    },
    {
      alert: makeAlert({
        most_recent_instance: {
          ref: 'refs/heads/main',
          location: { path: 'src/app.py', start_line: 1, end_line: 1 },
        },
      }),
      pattern: /location is invalid or outside supported scope/,
    },
    {
      alert: makeAlert({
        most_recent_instance: {
          ref: 'refs/heads/main',
          location: { path: 'src/app.ts', start_line: 3, end_line: 1 },
        },
      }),
      pattern: /location is invalid or outside supported scope/,
    },
    {
      alert: makeAlert({ rule: { id: '' } }),
      pattern: /rule ID is invalid/,
    },
    {
      alert: makeAlert({
        rule: { id: 'js/ok', description: 123 },
        most_recent_instance: {
          ref: 'refs/heads/main',
          location: { path: 'src/app.ts', start_line: 1, end_line: 1 },
        },
      }),
      pattern: /message is empty or exceeds its size limit/,
    },
    {
      alert: makeAlert({
        rule: { id: 'js/ok', help: 'x'.repeat(8193) },
      }),
      pattern: /help text exceeds the ODAI input limit/,
    },
  ]

  for (const { alert, pattern } of badCases) {
    resetHttp(() => ({ ok: true, status: 200, json: async () => [alert] }))
    await assert.rejects(
      () =>
        withEnv(baseEnv(commit), () =>
          prepareCodeqlBundle(repoDir, { output: bundlePath }),
        ),
      pattern,
    )
  }
})
