import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import crypto from 'node:crypto'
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
import { fileURLToPath, pathToFileURL } from 'node:url'
import zlib from 'node:zlib'

import type {
  Block,
  Resolved,
} from '../../../../.vowen/scripts/gitmodules/hash.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/gitmodules/hash.mts', import.meta.url),
)

interface HttpMockResponse {
  body: Buffer | string
  ok: boolean
  status: number
  statusText: string
}

interface GitmodulesHashMockState {
  errors: string[]
  httpCalls: Array<{ options: unknown; url: string }>
  httpHandler: (url: string, options: unknown) => Promise<HttpMockResponse>
  logs: string[]
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: unknown
  }>
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: unknown,
  ) => Promise<{ stdout?: string | undefined }>
}

const MOCK_KEY = Symbol.for('vowen.test.gitmodulesHashMocks')
const mockState: GitmodulesHashMockState = {
  errors: [],
  httpCalls: [],
  httpHandler: async () => ({
    body: Buffer.alloc(0),
    ok: false,
    status: 500,
    statusText: 'unconfigured mock',
  }),
  logs: [],
  runMainCalls: [],
  scriptArgs: [],
  spawnCalls: [],
  spawnHandler: async () => ({ stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gitmodules-hash-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:gitmodules-hash-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitmodulesHashMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:gitmodules-hash-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitmodulesHashMocks')]
          export function getScriptArgs(options = {}) {
            const argv = options.argv ?? state.scriptArgs
            return argv.filter(arg => arg !== '--json')
          }
          export function getScriptLogger() {
            return {
              info(msg) { state.logs.push(msg) },
              log(msg) { state.logs.push(msg) },
              warn(msg) { state.errors.push(msg) },
              error(msg) { state.errors.push(msg) },
              fail(msg) { state.errors.push(msg) },
            }
          }
        `,
      }
    }
    if (url === 'mock:gitmodules-hash-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitmodulesHashMocks')]
          export function httpRequest(url, options) {
            state.httpCalls.push({ url, options })
            return state.httpHandler(url, options)
          }
        `,
      }
    }
    if (url === 'mock:gitmodules-hash-spawn') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitmodulesHashMocks')]
          export function spawn(command, args, options) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/gitmodules/hash.mts')) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:gitmodules-hash-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:gitmodules-hash-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:gitmodules-hash-script-output' }
      }
      if (specifier === '../http-request.mts') {
        return { shortCircuit: true, url: 'mock:gitmodules-hash-http' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:gitmodules-hash-spawn' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  archiveCommitDate,
  archiveSha256,
  archiveShaAndDate,
  formatHeaderLine,
  isAnnotationComment,
  isMaterialized,
  parseBlocks,
  parseSetArgs,
  planCheck,
  planWrites,
  resolveAll,
  resolveGitmodulesPath,
  resolvePinnedSha,
  resolvePositionalFileArg,
  treeManifestSha256,
  worktreeCommitDate,
} = await import('../../../../.vowen/scripts/gitmodules/hash.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const REF_A = 'a'.repeat(40)
const REF_B = 'b'.repeat(40)

function resetMocks(): void {
  mockState.errors = []
  mockState.httpCalls = []
  mockState.httpHandler = async () => ({
    body: Buffer.alloc(0),
    ok: false,
    status: 500,
    statusText: 'unconfigured mock',
  })
  mockState.logs = []
  mockState.scriptArgs = []
  mockState.spawnCalls = []
  mockState.spawnHandler = async () => ({ stdout: '' })
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex')
}

function makeTarGz(mtimeOctal: string, size = 512): Buffer {
  const tar = Buffer.alloc(size)
  tar.write(mtimeOctal, 136, 12, 'ascii')
  return zlib.gzipSync(tar)
}

async function runCliMain(args: string[]): Promise<void> {
  assert.equal(mockState.runMainCalls.length, 1)
  mockState.scriptArgs = args
  const prevExitCode = process.exitCode
  process.exitCode = undefined
  try {
    await mockState.runMainCalls[0]!.fn()
  } finally {
    process.exitCode = prevExitCode
  }
}

function makeBlock(overrides: Partial<Block> = {}): Block {
  return {
    headerDate: undefined,
    headerLine: undefined,
    headerPrefix: undefined,
    headerSha: undefined,
    name: 'pkg',
    openLine: 0,
    ownerRepo: 'org/pkg',
    path: 'vendor/pkg',
    ref: REF_A,
    refLine: undefined,
    ...overrides,
  }
}

test('entrypoint guard registers main with SCRIPT_META', () => {
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /\.gitmodules/)
  assert.match(entry.meta.help, /--check/)
})

test('isAnnotationComment distinguishes annotations from headers', () => {
  assert.equal(isAnnotationComment('# no-release-tag: tracked by sha'), true)
  assert.equal(isAnnotationComment('#full-checkout: needed for build'), true)
  assert.equal(isAnnotationComment('# pkg-v1.0.0 sha256:abcd'), false)
  assert.equal(isAnnotationComment('  path = vendor/pkg'), false)
})

test('formatHeaderLine formats with and without date', () => {
  assert.equal(
    formatHeaderLine('# pkg-v1.2.3', '2024-01-15', 'abcd'),
    '# pkg-v1.2.3 (2024-01-15) sha256:abcd',
  )
  assert.equal(
    formatHeaderLine('# pkg-v1.2.3', undefined, 'abcd'),
    '# pkg-v1.2.3 sha256:abcd',
  )
})

test('parseBlocks parses headers, annotations, urls, refs, and paths', () => {
  const sha = '0'.repeat(64)
  const lines = [
    '# unrelated comment',
    '# pkg-a-v1.2.3 (2024-05-06) sha256:' + sha + ' trailing',
    '# full-checkout: needed',
    '# plain comment above block',
    '[submodule "pkg-a"]',
    '\tpath = vendor/pkg-a',
    '\turl = https://github.com/acme/pkg-a.git',
    `\tref = ${REF_A}`,
    '[submodule "pkg-b"]',
    '\tpath = vendor/pkg-b',
    '\turl = git@github.com:acme/pkg-b',
    '',
    '# pkg-c-v0.1.0',
    '[submodule "pkg-c"]',
    '\tpath = vendor/pkg-c',
    '\turl = https://chromium.googlesource.com/pkg-c',
    `\tref = ${REF_B}`,
    '[other-section]',
    '\tref = ' + REF_A,
  ]
  const blocks = parseBlocks(lines)
  assert.equal(blocks.length, 3)

  assert.deepEqual(blocks[0], {
    headerDate: '2024-05-06',
    headerLine: 1,
    headerPrefix: '# pkg-a-v1.2.3',
    headerSha: sha,
    name: 'pkg-a',
    openLine: 4,
    ownerRepo: 'acme/pkg-a',
    path: 'vendor/pkg-a',
    ref: REF_A,
    refLine: 7,
  })
  assert.deepEqual(blocks[1], {
    headerDate: undefined,
    headerLine: undefined,
    headerPrefix: undefined,
    headerSha: undefined,
    name: 'pkg-b',
    openLine: 8,
    ownerRepo: 'acme/pkg-b',
    path: 'vendor/pkg-b',
    ref: undefined,
    refLine: undefined,
  })
  assert.deepEqual(blocks[2], {
    headerDate: undefined,
    headerLine: 12,
    headerPrefix: '# pkg-c-v0.1.0',
    headerSha: undefined,
    name: 'pkg-c',
    openLine: 13,
    ownerRepo: undefined,
    path: 'vendor/pkg-c',
    ref: REF_B,
    refLine: 16,
  })
})

test('resolvePinnedSha resolves ref or fails open to undefined', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gm-pinned-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(
    resolvePinnedSha(path.join(dir, 'missing'), 'vendor/a'),
    undefined,
  )
  // Directory path existsSync === true, but readFileSync throws EISDIR -> undefined.
  assert.equal(resolvePinnedSha(dir, 'vendor/a'), undefined)

  const gmPath = path.join(dir, '.gitmodules')
  writeFileSync(
    gmPath,
    [
      '[submodule "a"]',
      '\tpath = vendor/a',
      `\tref = ${REF_A}`,
      '[submodule "b"]',
      '\tpath = vendor/b',
    ].join('\n'),
  )
  assert.equal(resolvePinnedSha(gmPath, 'vendor/a'), REF_A)
  assert.equal(resolvePinnedSha(gmPath, 'vendor/b'), undefined)
  assert.equal(resolvePinnedSha(gmPath, 'vendor/missing'), undefined)
})

test('archiveCommitDate extracts UTC date and handles malformed inputs', () => {
  // 1700000000 epoch -> 2023-11-14
  const valid = makeTarGz((1_700_000_000.).toString(8).padStart(11, '0'))
  assert.equal(archiveCommitDate(valid), '2023-11-14')

  assert.equal(archiveCommitDate(Buffer.from('not gzip')), undefined)
  assert.equal(archiveCommitDate(zlib.gzipSync(Buffer.alloc(100))), undefined)
  assert.equal(archiveCommitDate(makeTarGz('not-octal')), undefined)
  assert.equal(archiveCommitDate(makeTarGz('00000000000')), undefined)
})

test('archiveSha256 and archiveShaAndDate handle ok, string body, and HTTP error', async () => {
  resetMocks()
  const tarGz = makeTarGz((1_700_000_000.).toString(8).padStart(11, '0'))
  mockState.httpHandler = async () => ({
    body: tarGz,
    ok: true,
    status: 200,
    statusText: 'OK',
  })

  const sha = await archiveSha256('org/repo', REF_A)
  assert.equal(sha, sha256Hex(tarGz))

  const resBuf = await archiveShaAndDate('org/repo', REF_A)
  assert.deepEqual(resBuf, { date: '2023-11-14', sha: sha256Hex(tarGz) })

  mockState.httpHandler = async () => ({
    body: 'plain-text-body',
    ok: true,
    status: 200,
    statusText: 'OK',
  })
  const resStr = await archiveShaAndDate('org/repo', REF_A)
  assert.deepEqual(resStr, {
    date: undefined,
    sha: sha256Hex('plain-text-body'),
  })

  mockState.httpHandler = async () => ({
    body: Buffer.alloc(0),
    ok: false,
    status: 404,
    statusText: 'Not Found',
  })
  await assert.rejects(() => archiveSha256('org/repo', REF_A), {
    message: /HTTP 404 Not Found/,
  })
  await assert.rejects(() => archiveShaAndDate('org/repo', REF_A), {
    message: /HTTP 404 Not Found/,
  })
})

test('worktreeCommitDate and treeManifestSha256 handle spawn outputs and errors', async () => {
  resetMocks()
  mockState.spawnHandler = async () => ({ stdout: '1700000000\n' })
  assert.equal(await worktreeCommitDate('/tmp/wt', REF_A), '2023-11-14')

  mockState.spawnHandler = async () => ({ stdout: '0\n' })
  assert.equal(await worktreeCommitDate('/tmp/wt', REF_A), undefined)

  mockState.spawnHandler = async () => ({ stdout: undefined })
  assert.equal(await worktreeCommitDate('/tmp/wt', REF_A), undefined)

  mockState.spawnHandler = async () => {
    throw new Error('git failed')
  }
  assert.equal(await worktreeCommitDate('/tmp/wt', REF_A), undefined)

  await assert.rejects(() => treeManifestSha256('/tmp/wt', REF_A), {
    message: /git ls-tree failed for/,
  })

  mockState.spawnHandler = async () => ({ stdout: '   \n' })
  await assert.rejects(() => treeManifestSha256('/tmp/wt', REF_A), {
    message: /git ls-tree produced no output/,
  })

  mockState.spawnHandler = async () => ({ stdout: undefined })
  await assert.rejects(() => treeManifestSha256('/tmp/wt', REF_A), {
    message: /git ls-tree produced no output/,
  })

  const manifest = '100644 blob abc\tindex.ts\n'
  mockState.spawnHandler = async () => ({ stdout: manifest })
  assert.equal(await treeManifestSha256('/tmp/wt', REF_A), sha256Hex(manifest))
})

test('isMaterialized checks for .git presence', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gm-mat-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.equal(isMaterialized(dir), false)
  writeFileSync(path.join(dir, '.git'), 'gitdir: ../.git/modules/pkg\n')
  assert.equal(isMaterialized(dir), true)
})

test('resolveAll covers GitHub, 404 fallback, non-404 error, and non-GitHub paths', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gm-res-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const matDir = path.join(dir, 'vendor', 'mat')
  mkdirSync(matDir, { recursive: true })
  writeFileSync(path.join(matDir, '.git'), 'gitdir: x\n')

  const tarGz = makeTarGz((1_700_000_000.).toString(8).padStart(11, '0'))
  const manifest = '100644 blob def\tREADME.md\n'

  mockState.httpHandler = async url => {
    if (url.includes('org/ok')) {
      return { body: tarGz, ok: true, status: 200, statusText: 'OK' }
    }
    return { body: '', ok: false, status: 404, statusText: 'Not Found' }
  }
  mockState.spawnHandler = async (_cmd, args) => {
    if (args.includes('ls-tree')) {
      return { stdout: manifest }
    }
    return { stdout: '1700000000\n' }
  }

  const blocks: Block[] = [
    makeBlock({ name: 'no-ref', ref: undefined }),
    makeBlock({ name: 'gh-ok', ownerRepo: 'org/ok', path: 'vendor/ok' }),
    makeBlock({
      name: 'gh-404-absent',
      ownerRepo: 'org/priv',
      path: undefined,
    }),
    makeBlock({
      name: 'gh-404-mat',
      ownerRepo: 'org/priv',
      path: 'vendor/mat',
    }),
    makeBlock({
      name: 'nongh-absent',
      ownerRepo: undefined,
      path: 'vendor/missing',
    }),
    makeBlock({
      name: 'nongh-mat',
      ownerRepo: undefined,
      path: 'vendor/mat',
    }),
  ]

  const resolved = await resolveAll(blocks, dir)
  assert.equal(resolved.length, 6)
  assert.match(resolved[0]!.skipped!, /no `ref = <sha>`/)
  assert.equal(resolved[1]!.computed, sha256Hex(tarGz))
  assert.equal(resolved[1]!.computedDate, '2023-11-14')
  assert.match(resolved[2]!.skipped!, /codeload 404/)
  assert.equal(resolved[3]!.computed, sha256Hex(manifest))
  assert.equal(resolved[3]!.computedDate, '2023-11-14')
  assert.match(resolved[4]!.skipped!, /non-GitHub remote not materialized/)
  assert.equal(resolved[5]!.computed, sha256Hex(manifest))
  assert.equal(resolved[5]!.computedDate, '2023-11-14')

  mockState.httpHandler = async () => ({
    body: '',
    ok: false,
    status: 502,
    statusText: 'Bad Gateway',
  })
  await assert.rejects(
    () => resolveAll([makeBlock({ ownerRepo: 'org/err' })], dir),
    { message: /HTTP 502/ },
  )
})

test('planCheck detects sha drift, missing sha, date drift, and skips', () => {
  const sha = 'a'.repeat(64)
  const otherSha = 'b'.repeat(64)
  const resolved: Resolved[] = [
    {
      block: makeBlock({ name: 'skip' }),
      computed: undefined,
      computedDate: undefined,
      skipped: 'no ref',
    },
    {
      block: makeBlock({
        headerDate: '2024-01-01',
        headerSha: undefined,
        name: 'missing-sha',
      }),
      computed: sha,
      computedDate: '2024-01-01',
      skipped: undefined,
    },
    {
      block: makeBlock({ headerSha: otherSha, name: 'stale-sha' }),
      computed: undefined,
      computedDate: undefined,
      skipped: undefined,
    },
    {
      block: makeBlock({
        headerDate: '2024-01-01',
        headerSha: sha,
        name: 'stale-date',
      }),
      computed: sha,
      computedDate: '2024-02-02',
      skipped: undefined,
    },
    {
      block: makeBlock({
        headerDate: '2024-01-01',
        headerSha: sha,
        name: 'current',
      }),
      computed: sha,
      computedDate: '2024-01-01',
      skipped: undefined,
    },
  ]

  const result = planCheck(resolved)
  assert.equal(result.skips, 1)
  assert.equal(result.verified, 4)
  assert.equal(result.issues.length, 3)
  assert.equal(result.issues[0]!.kind, 'sha')
  assert.match(result.issues[0]!.detail, /sha256 missing — comment <none>/)
  assert.equal(result.issues[1]!.kind, 'sha')
  assert.match(result.issues[1]!.detail, /sha256 stale.*archive <none>/)
  assert.equal(result.issues[2]!.kind, 'date')
  assert.match(result.issues[2]!.detail, /date stale/)
})

test('planWrites handles skipped, no-header, annotation guard, current, and written', () => {
  const sha = 'c'.repeat(64)
  const lines = [
    '# ok-v1.0 (2024-01-01) sha256:' + sha,
    '# stale-v1.0 sha256:' + '0'.repeat(64),
    '# nodate-v1.0',
    '# full-checkout: annotation',
  ]
  const resolved: Resolved[] = [
    {
      block: makeBlock({ name: 'skip' }),
      computed: undefined,
      computedDate: undefined,
      skipped: 'skipped reason',
    },
    {
      block: makeBlock({ headerLine: undefined, name: 'no-header' }),
      computed: sha,
      computedDate: '2024-01-01',
      skipped: undefined,
    },
    {
      block: makeBlock({
        headerLine: 3,
        headerPrefix: '# full-checkout:',
        name: 'annotation',
      }),
      computed: sha,
      computedDate: '2024-01-01',
      skipped: undefined,
    },
    {
      block: makeBlock({
        headerLine: 0,
        headerPrefix: '# ok-v1.0',
        name: 'current',
      }),
      computed: sha,
      computedDate: '2024-01-01',
      skipped: undefined,
    },
    {
      block: makeBlock({
        headerLine: 1,
        headerPrefix: '# stale-v1.0',
        name: 'stale-dated',
      }),
      computed: sha,
      computedDate: '2024-03-04',
      skipped: undefined,
    },
    {
      block: makeBlock({
        headerLine: 2,
        headerPrefix: '# nodate-v1.0',
        name: 'stale-nodate',
      }),
      computed: sha,
      computedDate: undefined,
      skipped: undefined,
    },
  ]

  const plan = planWrites(lines, resolved)
  assert.equal(plan.skips, 1)
  assert.equal(plan.errors, 2)
  assert.equal(plan.written, 2)
  assert.equal(plan.entries[0]!.status, 'skipped')
  assert.equal(plan.entries[1]!.status, 'no-header')
  assert.equal(plan.entries[2]!.status, 'no-header')
  assert.match(plan.entries[2]!.detail, /refusing to overwrite the annotation/)
  assert.equal(plan.entries[3]!.status, 'current')
  assert.equal(plan.entries[4]!.status, 'written')
  assert.match(plan.entries[4]!.detail, /\(2024-03-04\)/)
  assert.equal(plan.entries[5]!.status, 'written')
  assert.equal(plan.lines[1], `# stale-v1.0 (2024-03-04) sha256:${sha}`)
  assert.equal(plan.lines[2], `# nodate-v1.0 sha256:${sha}`)
})

test('resolveGitmodulesPath resolves existing path and aborts on missing', t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gm-path-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const gmPath = path.join(dir, '.gitmodules')
  writeFileSync(gmPath, '')

  assert.equal(resolveGitmodulesPath(gmPath), gmPath)

  const prevCwd = process.cwd()
  process.chdir(dir)
  t.after(() => process.chdir(prevCwd))
  assert.equal(
    resolveGitmodulesPath(undefined),
    path.join(process.cwd(), '.gitmodules'),
  )

  assert.throws(
    () => resolveGitmodulesPath(path.join(dir, 'missing.gitmodules')),
    { exitCode: 1, name: 'ScriptExit' },
  )
  assert.match(mockState.errors[0]!, /no \.gitmodules at/)
})

test('parseSetArgs and resolvePositionalFileArg parse argv combinations', () => {
  assert.deepEqual(parseSetArgs(['--set']), {
    error:
      'gitmodules/hash --set: needs `<name|path> <ref>` — e.g. `--set packages/acorn/upstream/acorn 8a47812…`',
  })
  assert.deepEqual(parseSetArgs(['--set', '--label', 'x']), {
    error:
      'gitmodules/hash --set: needs `<name|path> <ref>` — e.g. `--set packages/acorn/upstream/acorn 8a47812…`',
  })
  assert.deepEqual(parseSetArgs(['--set', 'pkg', 'not-40-hex']), {
    error:
      'gitmodules/hash --set: ref must be a full 40-hex commit SHA, got `not-40-hex` — resolve a tag/branch to its commit first (git ls-remote <url> refs/tags/<t>^{})',
  })
  assert.deepEqual(parseSetArgs(['--set', 'pkg', REF_A]), {
    label: undefined,
    newRef: REF_A,
    selector: 'pkg',
  })
  assert.deepEqual(
    parseSetArgs(['--set', 'vendor/pkg', REF_A, '--label', 'pkg-v2.0']),
    {
      label: 'pkg-v2.0',
      newRef: REF_A,
      selector: 'vendor/pkg',
    },
  )

  assert.equal(resolvePositionalFileArg(['--check']), undefined)
  assert.equal(
    resolvePositionalFileArg(['--check', 'custom/.gitmodules']),
    'custom/.gitmodules',
  )
  assert.equal(
    resolvePositionalFileArg([
      '--set',
      'pkg',
      REF_A,
      '--label',
      'pkg-v2',
      'custom/.gitmodules',
    ]),
    'custom/.gitmodules',
  )
})

test('main handles missing mode by printing usage and aborting', async t => {
  resetMocks()
  let stderrText = ''
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderrText += String(chunk)
    return true
  })

  await assert.rejects(() => runCliMain(['--unknown']), {
    exitCode: 2,
    name: 'ScriptExit',
  })
  assert.match(stderrText, /Usage:/)
})

test('main --check reports current, skipped, and drifted blocks', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gm-check-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const gmPath = path.join(dir, '.gitmodules')

  const tarGz = makeTarGz((1_700_000_000.).toString(8).padStart(11, '0'))
  const tarSha = sha256Hex(tarGz)
  mockState.httpHandler = async () => ({
    body: tarGz,
    ok: true,
    status: 200,
    statusText: 'OK',
  })

  writeFileSync(
    gmPath,
    [
      `# a-v1.0 (2023-11-14) sha256:${tarSha}`,
      '[submodule "a"]',
      '\tpath = vendor/a',
      '\turl = https://github.com/org/a',
      `\tref = ${REF_A}`,
      '[submodule "b"]',
      '\tpath = vendor/b',
      '\turl = https://github.com/org/b',
    ].join('\n'),
  )

  await runCliMain(['--check', gmPath])
  assert.ok(mockState.logs.some(m => m.includes('b: skipped')))
  assert.ok(
    mockState.logs.some(m =>
      m.includes('all 1 pinned block(s) current, 1 skipped'),
    ),
  )

  // Also cover 0 skips branch in --check.
  resetMocks()
  mockState.httpHandler = async () => ({
    body: tarGz,
    ok: true,
    status: 200,
    statusText: 'OK',
  })
  writeFileSync(
    gmPath,
    [
      `# a-v1.0 (2023-11-14) sha256:${tarSha}`,
      '[submodule "a"]',
      '\tpath = vendor/a',
      '\turl = https://github.com/org/a',
      `\tref = ${REF_A}`,
    ].join('\n'),
  )
  await runCliMain(['--check', gmPath])
  assert.ok(
    mockState.logs.some(m => m.includes('all 1 pinned block(s) current.')),
  )

  // Drift in both sha and date.
  resetMocks()
  mockState.httpHandler = async () => ({
    body: tarGz,
    ok: true,
    status: 200,
    statusText: 'OK',
  })
  writeFileSync(
    gmPath,
    [
      `# a-v1.0 (2020-01-01) sha256:${tarSha}`,
      '[submodule "a"]',
      '\tpath = vendor/a',
      '\turl = https://github.com/org/a',
      `\tref = ${REF_A}`,
      `# b-v1.0 (2023-11-14) sha256:${'0'.repeat(64)}`,
      '[submodule "b"]',
      '\tpath = vendor/b',
      '\turl = https://github.com/org/b',
      `\tref = ${REF_A}`,
    ].join('\n'),
  )
  await runCliMain(['--check', gmPath])
  assert.ok(
    mockState.errors.some(m => m.includes('2 drift(s) — 1 sha256, 1 date')),
  )
})

test('main --write covers current, written, CRLF, skips, and no-header error paths', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gm-write-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const gmPath = path.join(dir, '.gitmodules')

  const tarGz = makeTarGz((1_700_000_000.).toString(8).padStart(11, '0'))
  const tarSha = sha256Hex(tarGz)
  mockState.httpHandler = async () => ({
    body: tarGz,
    ok: true,
    status: 200,
    statusText: 'OK',
  })

  // Write with CRLF + 1 skipped block.
  writeFileSync(
    gmPath,
    [
      '# a-v1.0',
      '[submodule "a"]',
      '\tpath = vendor/a',
      '\turl = https://github.com/org/a',
      `\tref = ${REF_A}`,
      '[submodule "s"]',
      '\tpath = vendor/s',
    ].join('\r\n'),
  )
  await runCliMain(['--write', gmPath])
  const updated = readFileSync(gmPath, 'utf8')
  assert.ok(updated.includes('\r\n'))
  assert.ok(updated.includes(`# a-v1.0 (2023-11-14) sha256:${tarSha}`))
  assert.ok(mockState.logs.some(m => m.includes('wrote 1 pin(s), 1 skipped.')))

  // Write when already current (with 0 skips).
  resetMocks()
  mockState.httpHandler = async () => ({
    body: tarGz,
    ok: true,
    status: 200,
    statusText: 'OK',
  })
  writeFileSync(
    gmPath,
    [
      `# a-v1.0 (2023-11-14) sha256:${tarSha}`,
      '[submodule "a"]',
      '\tpath = vendor/a',
      '\turl = https://github.com/org/a',
      `\tref = ${REF_A}`,
    ].join('\n'),
  )
  await runCliMain(['--write', gmPath])
  assert.ok(
    mockState.logs.some(m => m.includes('all 1 pinned block(s) current.')),
  )

  // Write when current + 1 skip, and write with 1 written + 0 skips.
  resetMocks()
  mockState.httpHandler = async () => ({
    body: tarGz,
    ok: true,
    status: 200,
    statusText: 'OK',
  })
  writeFileSync(
    gmPath,
    [
      `# a-v1.0 (2023-11-14) sha256:${tarSha}`,
      '[submodule "a"]',
      '\tpath = vendor/a',
      '\turl = https://github.com/org/a',
      `\tref = ${REF_A}`,
      '[submodule "s"]',
      '\tpath = vendor/s',
    ].join('\n'),
  )
  await runCliMain(['--write', gmPath])
  assert.ok(
    mockState.logs.some(m =>
      m.includes('all 1 pinned block(s) current, 1 skipped.'),
    ),
  )

  resetMocks()
  mockState.httpHandler = async () => ({
    body: tarGz,
    ok: true,
    status: 200,
    statusText: 'OK',
  })
  writeFileSync(
    gmPath,
    [
      '# a-v1.0',
      '[submodule "a"]',
      '\tpath = vendor/a',
      '\turl = https://github.com/org/a',
      `\tref = ${REF_A}`,
    ].join('\n'),
  )
  await runCliMain(['--write', gmPath])
  assert.ok(mockState.logs.some(m => m.includes('wrote 1 pin(s).')))

  // Write with no-header error ONLY, and with no-header error + another written.
  resetMocks()
  mockState.httpHandler = async () => ({
    body: tarGz,
    ok: true,
    status: 200,
    statusText: 'OK',
  })
  writeFileSync(
    gmPath,
    [
      '[submodule "nohdr"]',
      '\tpath = vendor/nohdr',
      '\turl = https://github.com/org/nohdr',
      `\tref = ${REF_A}`,
    ].join('\n'),
  )
  await runCliMain(['--write', gmPath])
  assert.ok(
    mockState.errors.some(m =>
      m.includes('1 block(s) drifted with no header to attach a pin to'),
    ),
  )

  resetMocks()
  mockState.httpHandler = async () => ({
    body: tarGz,
    ok: true,
    status: 200,
    statusText: 'OK',
  })
  writeFileSync(
    gmPath,
    [
      '[submodule "nohdr"]',
      '\tpath = vendor/nohdr',
      '\turl = https://github.com/org/nohdr',
      `\tref = ${REF_A}`,
      '# ok-v1.0',
      '[submodule "ok"]',
      '\tpath = vendor/ok',
      '\turl = https://github.com/org/ok',
      `\tref = ${REF_A}`,
    ].join('\n'),
  )
  await runCliMain(['--write', gmPath])
  assert.ok(mockState.errors.some(m => m.includes('(1 other pin(s) written.)')))
})

test('main --set validates args, provisions new blocks, updates existing, and handles fallbacks', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gm-set-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const gmPath = path.join(dir, '.gitmodules')

  // Bad --set args -> exit 2
  writeFileSync(gmPath, '')
  await assert.rejects(() => runCliMain(['--set', 'only-one', gmPath]), {
    exitCode: 2,
    name: 'ScriptExit',
  })

  // Missing block -> exit 1
  await assert.rejects(() => runCliMain(['--set', 'missing', REF_A, gmPath]), {
    exitCode: 1,
    name: 'ScriptExit',
  })

  // New block without --label -> exit 1
  writeFileSync(
    gmPath,
    [
      '[submodule "fresh"]',
      '\tpath = vendor/fresh',
      '\turl = https://github.com/org/fresh',
    ].join('\n'),
  )
  await assert.rejects(() => runCliMain(['--set', 'fresh', REF_A, gmPath]), {
    exitCode: 1,
    name: 'ScriptExit',
  })

  // New block with --label (GitHub archive without date) -> provisions both lines
  resetMocks()
  mockState.httpHandler = async () => ({
    body: 'raw-bytes',
    ok: true,
    status: 200,
    statusText: 'OK',
  })
  await runCliMain([
    '--set',
    'vendor/fresh',
    REF_A,
    '--label',
    'fresh-v1.0',
    gmPath,
  ])
  const provisioned = readFileSync(gmPath, 'utf8')
  assert.ok(
    provisioned.includes(`# fresh-v1.0 sha256:${sha256Hex('raw-bytes')}`),
  )
  assert.ok(provisioned.includes(`\tref = ${REF_A}`))
  assert.ok(mockState.logs.some(m => m.includes('provisioned fresh')))

  // Existing block update with CRLF and tar.gz date
  resetMocks()
  const tarGz = makeTarGz((1_700_000_000.).toString(8).padStart(11, '0'))
  mockState.httpHandler = async () => ({
    body: tarGz,
    ok: true,
    status: 200,
    statusText: 'OK',
  })
  writeFileSync(gmPath, provisioned.replace(/\n/g, '\r\n'))
  await runCliMain(['--set', 'fresh', REF_B, gmPath])
  const bumped = readFileSync(gmPath, 'utf8')
  assert.ok(bumped.includes('\r\n'))
  assert.ok(
    bumped.includes(`# fresh-v1.0 (2023-11-14) sha256:${sha256Hex(tarGz)}`),
  )
  assert.ok(bumped.includes(`\tref = ${REF_B}`))
  assert.ok(mockState.logs.some(m => m.includes('set fresh')))

  // GitHub 404 non-materialized -> abortScript(1); non-404 -> throws
  resetMocks()
  mockState.httpHandler = async () => ({
    body: '',
    ok: false,
    status: 404,
    statusText: 'Not Found',
  })
  await assert.rejects(() => runCliMain(['--set', 'fresh', REF_A, gmPath]), {
    exitCode: 1,
    name: 'ScriptExit',
  })

  mockState.httpHandler = async () => ({
    body: '',
    ok: false,
    status: 500,
    statusText: 'Server Error',
  })
  await assert.rejects(() => runCliMain(['--set', 'fresh', REF_A, gmPath]), {
    message: /HTTP 500/,
  })

  // Materialize vendor/fresh + test GitHub 404 fallback to ls-tree
  const freshWt = path.join(dir, 'vendor', 'fresh')
  mkdirSync(freshWt, { recursive: true })
  writeFileSync(path.join(freshWt, '.git'), 'gitdir: x\n')
  const manifest = '100644 blob 123\tfile.txt\n'
  resetMocks()
  mockState.httpHandler = async () => ({
    body: '',
    ok: false,
    status: 404,
    statusText: 'Not Found',
  })
  mockState.spawnHandler = async (_cmd, args) => {
    if (args.includes('ls-tree')) {
      return { stdout: manifest }
    }
    return { stdout: '1700000000\n' }
  }
  await runCliMain(['--set', 'fresh', REF_A, gmPath])
  assert.ok(
    readFileSync(gmPath, 'utf8').includes(`sha256:${sha256Hex(manifest)}`),
  )

  // Non-GitHub remote: non-materialized (no path) -> abort(1); materialized -> ls-tree
  resetMocks()
  writeFileSync(
    gmPath,
    [
      '# gs-v1.0',
      '[submodule "gs"]',
      '\turl = https://chromium.googlesource.com/gs',
      `\tref = ${REF_A}`,
    ].join('\n'),
  )
  await assert.rejects(() => runCliMain(['--set', 'gs', REF_B, gmPath]), {
    exitCode: 1,
    name: 'ScriptExit',
  })

  writeFileSync(
    gmPath,
    [
      '# gs-v1.0',
      '[submodule "gs"]',
      '\tpath = vendor/fresh',
      '\turl = https://chromium.googlesource.com/gs',
      `\tref = ${REF_A}`,
    ].join('\n'),
  )
  mockState.spawnHandler = async (_cmd, args) => {
    if (args.includes('ls-tree')) {
      return { stdout: manifest }
    }
    return { stdout: '1700000000\n' }
  }
  await runCliMain(['--set', 'gs', REF_B, gmPath])
  assert.ok(
    readFileSync(gmPath, 'utf8').includes(`sha256:${sha256Hex(manifest)}`),
  )
})

test('CLI entrypoint responds to --describe --json in isolated subprocess', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gm-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  const scriptUrl = pathToFileURL(SCRIPT_PATH).href
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(scriptUrl)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gm-cli-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export async function httpRequest() { throw new Error("blocked") }',
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target && specifier === '../http-request.mts') {
      return { shortCircuit: true, url: 'mock:gm-cli-http' }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const describeRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const parsed = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(parsed.name, 'hash.mts')
})
