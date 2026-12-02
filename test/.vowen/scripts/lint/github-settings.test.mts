import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  BranchProtectionPayload,
  CacheEntry,
  Finding,
  RepoApiPayload,
} from '../../../../.vowen/scripts/lint-github-settings/types.mts'

interface GhCall {
  endpoint: string
  options: { body?: Record<string, unknown>; method?: string } | undefined
}

interface MockState {
  assertUserCalls: number
  customProps: Record<string, string | null>
  declaredApps: Set<string>
  evaluateOverride:
    | ((repo: string, apiRepo: RepoApiPayload) => Finding[])
    | undefined
  ghApiHandler: (
    endpoint: string,
    options?: { body?: Record<string, unknown>; method?: string },
  ) => unknown
  ghCalls: GhCall[]
  installedApps: Set<string>
  isCI: boolean
  localShadows: Array<{ basename: string; localPath: string }>
  repo: string | undefined
}

const initCacheDir = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-github-settings-cache-'),
)

const MOCK_KEY = Symbol.for('vowen.test.githubSettingsMocks')
const mockState: MockState = {
  assertUserCalls: 0,
  customProps: {},
  declaredApps: new Set<string>(),
  evaluateOverride: undefined,
  ghApiHandler: () => undefined,
  ghCalls: [],
  installedApps: new Set<string>(),
  isCI: false,
  localShadows: [],
  repo: 'example-org/vowen',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const GITHUB_SETTINGS_PATH = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts/lint/github-settings.mts',
)
const TARGET_URL = pathToFileURL(GITHUB_SETTINGS_PATH).href
const realEvaluateUrl = new URL(
  '../../../../.vowen/scripts/lint-github-settings/evaluate.mts',
  import.meta.url,
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gs-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const VOWEN_CACHE_DIR = ${JSON.stringify(initCacheDir)}
        `,
      }
    }
    if (url === 'mock:gs-ci') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.githubSettingsMocks')]
          export function isCI() { return s.isCI }
        `,
      }
    }
    if (url === 'mock:gs-local-settings') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.githubSettingsMocks')]
          export function assertLocalSettingsUser() {
            s.assertUserCalls += 1
          }
        `,
      }
    }
    if (url === 'mock:gs-detect') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.githubSettingsMocks')]
          export function resolveRepo() { return s.repo }
          export function ghApi(endpoint, options) {
            s.ghCalls.push({ endpoint, options })
            return s.ghApiHandler(endpoint, options)
          }
          export function detectInstalledApps() { return s.installedApps }
          export function readDeclaredApps() { return s.declaredApps }
          export function detectLocalShadows() { return s.localShadows }
          export function loadCustomProperties() { return s.customProps }
        `,
      }
    }
    if (url === 'mock:gs-evaluate') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { evaluate as realEvaluate } from ${JSON.stringify(realEvaluateUrl)}
          const s = globalThis[Symbol.for('vowen.test.githubSettingsMocks')]
          export function evaluate(repo, apiRepo, apiProtection, installedApps, localShadows, customProps) {
            if (s.evaluateOverride) {
              return s.evaluateOverride(repo, apiRepo)
            }
            return realEvaluate(repo, apiRepo, apiProtection, installedApps, localShadows, customProps)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:gs-paths' }
      }
      if (specifier === '../env/ci.mts') {
        return { shortCircuit: true, url: 'mock:gs-ci' }
      }
      if (specifier === '../checks/local-settings.mts') {
        return { shortCircuit: true, url: 'mock:gs-local-settings' }
      }
      if (specifier === '../lint-github-settings/detect.mts') {
        return { shortCircuit: true, url: 'mock:gs-detect' }
      }
      if (specifier === '../lint-github-settings/evaluate.mts') {
        return { shortCircuit: true, url: 'mock:gs-evaluate' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { applyFixes, main, parseFlags, printReport, readCache, writeCache } =
  await import('../../../../.vowen/scripts/lint/github-settings.mts')

test.after(() => {
  rmSync(initCacheDir, { recursive: true, force: true })
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.assertUserCalls = 0
  mockState.customProps = {}
  mockState.declaredApps = new Set<string>()
  mockState.evaluateOverride = undefined
  mockState.ghApiHandler = () => undefined
  mockState.ghCalls = []
  mockState.installedApps = new Set<string>()
  mockState.isCI = false
  mockState.localShadows = []
  mockState.repo = 'example-org/vowen'
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-github-settings-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function captureIo(t: test.TestContext): {
  stdout: string[]
  stderr: string[]
} {
  const stdout: string[] = []
  const stderr: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    stdout.push(String(chunk))
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderr.push(String(chunk))
    return true
  })
  return { stdout, stderr }
}

function withArgv(argv: string[], fn: () => void): void {
  const prev = process.argv
  process.argv = argv
  try {
    fn()
  } finally {
    process.argv = prev
  }
}

function makeSampleFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    rule: 'has_wiki must be false',
    severity: 'error',
    current: true,
    expected: false,
    fixUrl: 'https://github.com/example-org/vowen/settings#features',
    fixable: true,
    fixPatch: { has_wiki: false },
    ...overrides,
  }
}

test('parseFlags parses --fix, --force, and --json from process.argv', () => {
  withArgv(['node', 'github-settings.mts'], () => {
    assert.deepEqual(parseFlags(), { fix: false, force: false, json: false })
  })
  withArgv(
    ['node', 'github-settings.mts', '--fix', '--force', '--json'],
    () => {
      assert.deepEqual(parseFlags(), { fix: true, force: true, json: true })
    },
  )
})

test('readCache and writeCache handle missing, unreadable, malformed, mismatched, expired, and fresh entries', t => {
  const dir = makeTempDir(t)
  const nestedCache = path.join(dir, 'nested', 'cache.json')

  // Missing file
  assert.equal(
    readCache('example-org/vowen', { cacheFile: nestedCache }),
    undefined,
  )

  // Unreadable path (directory) triggers readFileSync catch
  const dirAsFile = path.join(dir, 'dir-entry')
  mkdirSync(dirAsFile)
  assert.equal(
    readCache('example-org/vowen', { cacheFile: dirAsFile }),
    undefined,
  )

  // Malformed JSON
  const badJson = path.join(dir, 'bad.json')
  writeFileSync(badJson, '{not-json')
  assert.equal(
    readCache('example-org/vowen', { cacheFile: badJson }),
    undefined,
  )

  // Repo mismatch
  const wrongRepo = path.join(dir, 'wrong-repo.json')
  writeCache(
    {
      verifiedAt: new Date().toISOString(),
      repo: 'example-org/other',
      pass: true,
      ttl: 60_000,
      findings: [],
    },
    { cacheFile: wrongRepo },
  )
  assert.equal(
    readCache('example-org/vowen', { cacheFile: wrongRepo }),
    undefined,
  )

  // Invalid verifiedAt
  const badDate = path.join(dir, 'bad-date.json')
  writeFileSync(
    badDate,
    JSON.stringify({
      verifiedAt: 'not-a-date',
      repo: 'example-org/vowen',
      pass: true,
      ttl: 60_000,
      findings: [],
    }),
  )
  assert.equal(
    readCache('example-org/vowen', { cacheFile: badDate }),
    undefined,
  )

  // Expired with explicit ttl
  const expired = path.join(dir, 'expired.json')
  writeFileSync(
    expired,
    JSON.stringify({
      verifiedAt: new Date(Date.now() - 10_000).toISOString(),
      repo: 'example-org/vowen',
      pass: true,
      ttl: 1000,
      findings: [],
    }),
  )
  assert.equal(
    readCache('example-org/vowen', { cacheFile: expired }),
    undefined,
  )

  // Expired with omitted ttl falling back to TTL_MS
  const expiredDefaultTtl = path.join(dir, 'expired-default.json')
  writeFileSync(
    expiredDefaultTtl,
    JSON.stringify({
      verifiedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
      repo: 'example-org/vowen',
      pass: true,
      findings: [],
    }),
  )
  assert.equal(
    readCache('example-org/vowen', { cacheFile: expiredDefaultTtl }),
    undefined,
  )

  // Fresh write creating nested directory + second write to existing directory
  const entry: CacheEntry = {
    verifiedAt: new Date().toISOString(),
    repo: 'example-org/vowen',
    pass: true,
    ttl: 60_000,
    findings: [],
  }
  writeCache(entry, { cacheFile: nestedCache })
  assert.deepEqual(
    readCache('example-org/vowen', { cacheFile: nestedCache }),
    entry,
  )
  // Second write hits existing cacheDir branch
  const updatedEntry: CacheEntry = { ...entry, pass: false }
  writeCache(updatedEntry, { cacheFile: nestedCache })
  assert.deepEqual(
    readCache('example-org/vowen', { cacheFile: nestedCache }),
    updatedEntry,
  )

  // Default cacheFile uses mocked VOWEN_CACHE_DIR inside os.tmpdir()
  writeCache(entry)
  assert.deepEqual(readCache('example-org/vowen'), entry)
})

test('applyFixes merges patch bodies, handles empty/failed PATCH, and returns fixed count', t => {
  resetMocks()
  const io = captureIo(t)

  assert.equal(
    applyFixes('example-org/vowen', [
      makeSampleFinding({ fixable: false, fixPatch: undefined }),
    ]),
    0,
  )

  const findings: Finding[] = [
    makeSampleFinding({ rule: 'r1', fixPatch: { has_wiki: false } }),
    makeSampleFinding({ rule: 'r2', fixPatch: { has_projects: false } }),
    makeSampleFinding({ fixable: false, fixPatch: undefined }),
  ]

  // Failed PATCH
  mockState.ghApiHandler = () => undefined
  assert.equal(applyFixes('example-org/vowen', findings), 0)
  assert.match(io.stderr.join(''), /PATCH failed/)
  assert.match(io.stdout.join(''), /Applying 2 fixes/)

  // Successful PATCH
  mockState.ghApiHandler = () => ({})
  assert.equal(applyFixes('example-org/vowen', findings), 2)
  assert.deepEqual(mockState.ghCalls.at(-1), {
    endpoint: 'repos/example-org/vowen',
    options: {
      body: { has_wiki: false, has_projects: false },
      method: 'PATCH',
    },
  })
})

test('printReport formats json, passing, and error/warn findings with manual-verify items', t => {
  const io = captureIo(t)

  printReport([], 'example-org/vowen', { json: true })
  const parsed = JSON.parse(io.stdout.join('')) as {
    repo: string
    findings: unknown[]
  }
  assert.equal(parsed.repo, 'example-org/vowen')
  assert.deepEqual(parsed.findings, [])

  io.stdout.length = 0
  printReport([], 'example-org/vowen', { json: false })
  assert.match(io.stdout.join(''), /GitHub settings audit passed/)

  io.stdout.length = 0
  const warnFinding = makeSampleFinding({
    rule: 'warn-rule',
    severity: 'warn',
    fixable: false,
    fixPatch: undefined,
  })
  const errorFinding = makeSampleFinding({
    rule: 'err-rule',
    severity: 'error',
    fixable: true,
    fixPatch: { has_wiki: false },
  })
  // Pass warn before error to verify errors are printed first
  printReport([warnFinding, errorFinding], 'example-org/vowen', { json: false })
  const text = io.stdout.join('')
  assert.match(text, /1 error\(s\), 1 warning\(s\)/)
  assert.ok(text.indexOf('err-rule') < text.indexOf('warn-rule'))
  assert.match(text, /auto-fix: --fix/)
  assert.match(text, /Manual-verify/)
})

test('main handles CI bypass, unresolved repo, cache hit, and API failure', t => {
  resetMocks()
  const io = captureIo(t)
  const dir = makeTempDir(t)
  const cacheFile = path.join(dir, 'cache.json')

  // CI bypass
  mockState.isCI = true
  assert.equal(main({ cacheFile }), 0)
  assert.equal(mockState.assertUserCalls, 0)

  // Missing repo
  mockState.isCI = false
  mockState.repo = undefined
  withArgv(['node', 'github-settings.mts'], () => {
    assert.equal(main({ cacheFile }), 1)
  })
  assert.equal(mockState.assertUserCalls, 1)
  assert.match(io.stderr.join(''), /Could not resolve <owner>\/<repo>/)

  // Cache hit shortcut
  mockState.repo = 'example-org/vowen'
  writeCache(
    {
      verifiedAt: new Date().toISOString(),
      repo: 'example-org/vowen',
      pass: true,
      ttl: 60_000,
      findings: [],
    },
    { cacheFile },
  )
  withArgv(['node', 'github-settings.mts'], () => {
    assert.equal(main({ cacheFile }), 0)
  })
  assert.match(io.stdout.join(''), /Cache fresh/)
  assert.equal(mockState.ghCalls.length, 0)

  // API fetch failure with --force bypassing fresh cache
  io.stderr.length = 0
  mockState.ghApiHandler = () => undefined
  withArgv(['node', 'github-settings.mts', '--force'], () => {
    assert.equal(main({ cacheFile }), 1)
  })
  assert.match(io.stderr.join(''), /Could not fetch repos\/example-org\/vowen/)
})

test('main evaluates findings, runs --fix re-evaluation branches, and writes cache', t => {
  resetMocks()
  const io = captureIo(t)
  const dir = makeTempDir(t)
  const cacheFile = path.join(dir, 'cache.json')

  const apiRepoWithDefaultMissing: RepoApiPayload = {
    default_branch: undefined,
  }
  const protection: BranchProtectionPayload = {
    required_signatures: { enabled: true },
    required_pull_request_reviews: {
      required_approving_review_count: 1,
      dismiss_stale_reviews: true,
    },
    allow_force_pushes: { enabled: false },
    allow_deletions: { enabled: false },
    enforce_admins: { enabled: true },
  }

  // 1. Warnings-only pass (default_branch missing falls back to 'main')
  mockState.ghApiHandler = endpoint => {
    if (endpoint === 'repos/example-org/vowen') {
      return apiRepoWithDefaultMissing
    }
    if (endpoint === 'repos/example-org/vowen/branches/main/protection') {
      return protection
    }
    return undefined
  }
  mockState.evaluateOverride = () => [
    makeSampleFinding({
      rule: 'warn-only',
      severity: 'warn',
      fixable: false,
      fixPatch: undefined,
    }),
  ]
  withArgv(['node', 'github-settings.mts'], () => {
    assert.equal(main({ cacheFile }), 0)
  })
  assert.equal(readCache('example-org/vowen', { cacheFile })?.pass, true)

  // 2. --fix when PATCH fails (fixedCount === 0, skips re-fetch)
  mockState.ghApiHandler = (endpoint, options) => {
    if (options?.method === 'PATCH') {
      return undefined
    }
    if (endpoint === 'repos/example-org/vowen') {
      return { default_branch: 'main' }
    }
    return protection
  }
  mockState.evaluateOverride = () => [makeSampleFinding({ severity: 'error' })]
  withArgv(['node', 'github-settings.mts', '--fix'], () => {
    assert.equal(main({ cacheFile }), 1)
  })
  assert.equal(readCache('example-org/vowen', { cacheFile })?.pass, false)

  // 3. --fix when PATCH succeeds and re-fetch succeeds -> re-evaluates to clean pass
  let repoGets = 0
  mockState.ghApiHandler = (endpoint, options) => {
    if (options?.method === 'PATCH') {
      return {}
    }
    if (endpoint === 'repos/example-org/vowen') {
      repoGets += 1
      return { default_branch: 'main', has_wiki: repoGets <= 1 }
    }
    return protection
  }
  mockState.evaluateOverride = (_repo, apiRepo) =>
    apiRepo.has_wiki === false ? [] : [makeSampleFinding({ severity: 'error' })]
  withArgv(['node', 'github-settings.mts', '--fix'], () => {
    assert.equal(main({ cacheFile }), 0)
  })
  assert.equal(repoGets, 2)
  assert.equal(readCache('example-org/vowen', { cacheFile })?.pass, true)

  // 4. --fix when PATCH succeeds but re-fetch returns undefined (keeps prior findings)
  repoGets = 0
  mockState.ghApiHandler = (endpoint, options) => {
    if (options?.method === 'PATCH') {
      return {}
    }
    if (endpoint === 'repos/example-org/vowen') {
      repoGets += 1
      return repoGets === 1 ? { default_branch: 'main' } : undefined
    }
    return protection
  }
  mockState.evaluateOverride = () => [makeSampleFinding({ severity: 'error' })]
  withArgv(['node', 'github-settings.mts', '--fix'], () => {
    assert.equal(main({ cacheFile }), 1)
  })
  assert.equal(repoGets, 2)

  // 5. main() without options uses mocked default CACHE_FILE (in tmpdir)
  mockState.evaluateOverride = () => []
  mockState.ghApiHandler = endpoint =>
    endpoint === 'repos/example-org/vowen'
      ? { default_branch: 'main' }
      : protection
  io.stdout.length = 0
  withArgv(['node', 'github-settings.mts', '--force', '--json'], () => {
    assert.equal(main(), 0)
  })
  assert.equal(
    (JSON.parse(io.stdout.join('')) as { repo: string }).repo,
    'example-org/vowen',
  )
})

test('CLI entrypoint executes fail-soft via node --import registerHooks', t => {
  const dir = makeTempDir(t)
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
const targetUrl = ${JSON.stringify(TARGET_URL)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export const VOWEN_CACHE_DIR = ' + ${JSON.stringify(JSON.stringify(dir))},
      }
    }
    if (url === 'mock:cli-ci') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isCI() { return true }',
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:cli-paths' }
      }
      if (specifier === '../env/ci.mts') {
        return { shortCircuit: true, url: 'mock:cli-ci' }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const describeRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, GITHUB_SETTINGS_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(manifest.name, 'github-settings.mts')

  const ciRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, GITHUB_SETTINGS_PATH],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(ciRun.status, 0, ciRun.stderr)
  assert.equal(
    existsSync(path.join(dir, 'vowen-lint-github-settings.json')),
    false,
  )
})
