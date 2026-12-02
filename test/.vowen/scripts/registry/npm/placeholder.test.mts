import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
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

interface LogEntry {
  level: 'error' | 'fail' | 'log' | 'success' | 'warn'
  message: string
}

interface WebAuthCall {
  argv: readonly string[]
  cwd: string
  env: NodeJS.ProcessEnv
  isTty: boolean
  platform: NodeJS.Platform
}

interface PlaceholderMockState {
  logs: LogEntry[]
  webAuthCalls: WebAuthCall[]
  webAuthHandler: (call: WebAuthCall) => Promise<number>
}

const MOCK_KEY = Symbol.for('vowen.test.placeholderMocks')

const mockState: PlaceholderMockState = {
  logs: [],
  webAuthCalls: [],
  webAuthHandler: async () => 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:placeholder-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.placeholderMocks')]
          export const logger = {
            error(message) {
              state.logs.push({ level: 'error', message })
            },
            fail(message) {
              state.logs.push({ level: 'fail', message })
            },
            log(message) {
              state.logs.push({ level: 'log', message })
            },
            success(message) {
              state.logs.push({ level: 'success', message })
            },
            warn(message) {
              state.logs.push({ level: 'warn', message })
            },
          }
        `,
      }
    }
    if (url === 'mock:placeholder-web-auth') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.placeholderMocks')]
          export function runNpmWebAuth(call) {
            state.webAuthCalls.push(call)
            return state.webAuthHandler(call)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/npm/placeholder.mts',
      )
    ) {
      if (specifier === '../shared.mts') {
        return { shortCircuit: true, url: 'mock:placeholder-shared' }
      }
      if (specifier === '../../npm/auth/run.mts') {
        return { shortCircuit: true, url: 'mock:placeholder-web-auth' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const placeholderUrl = new URL(
  '../../../../../.vowen/scripts/registry/npm/placeholder.mts',
  import.meta.url,
)
const SCRIPT_PATH = fileURLToPath(placeholderUrl)
const SCRIPT_URL = placeholderUrl.href

const {
  assemblePlaceholderDir,
  buildPlaceholderPackageJson,
  buildPlaceholderReadme,
  expandNapiFamily,
  formatSummary,
  isValidNpmPackageName,
  main,
  parseArgs,
  placeholderRunnerRefusal,
  runPlaceholder,
} = await import(SCRIPT_URL)

const { ScriptExit } =
  await import('../../../../../.vowen/scripts/process/script-result.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMocks(t: test.TestContext): void {
  const prevCi = process.env.CI
  const prevGh = process.env.GITHUB_ACTIONS
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  mockState.logs = []
  mockState.webAuthCalls = []
  mockState.webAuthHandler = async () => 0
  t.after(() => {
    if (prevCi === undefined) {
      delete process.env.CI
    } else {
      process.env.CI = prevCi
    }
    if (prevGh === undefined) {
      delete process.env.GITHUB_ACTIONS
    } else {
      process.env.GITHUB_ACTIONS = prevGh
    }
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })
}

test('buildPlaceholderPackageJson and buildPlaceholderReadme return reservation shapes', () => {
  assert.deepEqual(buildPlaceholderPackageJson('@vowen/pkg', 'public'), {
    name: '@vowen/pkg',
    version: '0.0.0',
    private: false,
    publishConfig: { access: 'public' },
    files: [],
  })
  assert.deepEqual(buildPlaceholderPackageJson('plain-pkg', 'restricted'), {
    name: 'plain-pkg',
    version: '0.0.0',
    private: false,
    publishConfig: { access: 'restricted' },
    files: [],
  })

  const readme = buildPlaceholderReadme('@vowen/pkg')
  assert.match(readme, /^# @vowen\/pkg\n\n/)
  assert.match(readme, /OIDC\/provenance\)\.\n$/)
})

test('isValidNpmPackageName validates npm naming rules', () => {
  assert.equal(isValidNpmPackageName('pkg'), true)
  assert.equal(isValidNpmPackageName('pkg.one_two-3'), true)
  assert.equal(isValidNpmPackageName('@scope/pkg'), true)
  assert.equal(isValidNpmPackageName('@scope/pkg.node-linux-x64'), true)

  assert.equal(isValidNpmPackageName(123 as unknown as string), false)
  assert.equal(isValidNpmPackageName(''), false)
  assert.equal(isValidNpmPackageName('a'.repeat(215)), false)
  assert.equal(isValidNpmPackageName(' pkg'), false)
  assert.equal(isValidNpmPackageName('pkg '), false)
  assert.equal(isValidNpmPackageName('.pkg'), false)
  assert.equal(isValidNpmPackageName('_pkg'), false)
  assert.equal(isValidNpmPackageName('Upper'), false)
  assert.equal(isValidNpmPackageName('has space'), false)
  assert.equal(isValidNpmPackageName('@scope'), false)
  assert.equal(isValidNpmPackageName('@scope/'), false)
  assert.equal(isValidNpmPackageName('@/pkg'), false)
  assert.equal(isValidNpmPackageName('@scope/.pkg'), false)
})

test('assemblePlaceholderDir writes package.json and README.md in a temp dir', async t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-placeholder-base-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))

  const dir = await assemblePlaceholderDir('@vowen/demo', 'restricted', base)
  assert.equal(path.dirname(dir), base)
  assert.equal(path.basename(dir).startsWith('socket-npm-placeholder-'), true)
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')),
    buildPlaceholderPackageJson('@vowen/demo', 'restricted'),
  )
  assert.equal(
    readFileSync(path.join(dir, 'README.md'), 'utf8'),
    buildPlaceholderReadme('@vowen/demo'),
  )

  const defaultDir = await assemblePlaceholderDir('demo', 'public')
  t.after(() => rmSync(defaultDir, { recursive: true, force: true }))
  assert.equal(path.dirname(defaultDir), os.tmpdir())
  assert.equal(existsSync(path.join(defaultDir, 'package.json')), true)
})

test('placeholderRunnerRefusal detects CI runner environment variables', () => {
  assert.equal(placeholderRunnerRefusal({}), undefined)

  const ciOnly = placeholderRunnerRefusal({ CI: 'true' })
  assert.match(ciOnly ?? '', /LOCAL-ONLY/)
  assert.match(ciOnly ?? '', /has CI set/)

  const both = placeholderRunnerRefusal({ CI: '1', GITHUB_ACTIONS: 'true' })
  assert.match(both ?? '', /has CI, GITHUB_ACTIONS set/)
})

test('formatSummary formats dry-run and publish counts', () => {
  const results = [
    { name: 'a', status: 'published' as const },
    { name: 'b', status: 'planned' as const },
    { name: 'c', status: 'skipped' as const },
    { name: 'd', status: 'failed' as const },
  ]
  assert.equal(
    formatSummary(results, { apply: false }),
    'Placeholder dry-run summary: 1 published, 1 planned, 1 skipped, 1 failed.',
  )
  assert.equal(
    formatSummary(results, { apply: true }),
    'Placeholder publish summary: 1 published, 1 planned, 1 skipped, 1 failed.',
  )
})

test('runPlaceholder handles dry-run, apply outcomes, isolation, and cleanup', async t => {
  resetMocks(t)
  const removed: string[] = []

  const dryResults = await runPlaceholder(
    {
      access: 'public',
      apply: false,
      names: ['Bad Name', 'good-pkg'],
    },
    {
      assembleDir: async name => `/tmp/fake-${name}`,
      removeDir: async dir => {
        removed.push(dir)
      },
    },
  )
  assert.deepEqual(dryResults, [
    {
      name: 'Bad Name',
      status: 'skipped',
      detail: 'invalid npm package name',
    },
    { name: 'good-pkg', status: 'planned' },
  ])
  assert.deepEqual(removed, ['/tmp/fake-good-pkg'])
  assert.ok(mockState.logs.some(entry => entry.level === 'warn'))
  assert.ok(
    mockState.logs.some(
      entry => entry.level === 'log' && entry.message.includes('[dry-run]'),
    ),
  )

  // Apply mode: published, non-zero exit, publishExec throw, assembleDir throw.
  mockState.logs = []
  removed.length = 0
  const applyResults = await runPlaceholder(
    {
      access: 'restricted',
      apply: true,
      names: ['ok-pkg', 'fail-exit', 'throw-exec', 'throw-assemble'],
    },
    {
      assembleDir: async name => {
        if (name === 'throw-assemble') {
          throw new Error('disk full')
        }
        return `/tmp/fake-${name}`
      },
      publishExec: async dir => {
        if (dir.endsWith('fail-exit')) {
          return 2
        }
        if (dir.endsWith('throw-exec')) {
          throw new Error('spawn failed')
        }
        return 0
      },
      removeDir: async dir => {
        removed.push(dir)
      },
    },
  )

  assert.deepEqual(applyResults, [
    { name: 'ok-pkg', status: 'published' },
    { name: 'fail-exit', status: 'failed', detail: 'npm publish exited 2' },
    { name: 'throw-exec', status: 'failed', detail: 'spawn failed' },
    { name: 'throw-assemble', status: 'failed', detail: 'disk full' },
  ])
  assert.deepEqual(removed, [
    '/tmp/fake-ok-pkg',
    '/tmp/fake-fail-exit',
    '/tmp/fake-throw-exec',
  ])
  assert.ok(mockState.logs.some(entry => entry.level === 'success'))
  assert.ok(mockState.logs.some(entry => entry.level === 'fail'))
  assert.ok(mockState.logs.some(entry => entry.level === 'error'))
})

test('runPlaceholder defaultPublishExec and defaultRemoveDir refuse CI and delegate local web auth', async t => {
  resetMocks(t)

  // When CI is set, defaultPublishExec refuses and returns 1 without calling web auth.
  process.env.CI = '1'
  delete process.env.GITHUB_ACTIONS
  const ciResults = await runPlaceholder({
    access: 'public',
    apply: true,
    names: ['local-only-pkg'],
  })
  assert.deepEqual(ciResults, [
    {
      name: 'local-only-pkg',
      status: 'failed',
      detail: 'npm publish exited 1',
    },
  ])
  assert.equal(mockState.webAuthCalls.length, 0)
  assert.ok(
    mockState.logs.some(
      entry => entry.level === 'fail' && entry.message.includes('LOCAL-ONLY'),
    ),
  )

  // When not in CI, defaultPublishExec delegates to runNpmWebAuth and defaultRemoveDir cleans up.
  mockState.logs = []
  delete process.env.CI
  delete process.env.GITHUB_ACTIONS
  let seenDir = ''
  mockState.webAuthHandler = async call => {
    if (call.argv[0] === 'publish') {
      seenDir = call.cwd
      assert.equal(existsSync(path.join(call.cwd, 'package.json')), true)
      assert.equal(existsSync(path.join(call.cwd, 'README.md')), true)
    }
    return 0
  }

  const localResults = await runPlaceholder({
    access: 'public',
    apply: true,
    names: ['@vowen/local-ok'],
  })
  assert.deepEqual(localResults, [
    { name: '@vowen/local-ok', status: 'published' },
  ])
  assert.equal(mockState.webAuthCalls.length, 2)
  assert.deepEqual(mockState.webAuthCalls[0]?.argv, [
    'publish',
    '--access',
    'public',
  ])
  assert.deepEqual(mockState.webAuthCalls[1]?.argv, [
    'access',
    'set',
    'mfa=publish',
    '@vowen/local-ok',
    '--registry=https://registry.npmjs.org/',
  ])
  assert.equal(existsSync(seenDir), false)
})

test('expandNapiFamily expands bare meta selectors and returns undefined for target packages', () => {
  const expanded = expandNapiFamily('@vowen/ajar')
  assert.ok(expanded)
  assert.equal(expanded[0], '@vowen/ajar')
  assert.ok(expanded.length > 1)
  assert.ok(
    expanded.slice(1).every(name => name.startsWith('@vowen/ajar.node-')),
  )

  assert.equal(expandNapiFamily('@vowen/ajar.node-linux-x64'), undefined)
})

test('parseArgs parses flags, expands napi families, and aborts on invalid usage', t => {
  resetMocks(t)

  assert.deepEqual(parseArgs(['pkg-one']), {
    access: 'public',
    apply: false,
    names: ['pkg-one'],
  })
  assert.deepEqual(
    parseArgs(['--apply', '--access', 'restricted', 'one', 'two']),
    {
      access: 'restricted',
      apply: true,
      names: ['one', 'two'],
    },
  )
  assert.deepEqual(parseArgs(['--access=public', 'one']), {
    access: 'public',
    apply: false,
    names: ['one'],
  })
  assert.deepEqual(parseArgs(['--access=restricted', 'one']), {
    access: 'restricted',
    apply: false,
    names: ['one'],
  })

  const expanded = parseArgs(['--napi-family', '@vowen/ajar'])
  assert.equal(expanded.names[0], '@vowen/ajar')
  assert.ok(expanded.names.length > 1)

  assert.throws(
    () => parseArgs(['--access', 'invalid', 'one']),
    err => err instanceof ScriptExit && err.exitCode === 1,
  )
  assert.throws(
    () => parseArgs(['--access']),
    err => err instanceof ScriptExit && err.exitCode === 1,
  )
  assert.throws(
    () => parseArgs(['--unknown', 'one']),
    err => err instanceof ScriptExit && err.exitCode === 1,
  )
  assert.throws(
    () => parseArgs([]),
    err => err instanceof ScriptExit && err.exitCode === 1,
  )
  assert.throws(
    () => parseArgs(['--napi-family', '@vowen/ajar.node-linux-x64']),
    err => err instanceof ScriptExit && err.exitCode === 1,
  )
})

test('main refuses CI runs, runs dry-run locally, and sets exitCode on failure', async t => {
  resetMocks(t)

  process.env.CI = '1'
  delete process.env.GITHUB_ACTIONS
  process.exitCode = undefined
  await main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      entry => entry.level === 'fail' && entry.message.includes('LOCAL-ONLY'),
    ),
  )

  // Local dry-run succeeds with no exitCode mutation.
  mockState.logs = []
  delete process.env.CI
  delete process.env.GITHUB_ACTIONS
  process.exitCode = undefined
  process.argv = ['node', SCRIPT_PATH, 'demo-pkg']
  await main()
  assert.equal(process.exitCode, undefined)
  assert.ok(
    mockState.logs.some(
      entry => entry.level === 'log' && entry.message.includes('[dry-run]'),
    ),
  )

  // Local apply with failure sets process.exitCode = 1.
  mockState.logs = []
  process.exitCode = undefined
  process.argv = ['node', SCRIPT_PATH, 'demo-pkg', '--apply']
  mockState.webAuthHandler = async () => 1
  await main()
  assert.equal(process.exitCode, 1)
})

test('CLI entrypoint responds to --describe --json, --help, and isolated --import runs', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-placeholder-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const describeRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'placeholder.mts')
  assert.match(manifest.description, /name reservations/)

  const helpRun = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /--napi-family/)

  // Execute main via isMainModule with mocked web-auth so no npm process is spawned.
  const webAuthMockPath = path.join(dir, 'web-auth-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    webAuthMockPath,
    'export async function runNpmWebAuth() { return 0 }\n',
    'utf8',
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const scriptUrl = ${JSON.stringify(SCRIPT_URL)}
const mockUrl = ${JSON.stringify(pathToFileURL(webAuthMockPath).href)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === scriptUrl && specifier === '../../npm/auth/run.mts') {
      return { shortCircuit: true, url: mockUrl }
    }
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const env = { ...process.env }
  delete env.CI
  delete env.GITHUB_ACTIONS
  const dryCliRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, 'demo-pkg'],
    { cwd: dir, encoding: 'utf8', env },
  )
  assert.equal(dryCliRun.status, 0, dryCliRun.stderr)
  assert.match(
    dryCliRun.stdout,
    /Placeholder dry-run summary: 0 published, 1 planned, 0 skipped, 0 failed\./,
  )
})
