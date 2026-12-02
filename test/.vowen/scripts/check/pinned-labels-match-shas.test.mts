import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type {
  RefResolver,
  TagPin,
} from '../../../../.vowen/scripts/check/pinned-labels-match-shas.mts'

const TARGET_SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/pinned-labels-match-shas.mts',
    import.meta.url,
  ),
)
const TARGET_SCRIPT_URL = pathToFileURL(TARGET_SCRIPT_PATH).href
const DEFAULT_REPO_ROOT = fileURLToPath(new URL('../../../..', import.meta.url))

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'substep' | 'warn'
  message: string
}

interface DebugEntry {
  args: unknown[]
  namespace: string
}

type SpawnHandler = (
  command: string,
  args: readonly string[],
  options?: unknown,
) => Promise<{ stdout?: string | undefined }>

type SpawnSyncHandler = (
  command: string,
  args: readonly string[],
  options?: unknown,
) => { status: number | null; stdout: string | null }

interface MockState {
  debugs: DebugEntry[]
  logs: LogEntry[]
  repoRoot: string
  spawnHandler: SpawnHandler
  spawnSyncHandler: SpawnSyncHandler
  syncRepoRoot?: (next: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.pinnedLabelsMatchShasMocks')
const mockState: MockState = {
  debugs: [],
  logs: [],
  repoRoot: DEFAULT_REPO_ROOT,
  spawnHandler: async () => ({ stdout: '{}' }),
  spawnSyncHandler: () => ({ status: 0, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pinned-labels-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.pinnedLabelsMatchShasMocks')
          export let REPO_ROOT = globalThis[key].repoRoot
          globalThis[key].syncRepoRoot = next => {
            REPO_ROOT = next
          }
        `,
      }
    }
    if (url === 'mock:pinned-labels-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.pinnedLabelsMatchShasMocks')
          export function spawn(command, args, options) {
            return globalThis[key].spawnHandler(command, args, options)
          }
          export function spawnSync(command, args, options) {
            return globalThis[key].spawnSyncHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:pinned-labels-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.pinnedLabelsMatchShasMocks')
          const emit = (level, message) => {
            globalThis[key].logs.push({ level, message })
          }
          export function getScriptLogger() {
            return {
              info: m => emit('info', m),
              log: m => emit('log', m),
              warn: m => emit('warn', m),
              error: m => emit('error', m),
              fail: m => emit('fail', m),
              substep: m => emit('substep', m),
            }
          }
        `,
      }
    }
    if (url === 'mock:pinned-labels-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.pinnedLabelsMatchShasMocks')
          export function debugNs(namespace, ...args) {
            globalThis[key].debugs.push({ namespace, args })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:pinned-labels-paths' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:pinned-labels-child-process' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:pinned-labels-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:pinned-labels-debug' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/pinned-labels-match-shas.mts')

const {
  collectTagPins,
  ghRefResolver,
  isFullSha,
  isGeneratedSource,
  judgePin,
  listPinSources,
  main,
  parseRepoOnLine,
  parseShaAndLabel,
  resolveTagSha,
  scanShaPins,
} = mod

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const SHA_A = '0123456789abcdef0123456789abcdef01234567'
const SHA_B = 'fedcba9876543210fedcba9876543210fedcba98'
const SHA_TAG = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

function makeTempRepo(
  t: test.TestContext,
  prefix = 'pinned-labels-test-',
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeRepoFile(repoRoot: string, rel: string, content: string): string {
  const abs = path.join(repoRoot, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

function withIsolatedMainEnv(
  t: test.TestContext,
  repoRoot: string,
  argv: string[],
  handlers: {
    spawnHandler?: SpawnHandler
    spawnSyncHandler: SpawnSyncHandler
  },
): void {
  const prevRoot = mockState.repoRoot
  const prevSpawn = mockState.spawnHandler
  const prevSpawnSync = mockState.spawnSyncHandler
  const prevArgv = process.argv
  const prevExitCode = process.exitCode

  mockState.repoRoot = repoRoot
  mockState.syncRepoRoot?.(repoRoot)
  mockState.spawnHandler =
    handlers.spawnHandler ?? (async () => ({ stdout: '{}' }))
  mockState.spawnSyncHandler = handlers.spawnSyncHandler
  mockState.logs.length = 0
  mockState.debugs.length = 0
  process.argv = ['node', TARGET_SCRIPT_PATH, ...argv]
  process.exitCode = undefined

  t.after(() => {
    mockState.repoRoot = prevRoot
    mockState.syncRepoRoot?.(prevRoot)
    mockState.spawnHandler = prevSpawn
    mockState.spawnSyncHandler = prevSpawnSync
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })
}

test('isFullSha validates exact 40-char lowercase hex strings', () => {
  assert.equal(isFullSha(SHA_A), true)
  assert.equal(isFullSha(SHA_A.slice(0, 39)), false)
  assert.equal(isFullSha(`${SHA_A}0`), false)
  assert.equal(isFullSha(SHA_A.toUpperCase()), false)
  assert.equal(isFullSha(`${SHA_A.slice(0, 39)}g`), false)
  assert.equal(isFullSha(`${SHA_A.slice(0, 39)}/`), false)
  assert.equal(isFullSha(`${SHA_A.slice(0, 39)}:`), false)
  assert.equal(isFullSha(`${SHA_A.slice(0, 39)}\``), false)
})

test('parseShaAndLabel parses valid pins and rejects malformed shas or labels', () => {
  assert.deepEqual(parseShaAndLabel(`${SHA_A} # v1`), {
    label: 'v1',
    sha: SHA_A,
  })
  assert.deepEqual(
    parseShaAndLabel(`  - uses: actions/checkout@${SHA_A} # v4.2.1 comment`),
    { label: 'v4.2.1', sha: SHA_A },
  )
  assert.deepEqual(
    parseShaAndLabel(`uses: actions/checkout@${SHA_A} # v4.0\textra`),
    { label: 'v4.0', sha: SHA_A },
  )

  assert.equal(parseShaAndLabel('short # v1'), undefined)
  assert.equal(parseShaAndLabel('no marker here'), undefined)
  assert.equal(
    parseShaAndLabel(`uses: actions/checkout@${SHA_A.toUpperCase()} # v1`),
    undefined,
  )
  assert.equal(parseShaAndLabel(`a${SHA_A} # v1`), undefined)
  assert.equal(parseShaAndLabel(`${SHA_A} # v`), undefined)
  assert.equal(parseShaAndLabel(`${SHA_A} # v...`), undefined)
  assert.equal(parseShaAndLabel(`${SHA_A} # vfoo`), undefined)
  assert.equal(parseShaAndLabel(`${SHA_A} # v1.2.3-rc1`), undefined)
  assert.equal(parseShaAndLabel(`${SHA_A} # v1x`), undefined)
})

test('parseRepoOnLine extracts owner/repo from uses tokens and github.com URLs', () => {
  assert.deepEqual(
    parseRepoOnLine(`  uses: \t 'actions/checkout@${SHA_A}' # v4`),
    { owner: 'actions', repo: 'checkout' },
  )
  assert.deepEqual(
    parseRepoOnLine(`  - uses: "actions/setup-node/sub@${SHA_A}" # v4`),
    { owner: 'actions', repo: 'setup-node' },
  )
  assert.deepEqual(parseRepoOnLine(`uses: owner/repo.git@${SHA_A} # v1`), {
    owner: 'owner',
    repo: 'repo',
  })

  // Local, docker, and malformed uses: targets are rejected.
  assert.equal(parseRepoOnLine(`uses: ./local/action@${SHA_A} # v1`), undefined)
  assert.equal(
    parseRepoOnLine(`uses: docker://alpine@${SHA_A} # v1`),
    undefined,
  )
  assert.equal(parseRepoOnLine(`uses: noslash@${SHA_A} # v1`), undefined)
  assert.equal(parseRepoOnLine(`uses: /leading@${SHA_A} # v1`), undefined)
  assert.equal(parseRepoOnLine(`uses: owner/@${SHA_A} # v1`), undefined)
  assert.equal(parseRepoOnLine(`uses: owner/.git@${SHA_A} # v1`), undefined)
  assert.equal(parseRepoOnLine(`uses:   @${SHA_A} # v1`), undefined)

  // github.com URLs across all path delimiters and @ref stripping.
  assert.deepEqual(
    parseRepoOnLine(
      `run: curl https://github.com/org/tool.git/releases/${SHA_A} # v1.0.0`,
    ),
    { owner: 'org', repo: 'tool' },
  )
  assert.deepEqual(
    parseRepoOnLine(`run: "https://github.com/org/tool?raw=1" # v1`),
    { owner: 'org', repo: 'tool' },
  )
  assert.deepEqual(parseRepoOnLine(`run: 'https://github.com/org/tool' # v1`), {
    owner: 'org',
    repo: 'tool',
  })
  assert.deepEqual(parseRepoOnLine(`run: (https://github.com/org/tool) # v1`), {
    owner: 'org',
    repo: 'tool',
  })
  assert.deepEqual(parseRepoOnLine(`run: <https://github.com/org/tool> # v1`), {
    owner: 'org',
    repo: 'tool',
  })
  assert.deepEqual(
    parseRepoOnLine(`run: https://github.com/org/tool#anchor # v1`),
    { owner: 'org', repo: 'tool' },
  )
  assert.deepEqual(
    parseRepoOnLine(`run: https://github.com/org/tool@${SHA_A}\t# v1`),
    { owner: 'org', repo: 'tool' },
  )
  assert.deepEqual(
    parseRepoOnLine(`uses: ./local # https://github.com/org/tool`),
    { owner: 'org', repo: 'tool' },
  )
  assert.equal(parseRepoOnLine(`ENV COMMIT=${SHA_A} # v1`), undefined)
})

test('scanShaPins and collectTagPins classify resolvable and unresolvable pins', () => {
  const text = [
    '# comment',
    `  - uses: actions/checkout@${SHA_A} # v4.1.0`,
    `RUN git checkout ${SHA_B} # v1.1.0 https://github.com/oven-sh/bun`,
    `ARG PIN=${SHA_A} # v2.0.0`,
  ].join('\r\n')

  const scan = scanShaPins(text, '.github/workflows/ci.yml')
  assert.deepEqual(scan.pins, [
    {
      file: '.github/workflows/ci.yml',
      label: 'v4.1.0',
      line: 2,
      owner: 'actions',
      repo: 'checkout',
      sha: SHA_A,
    },
    {
      file: '.github/workflows/ci.yml',
      label: 'v1.1.0',
      line: 3,
      owner: 'oven-sh',
      repo: 'bun',
      sha: SHA_B,
    },
  ])
  assert.deepEqual(scan.unresolvable, [
    {
      file: '.github/workflows/ci.yml',
      label: 'v2.0.0',
      line: 4,
      sha: SHA_A,
    },
  ])
  assert.deepEqual(collectTagPins(text, '.github/workflows/ci.yml'), scan.pins)
})

test('ghRefResolver maps gh api output and failures to RefLookup statuses', async t => {
  const prevSpawn = mockState.spawnHandler
  t.after(() => {
    mockState.spawnHandler = prevSpawn
  })

  mockState.spawnHandler = async () => ({
    stdout: JSON.stringify({ object: { sha: SHA_A, type: 'commit' } }),
  })
  assert.deepEqual(await ghRefResolver('repos/a/b/git/ref/tags/v1'), {
    payload: { object: { sha: SHA_A, type: 'commit' } },
    status: 'ok',
  })

  mockState.spawnHandler = async () => ({ stdout: undefined })
  assert.deepEqual(await ghRefResolver('repos/a/b/git/ref/tags/v1'), {
    status: 'unavailable',
  })

  mockState.spawnHandler = async () => {
    throw new Error('HTTP 404: Not Found')
  }
  assert.deepEqual(await ghRefResolver('repos/a/b/git/ref/tags/v1'), {
    status: 'gone',
  })

  mockState.spawnHandler = async () => {
    throw Object.assign(new Error('Command failed'), {
      stderr: 'gh: Not Found (HTTP 404)',
    })
  }
  assert.deepEqual(await ghRefResolver('repos/a/b/git/ref/tags/v1'), {
    status: 'gone',
  })

  mockState.spawnHandler = async () => {
    throw Object.assign(new Error('network error'), { stderr: 500 })
  }
  assert.deepEqual(await ghRefResolver('repos/a/b/git/ref/tags/v1'), {
    status: 'unavailable',
  })

  mockState.spawnHandler = async () => {
    throw 'non-object failure'
  }
  assert.deepEqual(await ghRefResolver('repos/a/b/git/ref/tags/v1'), {
    status: 'unavailable',
  })
})

test('resolveTagSha handles lightweight tags, annotated tags, and error states', async () => {
  const pin: TagPin = {
    file: '.github/workflows/ci.yml',
    label: 'v1.0.0',
    line: 10,
    owner: 'actions',
    repo: 'checkout',
    sha: SHA_A,
  }

  assert.deepEqual(await resolveTagSha(pin, async () => ({ status: 'gone' })), {
    status: 'gone',
  })
  assert.deepEqual(
    await resolveTagSha(pin, async () => ({ status: 'unavailable' })),
    { status: 'unavailable' },
  )
  assert.deepEqual(
    await resolveTagSha(pin, async () => ({ payload: {}, status: 'ok' })),
    { status: 'unavailable' },
  )

  const calls: string[] = []
  const lightweight: RefResolver = async apiPath => {
    calls.push(apiPath)
    return {
      payload: { object: { sha: SHA_A, type: 'commit' } },
      status: 'ok',
    }
  }
  assert.deepEqual(await resolveTagSha(pin, lightweight), {
    sha: SHA_A,
    status: 'resolved',
  })
  assert.deepEqual(calls, ['repos/actions/checkout/git/ref/tags/v1.0.0'])

  const annotated: RefResolver = async apiPath => {
    if (apiPath.endsWith('/git/ref/tags/v1.0.0')) {
      return {
        payload: { object: { sha: SHA_TAG, type: 'tag' } },
        status: 'ok',
      }
    }
    return {
      payload: { object: { sha: SHA_A, type: 'commit' } },
      status: 'ok',
    }
  }
  assert.deepEqual(await resolveTagSha(pin, annotated), {
    sha: SHA_A,
    status: 'resolved',
  })

  const annotatedUnavailable: RefResolver = async apiPath => {
    if (apiPath.endsWith('/git/ref/tags/v1.0.0')) {
      return {
        payload: { object: { sha: SHA_TAG, type: 'tag' } },
        status: 'ok',
      }
    }
    return { status: 'unavailable' }
  }
  assert.deepEqual(await resolveTagSha(pin, annotatedUnavailable), {
    status: 'unavailable',
  })

  const annotatedEmptySha: RefResolver = async apiPath => {
    if (apiPath.endsWith('/git/ref/tags/v1.0.0')) {
      return {
        payload: { object: { sha: SHA_TAG, type: 'tag' } },
        status: 'ok',
      }
    }
    return { payload: { object: {} }, status: 'ok' }
  }
  assert.deepEqual(await resolveTagSha(pin, annotatedEmptySha), {
    status: 'unavailable',
  })
})

test('judgePin produces gone, unverified, match, and mismatch verdicts', async () => {
  const pin: TagPin = {
    file: '.github/workflows/ci.yml',
    label: 'v1',
    line: 5,
    owner: 'owner',
    repo: 'repo',
    sha: SHA_A,
  }

  assert.deepEqual(await judgePin(pin, async () => ({ status: 'gone' })), {
    pin,
    verdict: 'gone',
  })
  assert.deepEqual(
    await judgePin(pin, async () => ({ status: 'unavailable' })),
    { pin, verdict: 'unverified' },
  )
  assert.deepEqual(
    await judgePin(pin, async () => ({
      payload: { object: { sha: SHA_A, type: 'commit' } },
      status: 'ok',
    })),
    { currentSha: SHA_A, pin, verdict: 'match' },
  )
  assert.deepEqual(
    await judgePin(pin, async () => ({
      payload: { object: { sha: SHA_B, type: 'commit' } },
      status: 'ok',
    })),
    { currentSha: SHA_B, pin, verdict: 'mismatch' },
  )
})

test('isGeneratedSource and listPinSources filter tracked files', t => {
  assert.equal(isGeneratedSource('.github/workflows/ci.lock.yml'), true)
  assert.equal(isGeneratedSource('.github/workflows/ci.yml'), false)

  const prevSync = mockState.spawnSyncHandler
  t.after(() => {
    mockState.spawnSyncHandler = prevSync
  })

  mockState.spawnSyncHandler = () => ({ status: 1, stdout: 'ignored.yml\n' })
  assert.deepEqual(listPinSources('/tmp/repo'), [])

  mockState.spawnSyncHandler = () => ({ status: 0, stdout: null })
  assert.deepEqual(listPinSources('/tmp/repo'), [])

  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: [
      ' .github/workflows/ci.yml ',
      '',
      '.github/workflows/ci.lock.yml',
      'Dockerfile',
      'config.yaml',
    ].join('\n'),
  })
  assert.deepEqual(listPinSources('/tmp/repo'), [
    '.github/workflows/ci.yml',
    'Dockerfile',
    'config.yaml',
  ])
})

test('main handles no resolvable pins, unreadable files, and --quiet mode', async t => {
  const repo = makeTempRepo(t)
  writeRepoFile(
    repo,
    '.github/workflows/ci.yml',
    `ENV RAW_PIN=${SHA_A} # v1.0.0\n`,
  )

  const syncHandler: SpawnSyncHandler = () => ({
    status: 0,
    stdout: '.github/workflows/ci.yml\n.github/workflows/missing.yml\n',
  })

  withIsolatedMainEnv(t, repo, [], { spawnSyncHandler: syncHandler })
  await main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]!.level, 'warn')
  assert.match(mockState.logs[0]!.message, /unresolvable/)
  assert.equal(mockState.debugs.length, 1)
  assert.match(
    String(mockState.debugs[0]!.args[0]),
    /no resolvable tag-label pins to verify/,
  )

  withIsolatedMainEnv(t, repo, ['--quiet'], { spawnSyncHandler: syncHandler })
  await main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.debugs.length, 0)
})

test('main skips loudly with exitCode 0 when gh is unavailable', async t => {
  const repo = makeTempRepo(t)
  writeRepoFile(
    repo,
    '.github/workflows/ci.yml',
    `uses: actions/checkout@${SHA_A} # v4\n`,
  )

  withIsolatedMainEnv(t, repo, [], {
    spawnHandler: async () => {
      throw new Error('spawn gh ENOENT')
    },
    spawnSyncHandler: () => ({
      status: 0,
      stdout: '.github/workflows/ci.yml\n',
    }),
  })

  await main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]!.level, 'warn')
  assert.match(mockState.logs[0]!.message, /SKIPPED - `gh` is unavailable/)
})

test('main exits 0 when pins match or are unverified, respecting --quiet', async t => {
  const repo = makeTempRepo(t)
  writeRepoFile(
    repo,
    '.github/workflows/ci.yml',
    [
      `uses: actions/checkout@${SHA_A} # v4`,
      `uses: actions/setup-node@${SHA_B} # v4`,
    ].join('\n'),
  )

  const spawnHandler: SpawnHandler = async (_cmd, args) => {
    if (args[0] === '--version') {
      return { stdout: 'gh version 2.0.0\n' }
    }
    if (args[1]?.includes('actions/checkout')) {
      return {
        stdout: JSON.stringify({ object: { sha: SHA_A, type: 'commit' } }),
      }
    }
    throw new Error('temporary 503')
  }
  const syncHandler: SpawnSyncHandler = () => ({
    status: 0,
    stdout: '.github/workflows/ci.yml\n',
  })

  withIsolatedMainEnv(t, repo, [], {
    spawnHandler,
    spawnSyncHandler: syncHandler,
  })
  await main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]!.level, 'warn')
  assert.match(mockState.logs[0]!.message, /UNVERIFIED actions\/setup-node@v4/)
  assert.equal(mockState.debugs.length, 1)
  assert.match(
    String(mockState.debugs[0]!.args[0]),
    /1 pinned label\(s\) still match their sha; 1 unverified; 0 unresolvable/,
  )

  withIsolatedMainEnv(t, repo, ['--quiet'], {
    spawnHandler,
    spawnSyncHandler: syncHandler,
  })
  await main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.debugs.length, 0)
})

test('main exits 1 and reports gone and mismatch pin failures', async t => {
  const repo = makeTempRepo(t)
  writeRepoFile(
    repo,
    '.github/workflows/ci.yml',
    [
      `uses: actions/checkout@${SHA_A} # v4`,
      `uses: actions/cache@${SHA_A} # v3`,
      `uses: actions/setup-node@${SHA_A} # v4`,
    ].join('\n'),
  )

  withIsolatedMainEnv(t, repo, [], {
    spawnHandler: async (_cmd, args) => {
      if (args[0] === '--version') {
        return { stdout: 'gh version 2.0.0\n' }
      }
      if (args[1]?.includes('actions/checkout')) {
        throw new Error('HTTP 404 Not Found')
      }
      if (args[1]?.includes('actions/cache')) {
        return {
          stdout: JSON.stringify({ object: { sha: SHA_B, type: 'commit' } }),
        }
      }
      throw new Error('timeout')
    },
    spawnSyncHandler: () => ({
      status: 0,
      stdout: '.github/workflows/ci.yml\n',
    }),
  })

  await main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'warn' && /UNVERIFIED/.test(l.message),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        /2 pinned label\(s\) no longer match upstream/.test(l.message),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'substep' && /the tag is GONE/.test(l.message),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'substep' && new RegExp(`current ${SHA_B}`).test(l.message),
    ),
  )
  assert.equal(mockState.logs.filter(l => l.level === 'error').length, 4)
})

test('CLI entrypoint runs under isMainModule via node --import registerHooks', t => {
  const dir = makeTempRepo(t, 'pinned-labels-cli-')
  const preloadPath = path.join(dir, 'preload.mjs')
  const pathsMockUrl = `data:text/javascript,${encodeURIComponent(
    `export const REPO_ROOT = ${JSON.stringify(dir)}`,
  )}`
  const childProcessMockUrl = `data:text/javascript,${encodeURIComponent(
    `export async function spawn() { return { stdout: '' } }
export function spawnSync() { return { status: 0, stdout: '' } }`,
  )}`

  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
const targetUrl = pathToFileURL(${JSON.stringify(TARGET_SCRIPT_PATH)}).href
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathsMockUrl)} }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(childProcessMockUrl)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const res = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, TARGET_SCRIPT_PATH, '--quiet'],
    {
      cwd: dir,
      encoding: 'utf8',
      timeout: 15_000,
    },
  )
  assert.equal(res.status, 0, res.stderr)
})
