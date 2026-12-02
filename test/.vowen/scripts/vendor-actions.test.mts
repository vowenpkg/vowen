import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  existsSync,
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
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPTS_DIR = fileURLToPath(
  new URL('../../../.vowen/scripts', import.meta.url),
)
const VENDOR_ACTIONS_PATH = path.join(SCRIPTS_DIR, 'vendor-actions.mts')
const VENDOR_ACTIONS_URL = pathToFileURL(VENDOR_ACTIONS_PATH).href
const ACTION_PORT_MAP_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'github/action-port-map.mts'),
).href
const MIRROR_LOCK_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'fs/mirror-lock.mts'),
).href
const MOCK_QUERY = '?vendor-actions-test-mock=1'

interface SpawnSyncMockResult {
  status: number | null
  stdout?: string | Buffer | null | undefined
  stderr?: string | Buffer | null | undefined
}

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'warn'
  message: string
}

interface CompositePortEntry {
  upstream: string
  portedAt: string
  portedSha?: string
}

interface MockState {
  repoRoot: string
  logs: LogEntry[]
  spawnSync?:
    | ((
        command: string,
        args: readonly string[],
        options: Record<string, unknown>,
      ) => SpawnSyncMockResult)
    | undefined
  scriptStdio?: ((stdio: unknown) => unknown) | undefined
  compositeActionPorts?:
    | Readonly<Record<string, readonly CompositePortEntry[]>>
    | undefined
  writeThroughMirrorLock?:
    | ((filePath: string, data: string) => void)
    | undefined
}

const testRepoRoot = mkdtempSync(path.join(os.tmpdir(), 'vendor-actions-repo-'))
const testGitmodulesPath = path.join(testRepoRoot, '.gitmodules')

const MOCK_KEY = Symbol.for('vowen.test.vendorActionsMocks')
const mockState: MockState = {
  logs: [],
  repoRoot: testRepoRoot,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_SPECIFIERS = new Map<string, string>([
  [
    './process/child-process.mts',
    `
const state = globalThis[Symbol.for('vowen.test.vendorActionsMocks')]
export function spawnSync(command, args = [], options = {}) {
  if (!state.spawnSync) {
    throw new Error('Unexpected unmocked spawnSync: ' + command + ' ' + args.join(' '))
  }
  return state.spawnSync(command, args, options)
}
`,
  ],
  [
    './process/script-output.mts',
    `
const state = globalThis[Symbol.for('vowen.test.vendorActionsMocks')]
export function getScriptLogger() {
  return {
    info: message => state.logs.push({ level: 'info', message }),
    log: message => state.logs.push({ level: 'log', message }),
    warn: message => state.logs.push({ level: 'warn', message }),
    error: message => state.logs.push({ level: 'error', message }),
    fail: message => state.logs.push({ level: 'fail', message }),
  }
}
export function scriptStdio(stdio) {
  return state.scriptStdio ? state.scriptStdio(stdio) : stdio
}
`,
  ],
  [
    './paths.mts',
    `
const state = globalThis[Symbol.for('vowen.test.vendorActionsMocks')]
export const REPO_ROOT = state.repoRoot
`,
  ],
  [
    './github/action-port-map.mts',
    `
import * as real from ${JSON.stringify(ACTION_PORT_MAP_URL)}
const state = globalThis[Symbol.for('vowen.test.vendorActionsMocks')]
export const portedUpstreams = real.portedUpstreams
export const upstreamSubmoduleName = real.upstreamSubmoduleName
export const COMPOSITE_ACTION_PORTS = new Proxy(real.COMPOSITE_ACTION_PORTS, {
  get(target, prop) {
    const map = state.compositeActionPorts ?? target
    return Reflect.get(map, prop, map)
  },
  ownKeys(target) {
    const map = state.compositeActionPorts ?? target
    return Reflect.ownKeys(map)
  },
  getOwnPropertyDescriptor(target, prop) {
    const map = state.compositeActionPorts ?? target
    return Reflect.getOwnPropertyDescriptor(map, prop)
  },
})
`,
  ],
  [
    './fs/mirror-lock.mts',
    `
import * as real from ${JSON.stringify(MIRROR_LOCK_URL)}
const state = globalThis[Symbol.for('vowen.test.vendorActionsMocks')]
export function writeThroughMirrorLock(filePath, data) {
  if (state.writeThroughMirrorLock) {
    return state.writeThroughMirrorLock(filePath, data)
  }
  return real.writeThroughMirrorLock(filePath, data)
}
`,
  ],
])

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === VENDOR_ACTIONS_URL &&
      MOCK_SPECIFIERS.has(specifier)
    ) {
      const resolved = nextResolve(specifier, context)
      return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith(MOCK_QUERY)) {
      const cleanUrl = url.slice(0, -MOCK_QUERY.length)
      for (const [specifier, source] of MOCK_SPECIFIERS) {
        const expected = pathToFileURL(path.join(SCRIPTS_DIR, specifier)).href
        if (cleanUrl === expected) {
          return {
            format: 'module',
            shortCircuit: true,
            source,
          }
        }
      }
    }
    return nextLoad(url, context)
  },
})

const vendorActions = await import('../../../.vowen/scripts/vendor-actions.mts')
const {
  NO_RELEASE_TAG_UPSTREAMS,
  SCRIPT_META,
  UNMANAGED_UPSTREAMS,
  VENDORED_ACTIONS,
  blockFor,
  currentPin,
  extractActionSlugs,
  ghApi,
  ghApiOptional,
  hasReleaseFreshnessSignal,
  isNotFoundError,
  isSoaked,
  main,
  missingUsesEntries,
  pruneOrphanUpstreams,
  resolveBranchPin,
  resolveLatest,
  resolveReviewedReleasePin,
  reviewedBranchPin,
  reviewedReleaseTag,
  runCheck,
  runWrite,
  upsertAll,
  vendoringEnrolled,
} = vendorActions

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(testRepoRoot, { recursive: true, force: true })
})

function resetState(t: test.TestContext): void {
  mockState.logs.length = 0
  mockState.spawnSync = undefined
  mockState.scriptStdio = undefined
  mockState.compositeActionPorts = undefined
  mockState.writeThroughMirrorLock = undefined
  rmSync(testGitmodulesPath, { force: true })
  const originalArgv = process.argv
  const originalExitCode = process.exitCode
  t.after(() => {
    process.argv = originalArgv
    process.exitCode = originalExitCode
    rmSync(testGitmodulesPath, { force: true })
  })
}

function shaFor(slug: string, suffix = 'a'): string {
  const clean = slug.replace(/[^a-z0-9]/giu, '').toLowerCase()
  return `${clean}${suffix.repeat(40)}`.slice(0, 40)
}

test('importing vendor-actions.mts as a non-main module has no side effects', () => {
  assert.equal(process.exitCode, undefined)
  assert.ok(VENDORED_ACTIONS.includes('actions/checkout'))
  assert.ok(VENDORED_ACTIONS.includes('actions/toolkit'))
  assert.deepEqual(UNMANAGED_UPSTREAMS, [
    'upstream/chapter-tgz',
    'upstream/perry',
  ])
  assert.match(SCRIPT_META.describe, /GitHub Actions/)
})

test('extractActionSlugs extracts sorted unique owner/repo slugs and skips local paths', () => {
  const yml = `
steps:
  - uses: ./local-composite
  - uses: actions/checkout@v4
  - uses: github/codeql-action/upload-sarif@v3
    with: {}
    uses: actions/checkout@v5
  - uses: actions/setup-node@v4
`
  assert.deepEqual(extractActionSlugs(yml), [
    'actions/checkout',
    'actions/setup-node',
    'github/codeql-action',
  ])
  assert.deepEqual(extractActionSlugs('uses: ./only-local\n'), [])
})

test('missingUsesEntries compares referenced slugs against default and custom declared sets', () => {
  assert.deepEqual(
    missingUsesEntries(['actions/checkout', 'owner/missing', 'owner/missing']),
    ['owner/missing'],
  )
  assert.deepEqual(
    missingUsesEntries(['b/two', 'a/one', 'c/three'], {
      declared: ['a/one'],
    }),
    ['b/two', 'c/three'],
  )
  assert.deepEqual(missingUsesEntries(['a/one'], { declared: ['a/one'] }), [])
})

test('isNotFoundError recognizes HTTP 404 and Not Found errors only', () => {
  assert.equal(isNotFoundError('gh: Not Found (HTTP 404)'), true)
  assert.equal(isNotFoundError('Not Found'), true)
  assert.equal(isNotFoundError('HTTP 404'), true)
  assert.equal(isNotFoundError('HTTP 500 Internal Server Error'), false)
  assert.equal(isNotFoundError(''), false)
})

test('ghApiOptional returns trimmed stdout, undefined on 404, and throws on other failures', t => {
  resetState(t)

  mockState.spawnSync = (_cmd, args) => {
    assert.deepEqual(args, ['api', 'repos/a/b/releases/latest', '--jq', '.tag'])
    return { status: 0, stdout: '  v1.2.3\n' }
  }
  assert.equal(ghApiOptional('repos/a/b/releases/latest', '.tag'), 'v1.2.3')

  mockState.spawnSync = () => ({ status: 0, stdout: null })
  assert.equal(ghApiOptional('repos/a/b', '.tag'), '')

  mockState.spawnSync = () => ({
    status: 1,
    stderr: 'gh: Not Found (HTTP 404)',
  })
  assert.equal(ghApiOptional('repos/a/b/releases/latest', '.tag'), undefined)

  mockState.spawnSync = () => ({
    status: null,
    stderr: undefined,
  })
  assert.throws(
    () => ghApiOptional('repos/a/b/releases/latest', '.tag'),
    /gh api repos\/a\/b\/releases\/latest failed[\s\S]*exit \? -/,
  )
})

test('ghApi handles string/buffer stdout and throws detailed error on non-zero exit', t => {
  resetState(t)

  mockState.spawnSync = () => ({ status: 0, stdout: '  main \n' })
  assert.equal(ghApi('repos/a/b', '.default_branch'), 'main')

  mockState.spawnSync = () => ({
    status: 0,
    stdout: Buffer.from('  v2.0.0\n'),
  })
  assert.equal(ghApi('repos/a/b', '.tag'), 'v2.0.0')

  mockState.spawnSync = () => ({ status: 0, stdout: undefined })
  assert.equal(ghApi('repos/a/b', '.tag'), '')

  mockState.spawnSync = () => ({ status: 2, stderr: 'rate limited\n' })
  assert.throws(() => ghApi('repos/a/b', '.tag'), /exit 2 — rate limited/)

  mockState.spawnSync = () => ({ status: null, stderr: null })
  assert.throws(() => ghApi('repos/a/b', '.tag'), /exit \? —/)
})

test('isSoaked checks soak age and rejects invalid timestamps', () => {
  const now = Date.UTC(2026, 6, 20, 0, 0, 0)
  const dayMs = 24 * 60 * 60 * 1000
  const exactTenDays = new Date(now - 10 * dayMs).toISOString()
  const older = new Date(now - 15 * dayMs).toISOString()
  const newer = new Date(now - 2 * dayMs).toISOString()

  assert.equal(isSoaked('', now), false)
  assert.equal(isSoaked('not-a-timestamp', now), false)
  assert.equal(isSoaked(exactTenDays, now, 10), true)
  assert.equal(isSoaked(older, now), true)
  assert.equal(isSoaked(newer, now, 10), false)
})

test('reviewedBranchPin and reviewedReleaseTag inspect port maps including conflict cases', () => {
  const tk = reviewedBranchPin('actions/toolkit')
  assert.ok(tk)
  assert.equal(tk.branch, 'main')

  assert.equal(reviewedBranchPin('actions/checkout'), undefined)

  const conflictedBranchMap = {
    a: [{ portedAt: 'main', portedSha: '1111', upstream: 'x/y' }],
    b: [{ portedAt: 'main', portedSha: '2222', upstream: 'x/y' }],
  }
  assert.equal(reviewedBranchPin('x/y', conflictedBranchMap), undefined)

  assert.equal(reviewedReleaseTag('actions/create-github-app-token'), 'v3.3.0')
  assert.equal(reviewedReleaseTag('actions/toolkit'), undefined)

  const conflictedTagMap = {
    a: [{ portedAt: 'v1.0.0', upstream: 'x/z' }],
    b: [{ portedAt: 'v2.0.0', upstream: 'x/z' }],
  }
  assert.equal(reviewedReleaseTag('x/z', conflictedTagMap), undefined)
})

test('resolveReviewedReleasePin resolves annotated tags, lightweight tags, and missing ports', t => {
  resetState(t)

  assert.equal(resolveReviewedReleasePin('unported/action'), undefined)

  const annotatedPin = resolveReviewedReleasePin(
    'actions/checkout',
    (endpoint, jq) => {
      if (endpoint.includes('/git/ref/tags/') && jq === '.object.type') {
        return 'tag'
      }
      if (endpoint.includes('/git/ref/tags/') && jq === '.object.sha') {
        return 'tag-obj-sha'
      }
      if (endpoint === 'repos/actions/checkout/git/tags/tag-obj-sha') {
        return 'commit-sha-123'
      }
      throw new Error(`Unexpected endpoint: ${endpoint} ${jq}`)
    },
  )
  assert.deepEqual(annotatedPin, {
    sha: 'commit-sha-123',
    slug: 'actions/checkout',
    tag: 'v7.0.1',
  })

  mockState.spawnSync = (_cmd, args) => {
    const endpoint = args[1] ?? ''
    const jq = args[3] ?? ''
    if (endpoint.includes('/git/ref/tags/') && jq === '.object.type') {
      return { status: 0, stdout: 'commit' }
    }
    if (endpoint.includes('/git/ref/tags/') && jq === '.object.sha') {
      return { status: 0, stdout: 'lightweight-sha' }
    }
    throw new Error(`Unexpected gh call: ${endpoint} ${jq}`)
  }
  const lightweightPin = resolveReviewedReleasePin(
    'softprops/action-gh-release',
  )
  assert.deepEqual(lightweightPin, {
    sha: 'lightweight-sha',
    slug: 'softprops/action-gh-release',
    tag: 'v3.0.4',
  })
})

test('resolveBranchPin handles reviewed ports, API fallback, and empty API responses', t => {
  resetState(t)

  const reviewed = resolveBranchPin('actions/toolkit')
  assert.ok(reviewed)
  assert.equal(
    reviewed.noReleaseTag,
    NO_RELEASE_TAG_UPSTREAMS['actions/toolkit'],
  )
  assert.equal(reviewed.tag, 'main')

  mockState.spawnSync = (_cmd, args) => {
    const endpoint = args[1] ?? ''
    if (endpoint === 'repos/custom/no-branch') {
      return { status: 0, stdout: '' }
    }
    if (endpoint === 'repos/custom/no-sha') {
      return { status: 0, stdout: 'main' }
    }
    if (endpoint === 'repos/custom/no-sha/commits/main') {
      return { status: 0, stdout: '' }
    }
    if (endpoint === 'repos/custom/ok') {
      return { status: 0, stdout: 'trunk' }
    }
    if (endpoint === 'repos/custom/ok/commits/trunk') {
      return { status: 0, stdout: 'deadbeef00' }
    }
    throw new Error(`Unexpected gh call: ${endpoint}`)
  }

  assert.equal(resolveBranchPin('custom/no-branch'), undefined)
  assert.equal(resolveBranchPin('custom/no-sha'), undefined)
  assert.deepEqual(resolveBranchPin('custom/ok'), {
    noReleaseTag: undefined,
    sha: 'deadbeef00',
    slug: 'custom/ok',
    tag: 'trunk',
  })
})

test('resolveLatest handles 404, missing tag, unsoaked release, annotated tag, and lightweight tag', t => {
  resetState(t)
  const oldIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
  const freshIso = new Date(Date.now() - 1000).toISOString()

  mockState.spawnSync = () => ({ status: 1, stderr: 'HTTP 404' })
  assert.equal(resolveLatest('actions/checkout'), undefined)

  mockState.spawnSync = () => ({ status: 0, stdout: '' })
  assert.equal(resolveLatest('actions/checkout'), undefined)

  mockState.spawnSync = () => ({ status: 0, stdout: `v9.0.0\t${freshIso}` })
  assert.equal(resolveLatest('actions/checkout'), undefined)

  mockState.spawnSync = (_cmd, args) => {
    const endpoint = args[1] ?? ''
    const jq = args[3] ?? ''
    if (endpoint.endsWith('/releases/latest')) {
      return { status: 0, stdout: `v7.0.1\t${oldIso}` }
    }
    if (endpoint.includes('/git/ref/tags/') && jq === '.object.type') {
      return { status: 0, stdout: 'tag' }
    }
    if (endpoint.includes('/git/ref/tags/') && jq === '.object.sha') {
      return { status: 0, stdout: 'tag-obj-1' }
    }
    if (endpoint === 'repos/actions/checkout/git/tags/tag-obj-1') {
      return { status: 0, stdout: 'commit-1' }
    }
    throw new Error(`Unexpected gh call: ${endpoint} ${jq}`)
  }
  assert.deepEqual(resolveLatest('actions/checkout'), {
    sha: 'commit-1',
    slug: 'actions/checkout',
    tag: 'v7.0.1',
  })

  mockState.spawnSync = (_cmd, args) => {
    const endpoint = args[1] ?? ''
    const jq = args[3] ?? ''
    if (endpoint.endsWith('/releases/latest')) {
      return { status: 0, stdout: `v1.0.0\t${oldIso}` }
    }
    if (endpoint.includes('/git/ref/tags/') && jq === '.object.type') {
      return { status: 0, stdout: 'commit' }
    }
    if (endpoint.includes('/git/ref/tags/') && jq === '.object.sha') {
      return { status: 0, stdout: 'commit-light' }
    }
    throw new Error(`Unexpected gh call: ${endpoint} ${jq}`)
  }
  assert.deepEqual(resolveLatest('actions/cache'), {
    sha: 'commit-light',
    slug: 'actions/cache',
    tag: 'v1.0.0',
  })
})

test('hasReleaseFreshnessSignal distinguishes release-tagged vs branch-pinned upstreams', () => {
  assert.equal(hasReleaseFreshnessSignal('actions/toolkit'), false)
  assert.equal(hasReleaseFreshnessSignal('dtolnay/rust-toolchain'), false)
  assert.equal(hasReleaseFreshnessSignal('actions/checkout'), true)
})

test('blockFor formats submodule blocks with and without noReleaseTag annotations', () => {
  const tagBlock = blockFor({
    sha: 'abc123',
    slug: 'actions/checkout',
    tag: 'v7.0.1',
  })
  assert.ok(tagBlock.startsWith('# actions-checkout-v7.0.1\n'))
  assert.ok(!tagBlock.includes('# no-release-tag:'))
  assert.ok(tagBlock.includes('\tref = abc123'))
  assert.ok(tagBlock.includes('\tbranch = v7.0.1'))

  const branchBlock = blockFor({
    noReleaseTag: 'monorepo pin',
    sha: 'def456',
    slug: 'actions/toolkit',
    tag: 'main',
  })
  assert.ok(
    branchBlock.startsWith(
      '# no-release-tag: monorepo pin\n# actions-toolkit-main\n',
    ),
  )
})

test('currentPin parses ref and branch from .gitmodules and handles missing blocks or keys', () => {
  assert.equal(currentPin('', 'actions/checkout'), undefined)

  const sample = [
    '[submodule "upstream/actions-checkout"]',
    '\tignore = dirty',
    '\tref = sha-checkout',
    '\tbranch = v7.0.1',
    '[submodule "upstream/actions-cache"]',
    '\tignore = dirty',
    '[submodule "other/thing"]',
    '\tref = sha-other',
  ].join('\r\n')

  assert.deepEqual(currentPin(sample, 'actions/checkout'), {
    branch: 'v7.0.1',
    ref: 'sha-checkout',
  })
  assert.deepEqual(currentPin(sample, 'actions/cache'), {
    branch: '',
    ref: '',
  })
})

test('vendoringEnrolled reflects .gitmodules presence and vendored submodule entries', t => {
  resetState(t)

  assert.equal(vendoringEnrolled(), false)

  writeFileSync(
    testGitmodulesPath,
    '[submodule "upstream/chapter-tgz"]\n\tpath = upstream/chapter-tgz\n',
  )
  assert.equal(vendoringEnrolled(), false)

  writeFileSync(
    testGitmodulesPath,
    '[submodule "upstream/actions-checkout"]\n\tref = 123\n\tbranch = v7.0.1\n',
  )
  assert.equal(vendoringEnrolled(), true)
})

test('upsertAll updates existing blocks in place and appends new blocks cleanly', () => {
  const initial = [
    '[submodule "upstream/actions-checkout"]',
    '\tref = old1',
    '\tbranch = v1',
    '',
    '',
    '# actions-cache-v3 sha256:000',
    '[submodule "upstream/actions-cache"]',
    '\tignore = dirty',
    '\tref = old2',
    '\tbranch = v3',
    '',
    '[submodule "upstream/perry"]',
    '\tpath = upstream/perry',
    '',
  ].join('\n')

  const updated = upsertAll(initial, [
    { sha: 'new1', slug: 'actions/checkout', tag: 'v7.0.1' },
    { sha: 'new2', slug: 'actions/cache', tag: 'v4.0.0' },
    { sha: 'new3', slug: 'actions/setup-node', tag: 'v4.1.0' },
  ])

  assert.deepEqual(currentPin(updated, 'actions/checkout'), {
    branch: 'v7.0.1',
    ref: 'new1',
  })
  assert.deepEqual(currentPin(updated, 'actions/cache'), {
    branch: 'v4.0.0',
    ref: 'new2',
  })
  assert.deepEqual(currentPin(updated, 'actions/setup-node'), {
    branch: 'v4.1.0',
    ref: 'new3',
  })
  assert.ok(updated.includes('[submodule "upstream/perry"]'))
  assert.equal(/\n{3,}/.test(updated), false)
})

test('pruneOrphanUpstreams removes retired upstream blocks while preserving kept, unmanaged, and non-upstream blocks', () => {
  const gm = [
    '[submodule "upstream/retired-one"]',
    '\tpath = upstream/retired-one',
    '',
    '# retired-two-v1 sha256:abc',
    '[submodule "upstream/retired-two"]',
    '\tpath = upstream/retired-two',
    '',
    '[submodule "upstream/chapter-tgz"]',
    '\tpath = upstream/chapter-tgz',
    '',
    '# actions-checkout-v7.0.1',
    '[submodule "upstream/actions-checkout"]',
    '\tpath = upstream/actions-checkout',
    '',
    '[submodule "vendor/local"]',
    '\tpath = vendor/local',
    '',
    '# retired-three-v2',
    '[submodule "upstream/retired-three"]',
    '\tpath = upstream/retired-three',
    '',
  ].join('\n')

  const { pruned, text } = pruneOrphanUpstreams(gm, ['actions/checkout'])
  assert.deepEqual(pruned, [
    'upstream/retired-one',
    'upstream/retired-two',
    'upstream/retired-three',
  ])
  assert.ok(!text.includes('retired-one'))
  assert.ok(!text.includes('retired-two'))
  assert.ok(!text.includes('retired-three'))
  assert.ok(text.includes('[submodule "upstream/chapter-tgz"]'))
  assert.ok(text.includes('[submodule "upstream/actions-checkout"]'))
  assert.ok(text.includes('[submodule "vendor/local"]'))
})

test('runCheck returns 1 when .gitmodules is missing', t => {
  resetState(t)

  assert.equal(runCheck(), 1)
  assert.deepEqual(mockState.logs, [
    {
      level: 'error',
      message: '[vendor-actions] .gitmodules is missing.',
    },
  ])
})

test('runCheck returns 0 when all soaked vendored actions match latest', t => {
  resetState(t)
  const oldIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()

  const blocks = VENDORED_ACTIONS.filter(slug =>
    hasReleaseFreshnessSignal(slug),
  ).map(slug =>
    blockFor({
      sha: shaFor(slug),
      slug,
      tag: 'v1.0.0',
    }),
  )
  writeFileSync(testGitmodulesPath, `${blocks.join('\n\n')}\n`)

  mockState.spawnSync = (_cmd, args) => {
    const endpoint = args[1] ?? ''
    const jq = args[3] ?? ''
    const match = /^repos\/([^/]+\/[^/]+)\//.exec(endpoint)
    const slug = match?.[1] ?? ''
    if (slug === 'actions/attest') {
      return { status: 1, stderr: 'Not Found' }
    }
    if (endpoint.endsWith('/releases/latest')) {
      return { status: 0, stdout: `v1.0.0\t${oldIso}` }
    }
    if (jq === '.object.type') {
      return { status: 0, stdout: 'commit' }
    }
    if (jq === '.object.sha') {
      return { status: 0, stdout: shaFor(slug) }
    }
    throw new Error(`Unexpected gh call: ${endpoint} ${jq}`)
  }

  assert.equal(runCheck(), 0)
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'log' &&
        entry.message.includes(
          'all vendored actions pin their latest soaked release',
        ),
    ),
  )
})

test('runCheck reports unvendored and behind actions and returns 1', t => {
  resetState(t)
  const oldIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()

  writeFileSync(
    testGitmodulesPath,
    blockFor({
      sha: '0000000000000000000000000000000000000000',
      slug: 'actions/checkout',
      tag: 'v6.0.0',
    }),
  )

  mockState.spawnSync = (_cmd, args) => {
    const endpoint = args[1] ?? ''
    const jq = args[3] ?? ''
    if (endpoint.startsWith('repos/actions/checkout/')) {
      if (endpoint.endsWith('/releases/latest')) {
        return { status: 0, stdout: `v7.0.1\t${oldIso}` }
      }
      if (jq === '.object.type') {
        return { status: 0, stdout: 'commit' }
      }
      return { status: 0, stdout: shaFor('actions/checkout', 'b') }
    }
    if (endpoint.startsWith('repos/actions/cache/')) {
      if (endpoint.endsWith('/releases/latest')) {
        return { status: 0, stdout: `v4.0.0\t${oldIso}` }
      }
      if (jq === '.object.type') {
        return { status: 0, stdout: 'commit' }
      }
      return { status: 0, stdout: shaFor('actions/cache', 'c') }
    }
    return { status: 1, stderr: 'HTTP 404' }
  }

  assert.equal(runCheck(), 1)
  const err =
    mockState.logs.find(entry => entry.level === 'error')?.message ?? ''
  assert.match(err, /2 vendored action\(s\) behind latest/)
  assert.match(err, /actions\/checkout: v6\.0\.0 @ 000000000 → v7\.0\.1 @/)
  assert.match(err, /actions\/cache: not vendored \(latest v4\.0\.0\)/)
})

test('runWrite handles missing .gitmodules, existing branch pins, unsoaked releases, orphans, and hash stamping', t => {
  resetState(t)
  const oldIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()

  let stampArgs: readonly string[] = []
  mockState.spawnSync = (cmd, args) => {
    if (cmd === process.execPath) {
      stampArgs = args
      return { status: 0, stdout: '' }
    }
    const endpoint = args[1] ?? ''
    const jq = args[3] ?? ''
    const match = /^repos\/([^/]+\/[^/]+)(?:\/|$)/.exec(endpoint)
    const slug = match?.[1] ?? ''
    if (slug === 'actions/attest') {
      return { status: 1, stderr: 'HTTP 404' }
    }
    if (endpoint.endsWith('/releases/latest')) {
      return { status: 0, stdout: `v2.0.0\t${oldIso}` }
    }
    if (jq === '.object.type') {
      return { status: 0, stdout: 'commit' }
    }
    if (jq === '.object.sha') {
      return { status: 0, stdout: shaFor(slug) }
    }
    throw new Error(`Unexpected spawnSync: ${cmd} ${args.join(' ')}`)
  }

  assert.equal(runWrite(), 0)
  assert.equal(existsSync(testGitmodulesPath), true)
  assert.equal(stampArgs[1], '--write')
  assert.equal(stampArgs[2], testGitmodulesPath)
  const writtenFirst = readFileSync(testGitmodulesPath, 'utf8')
  assert.ok(writtenFirst.includes('[submodule "upstream/actions-toolkit"]'))
  assert.ok(writtenFirst.includes('[submodule "upstream/actions-checkout"]'))
  assert.ok(
    mockState.logs.some(entry =>
      entry.message.includes(
        'Warning: actions/attest: latest release has not soaked yet',
      ),
    ),
  )

  // Second run with existing branch pins, an existing release pin, and an orphan block.
  mockState.logs.length = 0
  writeFileSync(
    testGitmodulesPath,
    `${writtenFirst}\n[submodule "upstream/orphan-old"]\n\tpath = upstream/orphan-old\n`,
  )
  assert.equal(runWrite(), 0)
  const writtenSecond = readFileSync(testGitmodulesPath, 'utf8')
  assert.ok(!writtenSecond.includes('orphan-old'))
  assert.ok(
    mockState.logs.some(entry =>
      entry.message.includes(
        'actions/toolkit → branch pin stands (no release tag)',
      ),
    ),
  )
  assert.ok(
    mockState.logs.some(entry =>
      entry.message.includes(
        'upstream/orphan-old → pruned, no longer vendored',
      ),
    ),
  )
  assert.ok(
    mockState.logs.some(entry =>
      entry.message.includes(', pruned 1; hashes stamped.'),
    ),
  )
})

test('runWrite logs warning when branch pin cannot resolve and throws when stampHashes fails', t => {
  resetState(t)
  mockState.compositeActionPorts = {}

  mockState.spawnSync = (cmd, args) => {
    if (cmd === process.execPath) {
      return { status: null }
    }
    const endpoint = args[1] ?? ''
    if (
      endpoint === 'repos/actions/toolkit' ||
      endpoint === 'repos/dtolnay/rust-toolchain'
    ) {
      return { status: 0, stdout: '' }
    }
    return { status: 1, stderr: 'HTTP 404' }
  }

  assert.throws(
    () => runWrite(),
    /gen\/gitmodules-hash --write failed \(exit \?\)/,
  )
  assert.ok(
    mockState.logs.some(entry =>
      entry.message.includes(
        'Warning: actions/toolkit: could not resolve a default-branch head.',
      ),
    ),
  )
})

test('main dispatches --check and write modes and catches thrown errors', t => {
  resetState(t)

  process.argv = ['node', VENDOR_ACTIONS_PATH, '--check']
  main()
  assert.equal(process.exitCode, 1)

  mockState.logs.length = 0
  mockState.spawnSync = () => ({ status: 1, stderr: 'network down' })
  process.argv = ['node', VENDOR_ACTIONS_PATH]
  main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'error' && entry.message.includes('network down'),
    ),
  )
})

test('vendor-actions CLI handles --describe --json, --help, and --check via isMainModule', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vendor-actions-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'

const SCRIPTS_DIR = ${JSON.stringify(SCRIPTS_DIR)}
const VENDOR_URL = ${JSON.stringify(VENDOR_ACTIONS_URL)}
const CLI_REPO_ROOT = ${JSON.stringify(dir)}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === VENDOR_URL && specifier === './paths.mts') {
      const resolved = nextResolve(specifier, context)
      return { ...resolved, url: resolved.url + '?cli-mock=1' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith('?cli-mock=1')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export const REPO_ROOT = ' + JSON.stringify(CLI_REPO_ROOT) + '\\n',
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const runCli = (args: string[]) => {
    const env = { ...process.env }
    delete env['NODE_COMPILE_CACHE']
    return nodeSpawnSync(
      process.execPath,
      ['--import', hookPath, VENDOR_ACTIONS_PATH, ...args],
      { cwd: dir, encoding: 'utf8', env },
    )
  }

  const described = runCli(['--describe', '--json'])
  assert.equal(described.status, 0, described.stderr)
  const meta = JSON.parse(described.stdout) as {
    description: string
    name: string
  }
  assert.equal(meta.name, 'vendor-actions.mts')
  assert.match(meta.description, /GitHub Actions/)

  const helped = runCli(['--help'])
  assert.equal(helped.status, 0, helped.stderr)
  assert.match(
    helped.stdout,
    /Usage: node \.vowen\/scripts\/vendor-actions\.mts/,
  )

  const checked = runCli(['--check'])
  assert.equal(checked.status, 1)
  assert.match(checked.stderr, /\.gitmodules is missing/)
})
