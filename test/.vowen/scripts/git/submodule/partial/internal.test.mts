import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown> | undefined
}

interface SpawnResult {
  code: number | null
  signal?: NodeJS.Signals | null
  stderr?: string | Buffer
  stdout?: string | Buffer | null
}

interface InternalMockState {
  calls: SpawnCall[]
  handler: ((call: SpawnCall) => Promise<SpawnResult> | SpawnResult) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.git.submodule.partial.internal.mocks')
const mockState: InternalMockState = {
  calls: [],
  handler: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const INTERNAL_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../.vowen/scripts/git/submodule/partial/internal.mts',
      import.meta.url,
    ),
  ),
).href
const CHILD_PROCESS_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../.vowen/scripts/process/child-process.mts',
      import.meta.url,
    ),
  ),
).href
const CHILD_PROCESS_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.git.submodule.partial.internal.mocks')]
export async function spawn(command, args = [], options) {
  const call = { command, args, options }
  state.calls.push(call)
  if (state.handler) {
    return await state.handler(call)
  }
  return { code: 0, signal: null, stdout: '', stderr: '' }
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === INTERNAL_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === CHILD_PROCESS_URL) {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const internalMod =
  await import('../../../../../../.vowen/scripts/git/submodule/partial/internal.mts')

class ExitSentinel extends Error {
  readonly code: number | string | null | undefined

  constructor(code: number | string | null | undefined) {
    super(`process.exit(${String(code)})`)
    this.code = code
  }
}

function captureLogger(t: test.TestContext) {
  const logs: string[] = []
  const errors: string[] = []
  t.mock.method(internalMod.logger, 'log', (msg: unknown) => {
    logs.push(String(msg))
  })
  t.mock.method(internalMod.logger, 'error', (msg: unknown) => {
    errors.push(String(msg))
  })
  return { errors, logs }
}

function mockExit(t: test.TestContext) {
  t.mock.method(process, 'exit', ((code?: number | string | null) => {
    throw new ExitSentinel(code)
  }) as typeof process.exit)
}

beforeEach(() => {
  mockState.calls.length = 0
  mockState.handler = undefined
})

test('runGit handles dryRun, verbose, null exit code, and okReturnCodes', async t => {
  const { errors, logs } = captureLogger(t)

  const dryRes = await internalMod.runGit({ dryRun: true, verbose: false }, [
    'status',
    '--short',
  ])
  assert.equal(dryRes, undefined)
  assert.equal(mockState.calls.length, 0)
  assert.deepEqual(logs, ['git status --short'])

  mockState.handler = () => ({ code: null })
  const quietRes = await internalMod.runGit({ dryRun: false, verbose: false }, [
    'fetch',
  ])
  assert.deepEqual(quietRes, { code: 0 })
  assert.equal(mockState.calls.length, 1)
  assert.deepEqual(mockState.calls[0], {
    args: ['fetch'],
    command: 'git',
    options: { stdio: 'inherit' },
  })
  assert.deepEqual(logs, ['git status --short'])

  mockState.handler = () => ({ code: 1 })
  const allowedRes = await internalMod.runGit(
    { dryRun: false, verbose: true },
    ['diff', '--quiet'],
    { okReturnCodes: [0, 1] },
  )
  assert.deepEqual(allowedRes, { code: 1 })
  assert.deepEqual(logs, ['git status --short', 'git diff --quiet'])
  assert.deepEqual(errors, [])
})

test('runGit logs error and exits 1 on disallowed exit code', async t => {
  const { errors } = captureLogger(t)
  mockExit(t)
  mockState.handler = () => ({ code: 2 })

  await assert.rejects(
    () => internalMod.runGit({ dryRun: false, verbose: false }, ['checkout']),
    err => err instanceof ExitSentinel && err.code === 1,
  )
  assert.deepEqual(errors, ['Git command failed: git checkout'])
})

test('readGitOutput returns stdout, handles null code/stdout, custom okReturnCodes, and exits on failure', async t => {
  const { errors } = captureLogger(t)
  mockExit(t)

  mockState.handler = () => ({ code: 0, stdout: 'hello\n' })
  assert.equal(
    await internalMod.readGitOutput(['rev-parse', 'HEAD']),
    'hello\n',
  )
  assert.deepEqual(mockState.calls[0]?.options, {
    stdio: ['inherit', 'pipe', 'inherit'],
  })

  mockState.handler = () => ({ code: null, stdout: null })
  assert.equal(await internalMod.readGitOutput(['status']), '')

  mockState.handler = () => ({ code: 5, stdout: 'ok-5' })
  assert.equal(
    await internalMod.readGitOutput(['check'], { okReturnCodes: [0, 5] }),
    'ok-5',
  )

  mockState.handler = () => ({ code: 128, stdout: '' })
  await assert.rejects(
    () => internalMod.readGitOutput(['bad-cmd']),
    err => err instanceof ExitSentinel && err.code === 1,
  )
  assert.deepEqual(errors, ['Git command failed: git bad-cmd'])
})

test('checkGitVersion accepts >= min and rejects unparseable or older versions', async t => {
  const { errors } = captureLogger(t)
  mockExit(t)

  for (const version of [
    'git version 2.43.0\n',
    'git version 3.0.0\n',
    'git version 2.44.0\n',
    'git version 2.43.1\n',
  ]) {
    mockState.handler = () => ({ code: 0, stdout: version })
    // oxlint-disable-next-line no-await-in-loop -- sequential version checks
    await internalMod.checkGitVersion([2, 43, 0])
  }
  assert.deepEqual(errors, [])

  mockState.handler = () => ({ code: 0, stdout: 'not a git version' })
  await assert.rejects(
    () => internalMod.checkGitVersion([2, 43, 0]),
    err => err instanceof ExitSentinel && err.code === 1,
  )
  assert.match(errors.at(-1)!, /Couldn't parse git version/)

  for (const oldVersion of [
    'git version 1.99.9',
    'git version 2.42.9',
    'git version 2.43.0',
  ]) {
    mockState.handler = () => ({ code: 0, stdout: oldVersion })
    // oxlint-disable-next-line no-await-in-loop -- sequential version checks
    await assert.rejects(
      () => internalMod.checkGitVersion([2, 43, 1]),
      err => err instanceof ExitSentinel && err.code === 1,
    )
    assert.match(errors.at(-1)!, /Git version is too old/)
  }
})

test('readGitmodules parses sections, comments, CRLF, verbose log, and exits when missing', async t => {
  const { errors, logs } = captureLogger(t)
  mockExit(t)

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'partial-internal-'))
  t.after(() => rmSync(tmpDir, { force: true, recursive: true }))

  await assert.rejects(
    () => internalMod.readGitmodules({ dryRun: false, verbose: false }, tmpDir),
    err => err instanceof ExitSentinel && err.code === 1,
  )
  assert.deepEqual(errors, ["Couldn't parse .gitmodules!"])

  writeFileSync(
    path.join(tmpDir, '.gitmodules'),
    [
      '# top comment before any section',
      'orphan = ignored',
      '',
      '[submodule "deps/foo"] ; section comment',
      '\tpath = deps/foo',
      '\turl = https://example.com/foo.git # inline comment',
      '\tbranch = main',
      '\tsparse-checkout = src include',
      '\tsparse-mode = no-cone',
      '\tnot a key value line',
      '[submodule "deps/bar"]',
      '\tpath = deps/bar',
      '\tshallow = true',
      '',
    ].join('\r\n'),
  )

  const parsedQuiet = await internalMod.readGitmodules(
    { dryRun: false, verbose: false },
    tmpDir,
  )
  assert.equal(logs.length, 0)
  assert.equal(parsedQuiet.byName.size, 2)
  assert.deepEqual(parsedQuiet.byName.get('deps/foo'), {
    branch: 'main',
    name: 'deps/foo',
    path: 'deps/foo',
    'sparse-checkout': 'src include',
    'sparse-mode': 'no-cone',
    url: 'https://example.com/foo.git',
  })
  assert.equal(
    parsedQuiet.byPath.get('deps/bar'),
    parsedQuiet.byName.get('deps/bar'),
  )

  const parsedVerbose = await internalMod.readGitmodules(
    { dryRun: false, verbose: true },
    tmpDir,
  )
  assert.equal(parsedVerbose.byName.size, 2)
  assert.deepEqual(logs, ['parsed 2 submodules from .gitmodules'])
})

test('toWorktreeRelative resolves paths relative to worktreeRoot with forward slashes', () => {
  const root = path.resolve('/tmp/fake-repo')
  const nested = path.join(root, 'packages', 'sub', 'file.txt')
  assert.equal(
    internalMod.toWorktreeRelative(root, nested),
    'packages/sub/file.txt',
  )
  assert.equal(internalMod.toWorktreeRelative(root, root), '')
})

test('getRoots trims and resolves rev-parse outputs', async () => {
  const worktree = path.resolve('/tmp/wt-root')
  const repo = path.resolve('/tmp/wt-root/.git')
  mockState.handler = call => {
    if (call.args[1] === '--show-toplevel') {
      return { code: 0, stdout: `  ${worktree}\n` }
    }
    if (call.args[1] === '--git-dir') {
      return { code: 0, stdout: `  ${repo}\n` }
    }
    return { code: 1, stdout: '' }
  }

  assert.deepEqual(await internalMod.getRoots(), {
    repoRoot: repo,
    worktreeRoot: worktree,
  })
})

test('applySparsePatterns handles default cone, no-cone, dryRun, and invalid sparse-mode', async t => {
  const { errors } = captureLogger(t)
  mockExit(t)

  await internalMod.applySparsePatterns('/sub/wt', '  src/   docs/  ', {
    dryRun: false,
    verbose: false,
  })
  assert.deepEqual(
    mockState.calls.map(c => c.args),
    [
      ['-C', '/sub/wt', 'sparse-checkout', 'init'],
      ['-C', '/sub/wt', 'sparse-checkout', 'set', 'src/', 'docs/'],
    ],
  )

  mockState.calls.length = 0
  await internalMod.applySparsePatterns('/sub/wt', 'README.md', {
    dryRun: false,
    mode: 'no-cone',
    verbose: false,
  })
  assert.deepEqual(
    mockState.calls.map(c => c.args),
    [
      ['-C', '/sub/wt', 'sparse-checkout', 'init', '--no-cone'],
      ['-C', '/sub/wt', 'sparse-checkout', 'set', '--no-cone', 'README.md'],
    ],
  )

  await assert.rejects(
    () =>
      internalMod.applySparsePatterns('/sub/wt', 'src/', {
        dryRun: false,
        mode: 'cone',
        verbose: false,
      }),
    err => err instanceof ExitSentinel && err.code === 1,
  )
  assert.match(errors[0]!, /Unsupported sparse-mode "cone" for \/sub\/wt/)
})
