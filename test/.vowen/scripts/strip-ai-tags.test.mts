import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/strip-ai-tags.mts', import.meta.url),
)

interface LogEntry {
  level: 'fail' | 'log' | 'substep' | 'success'
  message: string
}

interface GitCall {
  args: readonly string[]
  options: Record<string, unknown>
}

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface GitResponse {
  status: number | null
  stdout: string | null
}

interface SpawnResponse {
  status: number | null
  stdout: string | null
}

interface StripMockState {
  args: string[]
  gitCalls: GitCall[]
  gitHandler: (
    args: readonly string[],
    options: Record<string, unknown>,
  ) => GitResponse
  logs: LogEntry[]
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => SpawnResponse
  stdoutChunks: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.stripAiTagsMocks')
const mockState: StripMockState = {
  args: [],
  gitCalls: [],
  gitHandler: () => ({ status: 0, stdout: '' }),
  logs: [],
  spawnCalls: [],
  spawnHandler: () => ({ status: 0, stdout: '' }),
  stdoutChunks: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:strip-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.stripAiTagsMocks')]
          export function gitSync(args, options = {}) {
            state.gitCalls.push({ args, options })
            return state.gitHandler(args, options)
          }
        `,
      }
    }
    if (url === 'mock:strip-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.stripAiTagsMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:strip-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.stripAiTagsMocks')]
          export function getScriptArgs() {
            return [...state.args]
          }
          export function writeScriptStdout(chunk) {
            state.stdoutChunks.push(String(chunk))
            return true
          }
          export function getScriptLogger() {
            return {
              fail: message => state.logs.push({ level: 'fail', message }),
              log: message => state.logs.push({ level: 'log', message }),
              substep: message => state.logs.push({ level: 'substep', message }),
              success: message => state.logs.push({ level: 'success', message }),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/strip-ai-tags.mts')) {
      if (specifier === './git/exec.mts') {
        return { shortCircuit: true, url: 'mock:strip-git-exec' }
      }
      if (specifier === './process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:strip-child-process' }
      }
      if (specifier === './process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:strip-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  ghTargetFrom,
  git,
  gitOrDie,
  main,
  messageSubject,
  rewriteMessage,
  stripTagLines,
} = await import('../../../.vowen/scripts/strip-ai-tags.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(t: test.TestContext): void {
  t.after(() => {
    process.exitCode = undefined
  })
  process.exitCode = undefined
  mockState.args = []
  mockState.gitCalls = []
  mockState.gitHandler = () => ({ status: 0, stdout: '' })
  mockState.logs = []
  mockState.spawnCalls = []
  mockState.spawnHandler = () => ({ status: 0, stdout: '' })
  mockState.stdoutChunks = []
}

test('git and gitOrDie forward args, merge env, handle nulls, and throw on failure', t => {
  resetMocks(t)

  mockState.gitHandler = () => ({ status: 0, stdout: '  abc123  \n' })
  assert.deepEqual(git(['rev-parse', 'HEAD']), { status: 0, stdout: 'abc123' })
  assert.equal(mockState.gitCalls[0]?.options.env, process.env)

  mockState.gitHandler = () => ({ status: null, stdout: null })
  assert.deepEqual(
    git(['status'], { env: { GIT_AUTHOR_NAME: 'Test' }, input: 'msg' }),
    { status: 1, stdout: '' },
  )
  const secondOptions = mockState.gitCalls[1]?.options as {
    env: Record<string, string>
    input: string
  }
  assert.equal(secondOptions.env.GIT_AUTHOR_NAME, 'Test')
  assert.equal(secondOptions.input, 'msg')

  mockState.gitHandler = () => ({ status: 0, stdout: 'clean' })
  assert.equal(gitOrDie(['status'], 'status'), 'clean')

  mockState.gitHandler = () => ({ status: 128, stdout: '' })
  assert.throws(() => gitOrDie(['rev-parse', 'bad'], 'resolve base'), {
    message: 'resolve base',
  })
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.logs.at(-1)?.level, 'fail')
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /resolve base failed: git rev-parse bad/,
  )
})

test('rewriteMessage, messageSubject, ghTargetFrom, and stripTagLines handle clean and tagged inputs', () => {
  assert.equal(rewriteMessage('feat: plain commit'), 'feat: plain commit\n')
  assert.equal(
    rewriteMessage('feat: add thing\n\nGenerated with Claude\n'),
    'feat: add thing\n',
  )

  assert.equal(messageSubject('\n\r\n  feat: subject  \nbody'), 'feat: subject')
  assert.equal(messageSubject('  \n\t\r\n'), '')

  assert.deepEqual(ghTargetFrom({ pr: '  owner/repo#42  ' }), {
    kind: 'pr',
    number: '42',
    ownerRepo: 'owner/repo',
  })
  assert.deepEqual(ghTargetFrom({ issue: 'owner/repo#7' }), {
    kind: 'issue',
    number: '7',
    ownerRepo: 'owner/repo',
  })
  assert.equal(ghTargetFrom({}), undefined)
  assert.equal(ghTargetFrom({ pr: '' }), undefined)
  assert.equal(ghTargetFrom({ pr: 'owner-only#1' }), undefined)
  assert.equal(ghTargetFrom({ issue: 'owner/repo#abc' }), undefined)

  assert.equal(
    stripTagLines(
      'Generated with Claude\n-----\n\nSummary line\nCo-authored-by: Claude\nTrailing tag: 🤖',
    ),
    'Summary line',
  )
  assert.equal(
    stripTagLines('Line 1\nGenerated with Claude\nLine 2'),
    'Line 1\nLine 2',
  )
})

test('main handles --text and --stdin pure prose lanes', async t => {
  resetMocks(t)
  mockState.args = ['--text', 'Generated with Claude\n---\nActual body']
  await main()
  assert.deepEqual(mockState.stdoutChunks, ['Actual body\n'])
  assert.equal(process.exitCode, undefined)

  mockState.stdoutChunks = []
  mockState.args = ['--stdin']
  const originalStdin = process.stdin
  t.after(() => {
    Object.defineProperty(process, 'stdin', {
      configurable: true,
      value: originalStdin,
    })
  })
  Object.defineProperty(process, 'stdin', {
    configurable: true,
    value: Readable.from(['Intro\n', 'Co-authored-by: Claude\n']),
  })
  await main()
  assert.deepEqual(mockState.stdoutChunks, ['Intro\n\n'])
})

test('main strips GitHub PR and issue bodies and handles read/dry-run paths', async t => {
  resetMocks(t)
  mockState.args = ['--pr', 'acme/app#11']
  mockState.spawnHandler = () => ({ status: 1, stdout: '' })
  await main()
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /could not read acme\/app#11/,
  )
  assert.deepEqual(mockState.spawnCalls[0]?.args.slice(0, 3), [
    'pr',
    'view',
    '11',
  ])

  resetMocks(t)
  mockState.args = ['--issue', 'acme/app#12']
  mockState.spawnHandler = () => ({ status: 0, stdout: null })
  await main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.logs.at(-1)?.level, 'success')
  assert.match(mockState.logs.at(-1)?.message ?? '', /carries no AI tags/)
  assert.deepEqual(mockState.spawnCalls[0]?.args.slice(0, 3), [
    'issue',
    'view',
    '12',
  ])

  resetMocks(t)
  mockState.args = ['--pr', 'acme/app#13', '--dry-run']
  mockState.spawnHandler = () => ({
    status: 0,
    stdout: 'Summary\nGenerated with Claude',
  })
  await main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.match(mockState.logs.at(-1)?.message ?? '', /would strip 1 line\(s\)/)
})

test('main handles GitHub edit failures and successful edits', async t => {
  resetMocks(t)
  mockState.args = ['--issue', 'acme/app#14']
  mockState.spawnHandler = (_cmd, args) =>
    args[1] === 'view'
      ? { status: 0, stdout: 'Hello\nGenerated with Claude' }
      : { status: 2, stdout: '' }
  await main()
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /could not update acme\/app#14/,
  )

  resetMocks(t)
  mockState.args = ['--pr', 'acme/app#15']
  mockState.spawnHandler = (_cmd, args) =>
    args[1] === 'view'
      ? { status: 0, stdout: 'Hello\nGenerated with Claude' }
      : { status: 0, stdout: '' }
  await main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.logs.at(-1)?.level, 'success')
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /stripped the AI tags from acme\/app#15/,
  )
  assert.equal(mockState.spawnCalls[1]?.args.at(-1), 'Hello')
})

const BASE_SHA = '0000000000000000000000000000000000000000'
const SHA_ONE = '1111111111111111111111111111111111111111'
const SHA_TWO = '2222222222222222222222222222222222222222'

function makeCommitGitHandler(
  overrides: Record<string, string> = {},
): (args: readonly string[]) => GitResponse {
  const responses: Record<string, string> = {
    commitTree: 'new-sha',
    head: SHA_ONE,
    logRange: 'feat: tagged',
    message: 'feat: tagged\n\nGenerated with Claude',
    newTree: 'tree-same',
    origTree: 'tree-same',
    revList: SHA_ONE,
    status: '',
    ...overrides,
  }
  const exactMap: Record<string, string> = {
    [`commit-tree:${responses.origTree!}`]: responses.commitTree!,
    'log:-1:--format=%ad': '2026-01-01T00:00:00Z',
    'log:-1:--format=%ae': 'alice@example.com',
    'log:-1:--format=%an': 'Alice',
    [`log:${BASE_SHA}..HEAD:--format=%B`]: responses.logRange!,
    [`rev-list:--reverse:${BASE_SHA}..HEAD`]: responses.revList!,
    [`rev-parse:${SHA_ONE}^{tree}`]: responses.origTree!,
    'rev-parse:HEAD': responses.head!,
    'rev-parse:main': BASE_SHA,
    'rev-parse:new-sha^{tree}': responses.newTree!,
    'status:--porcelain': responses.status!,
  }
  return args => {
    const key = args.slice(0, 3).join(':')
    if (key === 'log:-1:--format=%B') {
      const sha = args[3] ?? ''
      return {
        status: 0,
        stdout: overrides[`msg:${sha}`] ?? responses.message!,
      }
    }
    const shortKey = args.slice(0, 2).join(':')
    return { status: 0, stdout: exactMap[key] ?? exactMap[shortKey] ?? '' }
  }
}

test('main requires --base when no other lane matches and rejects dirty worktree or empty span', async t => {
  resetMocks(t)
  mockState.args = []
  await main()
  assert.equal(process.exitCode, 1)
  assert.match(mockState.logs.at(-1)?.message ?? '', /pass --base <ref>/)

  resetMocks(t)
  mockState.args = ['--base', 'main']
  mockState.gitHandler = makeCommitGitHandler({ status: ' M file.ts' })
  await main()
  assert.equal(process.exitCode, 1)
  assert.match(mockState.logs.at(-1)?.message ?? '', /worktree is dirty/)

  resetMocks(t)
  mockState.args = ['--base', 'main']
  mockState.gitHandler = makeCommitGitHandler({ revList: '' })
  await main()
  assert.equal(process.exitCode, undefined)
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /nothing between base and HEAD/,
  )
})

test('main commit lane handles empty-after-strip refusal, dry-run, and clean range', async t => {
  resetMocks(t)
  mockState.args = ['--base', 'main']
  mockState.gitHandler = makeCommitGitHandler({ message: '🤖 Build WASM' })
  await main()
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /would leave an EMPTY commit message/,
  )

  resetMocks(t)
  mockState.args = ['--base', 'main', '--dry-run']
  mockState.gitHandler = makeCommitGitHandler({
    head: SHA_TWO,
    [`msg:${SHA_ONE}`]: 'feat: one\n\nGenerated with Claude',
    [`msg:${SHA_TWO}`]: 'feat: two',
    revList: `${SHA_ONE}\n${SHA_TWO}`,
  })
  await main()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.logs[0]?.level, 'substep')
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /dry-run: 1\/2 commit\(s\) would be reworded/,
  )

  resetMocks(t)
  mockState.args = ['--base', 'main']
  mockState.gitHandler = makeCommitGitHandler({ message: 'feat: clean' })
  await main()
  assert.equal(process.exitCode, undefined)
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /1 commit\(s\) scanned — none carry attribution/,
  )
})

test('main commit lane handles tree mismatch, residue detection, and successful rewrite', async t => {
  resetMocks(t)
  mockState.args = ['--base', 'main']
  mockState.gitHandler = makeCommitGitHandler({
    newTree: 'tree-different',
    origTree: 'tree-orig',
  })
  await main()
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /final tree differs from HEAD/,
  )

  resetMocks(t)
  mockState.args = ['--base', 'main']
  mockState.gitHandler = makeCommitGitHandler({
    logRange: 'still has Generated with Claude',
  })
  await main()
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /attribution still present after rewrite/,
  )

  resetMocks(t)
  mockState.args = ['--base', 'main']
  mockState.gitHandler = makeCommitGitHandler()
  await main()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.logs.at(-1)?.level, 'success')
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /reworded 1\/1 commit\(s\); tree byte-identical/,
  )
})

test('CLI entrypoint runs --describe --json and --text in isolated subprocess', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-strip-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  const scriptUrl = pathToFileURL(SCRIPT_PATH).href
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(scriptUrl)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export const REPO_ROOT = ' + JSON.stringify(${JSON.stringify(dir)}),
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target && specifier === './paths.mts') {
      return { shortCircuit: true, url: 'mock:cli-paths' }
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
  const described = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(described.name, 'strip-ai-tags.mts')

  const textRun = nodeSpawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      SCRIPT_PATH,
      '--text',
      'Clean line\nGenerated with Claude',
    ],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(textRun.status, 0, textRun.stderr)
  assert.equal(textRun.stdout, 'Clean line\n')
})
