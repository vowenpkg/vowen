import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/go-publish.mts', import.meta.url),
)

const tempRepoRoot = mkdtempSync(path.join(os.tmpdir(), 'go-publish-repo-'))

interface LogEntry {
  level: 'error' | 'fail' | 'log' | 'success' | 'warn'
  message: string
}

interface SpawnRecord {
  args: string[]
  cmd: string
  cwd: string
  kind: 'capture' | 'inherit'
}

interface GoPublishMockState {
  authCalls: Array<{ flow: string; requiredScopes: string[] }>
  authError?: Error | undefined
  captureHandler: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => { code: number; stderr: string; stdout: string }
  findGoModFilesHandler: (root: string) => string[]
  httpHandler: (url: string) => Promise<{
    json: <T>() => T
    ok: boolean
    status: number
  }>
  inheritHandler: (cmd: string, args: string[], cwd: string) => number
  logs: LogEntry[]
  rootPath: string
  scriptArgs: string[]
  spawns: SpawnRecord[]
}

const MOCK_KEY = Symbol.for('vowen.test.goPublishMocks')
const mockState: GoPublishMockState = {
  authCalls: [],
  authError: undefined,
  captureHandler: () => ({ code: 1, stdout: '', stderr: '' }),
  findGoModFilesHandler: () => [],
  httpHandler: async () => ({
    ok: true,
    status: 200,
    json: <T,>() => ({ Version: 'v1.2.3' }) as T,
  }),
  inheritHandler: () => 0,
  logs: [],
  rootPath: tempRepoRoot,
  scriptArgs: [],
  spawns: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:go-publish-registry-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.goPublishMocks')]
          export const rootPath = state.rootPath
          export const logger = {
            log: message => state.logs.push({ level: 'log', message }),
            warn: message => state.logs.push({ level: 'warn', message }),
            error: message => state.logs.push({ level: 'error', message }),
            fail: message => state.logs.push({ level: 'fail', message }),
            success: message => state.logs.push({ level: 'success', message }),
          }
          export async function runInherit(cmd, args, cwd) {
            state.spawns.push({ kind: 'inherit', cmd, args, cwd })
            return state.inheritHandler(cmd, args, cwd)
          }
          export async function runCapture(cmd, args, cwd) {
            state.spawns.push({ kind: 'capture', cmd, args, cwd })
            return state.captureHandler(cmd, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:go-publish-update-go') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.goPublishMocks')]
          export function findGoModFiles(root) {
            return state.findGoModFilesHandler(root)
          }
        `,
      }
    }
    if (url === 'mock:go-publish-gh-auth') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.goPublishMocks')]
          export function assertGhAuth(config) {
            state.authCalls.push(config)
            if (state.authError) {
              throw state.authError
            }
          }
        `,
      }
    }
    if (url === 'mock:go-publish-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.goPublishMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
        `,
      }
    }
    if (url === 'mock:go-publish-http-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.goPublishMocks')]
          export async function httpRequest(url) {
            return await state.httpHandler(url)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/go-publish.mts')) {
      if (specifier === './registry/shared.mts') {
        return { shortCircuit: true, url: 'mock:go-publish-registry-shared' }
      }
      if (specifier === './update/go.mts') {
        return { shortCircuit: true, url: 'mock:go-publish-update-go' }
      }
      if (specifier === './registry/gh-auth.mts') {
        return { shortCircuit: true, url: 'mock:go-publish-gh-auth' }
      }
      if (specifier === './process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:go-publish-script-output' }
      }
    }
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/go/shared.mts') &&
      specifier === '../../http-request.mts'
    ) {
      return { shortCircuit: true, url: 'mock:go-publish-http-request' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  buildModuleTag,
  canonicalVersion,
  escapeModulePath,
  formatSummary,
  isValidReleaseTag,
  main,
  majorSuffixError,
  parseModuleDirective,
  parseReleaseTag,
  proxyInfoUrl,
  runGoPublish,
  verifyModuleAvailable,
  versionMajor,
} = await import('../../../.vowen/scripts/go-publish.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
})

function resetMockState() {
  mockState.authCalls.length = 0
  mockState.authError = undefined
  mockState.captureHandler = () => ({ code: 1, stdout: '', stderr: '' })
  mockState.findGoModFilesHandler = () => []
  mockState.httpHandler = async () => ({
    ok: true,
    status: 200,
    json: <T,>() => ({ Version: 'v1.2.3' }) as T,
  })
  mockState.inheritHandler = () => 0
  mockState.logs.length = 0
  mockState.scriptArgs = []
  mockState.spawns.length = 0
}

test('re-exported Go helper functions behave identically to registry/go/shared', () => {
  assert.equal(canonicalVersion('1.2.3'), 'v1.2.3')
  assert.equal(versionMajor('v2.3.4'), 2)
  assert.equal(buildModuleTag('sub', '1.2.3'), 'sub/v1.2.3')
  assert.equal(isValidReleaseTag('sub/v1.2.3'), true)
  assert.deepEqual(parseReleaseTag('sub/v1.2.3'), {
    prefix: 'sub',
    version: 'v1.2.3',
    major: 1,
  })
  assert.equal(
    escapeModulePath('github.com/SocketDev/x'),
    'github.com/!socket!dev/x',
  )
  assert.equal(
    proxyInfoUrl(
      'https://proxy.golang.org',
      'github.com/SocketDev/x',
      'v1.2.3',
    ),
    'https://proxy.golang.org/github.com/!socket!dev/x/@v/v1.2.3.info',
  )
  assert.equal(
    parseModuleDirective('module example.com/pkg\n'),
    'example.com/pkg',
  )
  assert.match(majorSuffixError('example.com/pkg', 2) ?? '', /\/v2/)
  assert.equal(typeof verifyModuleAvailable, 'function')
})

test('formatSummary formats counts for dry-run and apply modes', () => {
  const results = [
    { dir: '.', status: 'published' as const },
    { dir: 'a', status: 'planned' as const },
    { dir: 'b', status: 'skipped' as const },
    { dir: 'c', status: 'failed' as const },
  ]
  assert.equal(
    formatSummary(results, { apply: false }),
    'Go module dry-run summary: 1 published, 1 planned, 1 skipped, 1 failed.',
  )
  assert.equal(
    formatSummary(results, { apply: true }),
    'Go module publish summary: 1 published, 1 planned, 1 skipped, 1 failed.',
  )
})

test('runGoPublish returns [] when no modules are discovered', async () => {
  resetMockState()
  const results = await runGoPublish(
    { apply: false, moduleDirs: [], version: 'v1.0.0' },
    { discoverModuleDirs: () => [] },
  )
  assert.deepEqual(results, [])
  assert.ok(
    mockState.logs.some(l =>
      l.message.includes('no first-party go.mod found — nothing to do.'),
    ),
  )
})

test('runGoPublish plans and handles planning skips/failures across isolated modules', async () => {
  resetMockState()
  const noVer = await runGoPublish(
    { apply: false, moduleDirs: ['.', 'missing'], version: undefined },
    {
      readModulePath: dir => (dir === '.' ? 'example.com/root' : undefined),
    },
  )
  assert.deepEqual(noVer, [
    { dir: '.', status: 'skipped', detail: 'no --version given' },
    { dir: 'missing', status: 'skipped', detail: 'no module directive' },
  ])

  resetMockState()
  const mixed = await runGoPublish(
    {
      apply: false,
      moduleDirs: ['.', 'bad\ndir', 'v2bad', 'throws'],
      version: '1.2.3',
    },
    {
      readModulePath: dir => {
        if (dir === 'throws') {
          throw new Error('disk read failure')
        }
        if (dir === 'v2bad') {
          return 'example.com/mod/v2'
        }
        return 'example.com/mod'
      },
    },
  )
  assert.equal(mixed[0]?.status, 'planned')
  assert.equal(mixed[1]?.status, 'failed')
  assert.equal(mixed[1]?.detail, 'invalid release tag')
  assert.equal(mixed[2]?.status, 'failed')
  assert.match(mixed[2]?.detail ?? '', /must NOT carry a \/vN suffix/)
  assert.equal(mixed[3]?.status, 'failed')
  assert.equal(mixed[3]?.detail, 'disk read failure')

  // Invalid raw version passed directly to runGoPublish.
  resetMockState()
  const invalidVer = await runGoPublish(
    { apply: false, moduleDirs: ['.'], version: 'not-a-semver' },
    { readModulePath: () => 'example.com/mod' },
  )
  assert.deepEqual(invalidVer, [
    { dir: '.', status: 'failed', detail: 'invalid --version' },
  ])
})

test('runGoPublish --apply handles validation, tag/push, verify failures and success', async () => {
  resetMockState()
  const results = await runGoPublish(
    {
      apply: true,
      moduleDirs: ['val-fail', 'push-fail', 'verify-fail', 'ok-mod'],
      version: 'v1.2.3',
    },
    {
      readModulePath: dir => `example.com/${dir}`,
      validate: async dir => (dir === 'val-fail' ? 2 : 0),
      tagAndPush: async tag => (tag.startsWith('push-fail/') ? 3 : 0),
      verify: async modulePath =>
        modulePath.endsWith('verify-fail')
          ? { ok: false, attempts: 1, detail: 'not indexed' }
          : { ok: true, attempts: 1, detail: 'indexed ok' },
    },
  )

  assert.deepEqual(results, [
    { dir: 'val-fail', status: 'failed', detail: 'validation exited 2' },
    { dir: 'push-fail', status: 'failed', detail: 'git tag/push exited 3' },
    { dir: 'verify-fail', status: 'failed', detail: 'not indexed' },
    { dir: 'ok-mod', status: 'published', detail: 'indexed ok' },
  ])
})

test('runGoPublish exercises default discovery, fs read, validate, tagAndPush, and verify', async t => {
  const workDir = path.join(tempRepoRoot, 'defaults-case')
  mkdirSync(path.join(workDir, 'sub'), { recursive: true })
  writeFileSync(path.join(workDir, 'go.mod'), 'module example.com/root\n')
  writeFileSync(path.join(workDir, 'sub', 'go.mod'), 'module example.com/sub\n')
  t.after(() => rmSync(workDir, { recursive: true, force: true }))

  // Update rootPath reference inside mocked module for this test via tempRepoRoot root:
  // defaultReadModulePath joins mockState.rootPath (= tempRepoRoot) + dir + 'go.mod'.
  writeFileSync(path.join(tempRepoRoot, 'go.mod'), 'module example.com/root\n')
  mkdirSync(path.join(tempRepoRoot, 'sub'), { recursive: true })
  writeFileSync(
    path.join(tempRepoRoot, 'sub', 'go.mod'),
    'module example.com/sub\n',
  )
  t.after(() => {
    rmSync(path.join(tempRepoRoot, 'go.mod'), { force: true })
    rmSync(path.join(tempRepoRoot, 'sub'), { recursive: true, force: true })
  })

  // Case 1: full success where tag does not exist locally yet, then exists on second module.
  resetMockState()
  mockState.findGoModFilesHandler = root => [
    path.join(root, 'go.mod'),
    path.join(root, 'sub', 'go.mod'),
    path.join(root, 'absent', 'go.mod'),
  ]
  mockState.captureHandler = (_cmd, args) => {
    // Root tag missing locally -> create + push; sub tag exists locally -> skip tag, push directly.
    const ref = args[3] ?? ''
    return ref === 'refs/tags/v1.2.3'
      ? { code: 1, stdout: '', stderr: '' }
      : { code: 0, stdout: '', stderr: '' }
  }
  const results = await runGoPublish({
    apply: true,
    moduleDirs: [],
    version: '1.2.3',
  })
  assert.deepEqual(results, [
    {
      dir: '.',
      status: 'published',
      detail:
        'example.com/root@v1.2.3 resolved at https://proxy.golang.org/example.com/root/@v/v1.2.3.info',
    },
    {
      dir: 'sub',
      status: 'published',
      detail:
        'example.com/sub@v1.2.3 resolved at https://proxy.golang.org/example.com/sub/@v/v1.2.3.info',
    },
    { dir: 'absent', status: 'skipped', detail: 'no module directive' },
  ])
  assert.ok(
    mockState.logs.some(l =>
      l.message.includes('Tag sub/v1.2.3 already exists locally; pushing'),
    ),
  )

  // Case 2: defaultValidate fails on go vet, then go build, then git tag -a fails.
  resetMockState()
  mockState.inheritHandler = (cmd, args) => {
    if (cmd === 'go' && args[0] === 'vet') {
      return 11
    }
    return 0
  }
  const vetFail = await runGoPublish({
    apply: true,
    moduleDirs: ['.'],
    version: '1.2.3',
  })
  assert.deepEqual(vetFail, [
    { dir: '.', status: 'failed', detail: 'validation exited 11' },
  ])

  resetMockState()
  mockState.inheritHandler = (cmd, args) => {
    if (cmd === 'go' && args[0] === 'build') {
      return 12
    }
    return 0
  }
  const buildFail = await runGoPublish({
    apply: true,
    moduleDirs: ['.'],
    version: '1.2.3',
  })
  assert.deepEqual(buildFail, [
    { dir: '.', status: 'failed', detail: 'validation exited 12' },
  ])

  resetMockState()
  mockState.captureHandler = () => ({ code: 1, stdout: '', stderr: '' })
  mockState.inheritHandler = (cmd, args) => {
    if (cmd === 'git' && args[0] === 'tag') {
      return 13
    }
    return 0
  }
  const tagFail = await runGoPublish({
    apply: true,
    moduleDirs: ['.'],
    version: '1.2.3',
  })
  assert.deepEqual(tagFail, [
    { dir: '.', status: 'failed', detail: 'git tag/push exited 13' },
  ])
})

test('main validates flags, enforces auth, and sets exitCode on failures', async t => {
  const originalExitCode = process.exitCode
  t.after(() => {
    process.exitCode = originalExitCode
  })

  // Invalid --version
  resetMockState()
  mockState.scriptArgs = ['--version', 'bad']
  process.exitCode = undefined
  await main()
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.authCalls.length, 0)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' && l.message.includes('--version must be a plain'),
    ),
  )

  // --apply without --version
  resetMockState()
  mockState.scriptArgs = ['--apply']
  process.exitCode = undefined
  await main()
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.authCalls.length, 0)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('--apply requires --version X.Y.Z'),
    ),
  )

  // Dry-run without --version and with no discovered modules
  resetMockState()
  mockState.scriptArgs = []
  process.exitCode = undefined
  await main()
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(mockState.authCalls, [
    { flow: 'go:publish', requiredScopes: [] },
  ])
  assert.ok(
    mockState.logs.some(l => l.message === 'Go module publish — [dry-run]'),
  )

  // --apply with --module failure propagates exitCode = 1
  writeFileSync(path.join(tempRepoRoot, 'go.mod'), 'module example.com/root\n')
  t.after(() => rmSync(path.join(tempRepoRoot, 'go.mod'), { force: true }))
  resetMockState()
  mockState.scriptArgs = ['--version', '1.2.3', '--module', '.', '--apply']
  mockState.inheritHandler = () => 1
  process.exitCode = undefined
  await main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l => l.message === 'Go module publish — [apply] v1.2.3',
    ),
  )
})

test('CLI supports --describe and --help safely', () => {
  const describeRes = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  assert.match(describeRes.stdout, /publish Go modules/)

  const helpRes = nodeSpawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /--version X\.Y\.Z/)
})
