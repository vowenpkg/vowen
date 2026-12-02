import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/github/comments/hide.mts',
    import.meta.url,
  ),
)

interface LogCall {
  level: 'error' | 'fail' | 'info' | 'log' | 'substep' | 'success' | 'warn'
  message: string
}

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface HideMockState {
  logs: LogCall[]
  scriptArgs: string[]
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{
    code: number | null
    signal: null
    stdout: string
    stderr: string
  }>
  win32: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.githubHideMocks')
const mockState: HideMockState = {
  logs: [],
  scriptArgs: [],
  spawnCalls: [],
  spawnHandler: async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  }),
  win32: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:hide-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubHideMocks')]
          export function isWin32() {
            return state.win32
          }
        `,
      }
    }
    if (url === 'mock:hide-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubHideMocks')]
          export function getScriptArgs() {
            return [...state.scriptArgs]
          }
          export function getScriptLogger() {
            return {
              info: message => state.logs.push({ level: 'info', message }),
              log: message => state.logs.push({ level: 'log', message }),
              warn: message => state.logs.push({ level: 'warn', message }),
              error: message => state.logs.push({ level: 'error', message }),
              fail: message => state.logs.push({ level: 'fail', message }),
              substep: message => state.logs.push({ level: 'substep', message }),
              success: message => state.logs.push({ level: 'success', message }),
            }
          }
        `,
      }
    }
    if (url === 'mock:hide-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubHideMocks')]
          export function isSpawnError(value) {
            if (!(value instanceof Error)) {
              return false
            }
            return (
              (Object.hasOwn(value, 'code') && value.code !== undefined) ||
              (Object.hasOwn(value, 'errno') && value.errno !== undefined) ||
              (Object.hasOwn(value, 'syscall') && typeof value.syscall === 'string')
            )
          }
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/github/comments/hide.mts')
    ) {
      if (specifier === '../../constants/platform.mts') {
        return { shortCircuit: true, url: 'mock:hide-platform' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:hide-script-output' }
      }
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:hide-child-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  HIDE_REASONS,
  applyFallbackDirectives,
  fallbackPlan,
  isBotAuthor,
  main,
  parseHideReason,
  partitionBotSurfaces,
  reportHidePlan,
  resolveHideInvocation,
  verdictFor,
} = await import('../../../../../.vowen/scripts/github/comments/hide.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.logs.length = 0
  mockState.scriptArgs = []
  mockState.spawnCalls.length = 0
  mockState.win32 = false
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  })
}

function makeSpawnError(
  message: string,
  stderr?: string,
): Error & { code: number; stderr?: string } {
  return Object.assign(new Error(message), {
    code: 1,
    ...(stderr !== undefined ? { stderr } : {}),
  })
}

function makePrData(overrides?: {
  comments?: Array<{
    __typename: string
    author: { __typename?: string | null; login: string | null } | null
    id: string
    isMinimized: boolean
  }>
  reviews?: Array<{
    __typename: string
    author: { __typename?: string | null; login: string | null } | null
    id: string
    isMinimized: boolean
  }>
  threads?: Array<{
    comments: { nodes: Array<{ author: { login: string | null } | null }> }
    id: string
    isResolved: boolean
  }>
}) {
  return {
    data: {
      repository: {
        pullRequest: {
          comments: { nodes: overrides?.comments ?? [] },
          reviewThreads: { nodes: overrides?.threads ?? [] },
          reviews: { nodes: overrides?.reviews ?? [] },
        },
      },
    },
  }
}

test('parseHideReason normalizes valid reasons and rejects unknown values', () => {
  assert.deepEqual(HIDE_REASONS, [
    'ABUSE',
    'DUPLICATE',
    'LOW_QUALITY',
    'OFF_TOPIC',
    'OUTDATED',
    'RESOLVED',
    'SPAM',
  ])
  assert.equal(parseHideReason('resolved'), 'RESOLVED')
  assert.equal(parseHideReason('  low-quality '), 'LOW_QUALITY')
  assert.equal(parseHideReason('off topic'), 'OFF_TOPIC')
  assert.equal(parseHideReason('SPAM'), 'SPAM')
  assert.equal(parseHideReason('bogus'), undefined)
  assert.equal(parseHideReason(''), undefined)
})

test('isBotAuthor detects Bot typename and [bot] suffix', () => {
  assert.equal(isBotAuthor('coderabbitai', { authorTypename: 'Bot' }), true)
  assert.equal(isBotAuthor('SomeTool[BOT]'), true)
  assert.equal(isBotAuthor('alice'), false)
  assert.equal(isBotAuthor('alice', { authorTypename: 'User' }), false)
})

test('partitionBotSurfaces separates bots from humans and skips minimized or authorless nodes', () => {
  const result = partitionBotSurfaces([
    {
      author: { __typename: 'Bot', login: 'coderabbitai' },
      id: 'c1',
      isMinimized: false,
    },
    {
      author: { __typename: 'User', login: 'renovate[bot]' },
      id: 'c2',
    },
    {
      author: { __typename: 'User', login: 'alice' },
      id: 'c3',
      isMinimized: false,
    },
    {
      author: { __typename: 'Bot', login: 'already-hidden' },
      id: 'c4',
      isMinimized: true,
    },
    {
      author: null,
      id: 'c5',
      isMinimized: false,
    },
    {
      author: { login: null },
      id: 'c6',
      isMinimized: false,
    },
  ])

  assert.deepEqual(
    result.bot.map(n => n.id),
    ['c1', 'c2'],
  )
  assert.deepEqual(
    result.human.map(n => n.id),
    ['c3'],
  )
})

test('fallbackPlan dedupes normalized logins and maps directive availability', () => {
  const actions = fallbackPlan([
    'coderabbitai[bot]',
    'CodeRabbitAI',
    'renovate[bot]',
    'unknown-bot',
  ])
  assert.deepEqual(actions, [
    {
      command: '@coderabbitai resolve',
      kind: 'post',
      login: 'coderabbitai',
    },
    {
      kind: 'needs-ui',
      login: 'renovate',
    },
    {
      kind: 'needs-ui',
      login: 'unknown-bot',
    },
  ])
})

test('verdictFor returns 1 if any surface needs UI, otherwise 0', () => {
  assert.equal(verdictFor([]), 0)
  assert.equal(
    verdictFor([
      { id: '1', kind: 'comment', login: 'bot', status: 'minimized' },
      {
        id: '2',
        kind: 'review',
        login: 'coderabbitai',
        status: 'fallback-directive-posted',
      },
    ]),
    0,
  )
  assert.equal(
    verdictFor([
      { id: '1', kind: 'comment', login: 'bot', status: 'minimized' },
      { id: '2', kind: 'comment', login: 'renovate', status: 'needs-ui' },
    ]),
    1,
  )
})

test('resolveHideInvocation validates owner/repo, pr, --reason, --dry-run, and --user', () => {
  const badReason = resolveHideInvocation([
    'org/repo',
    '42',
    '--reason',
    'nope',
  ])
  assert.equal(badReason.kind, 'refused')
  assert.match(badReason.message, /unknown --reason "nope"/)

  const missingArgs = resolveHideInvocation([])
  assert.equal(missingArgs.kind, 'refused')
  assert.match(missingArgs.message, /usage:/)

  const badPr = resolveHideInvocation(['org/repo', 'abc'])
  assert.equal(badPr.kind, 'refused')
  assert.match(badPr.message, /numeric PR/)

  const emptyOwner = resolveHideInvocation(['/repo', '12'])
  assert.equal(emptyOwner.kind, 'refused')
  assert.match(emptyOwner.message, /malformed owner\/repo/)

  const emptyRepo = resolveHideInvocation(['org/', '12'])
  assert.equal(emptyRepo.kind, 'refused')
  assert.match(emptyRepo.message, /malformed owner\/repo/)

  const defaults = resolveHideInvocation(['org/repo', '7'])
  assert.deepEqual(defaults, {
    kind: 'ready',
    target: {
      dryRun: false,
      owner: 'org',
      ownerRepo: 'org/repo',
      pr: 7,
      reason: 'RESOLVED',
      repo: 'repo',
      users: [],
    },
  })

  const full = resolveHideInvocation([
    'org/repo',
    '99',
    '--dry-run',
    '--reason',
    'off-topic',
    '--user',
    'alice',
    '--user',
    'bob',
  ])
  assert.deepEqual(full, {
    kind: 'ready',
    target: {
      dryRun: true,
      owner: 'org',
      ownerRepo: 'org/repo',
      pr: 99,
      reason: 'OFF_TOPIC',
      repo: 'repo',
      users: ['alice', 'bob'],
    },
  })
})

test('reportHidePlan logs threads, surfaces, and fallback actions', () => {
  resetMocks()
  reportHidePlan({
    ownerRepo: 'org/repo',
    pr: 5,
    surfaces: [
      {
        kind: 'review',
        login: 'coderabbitai',
        node: {
          __typename: 'PullRequestReview',
          author: { login: 'coderabbitai' },
          id: 'rev-1',
          isMinimized: false,
        },
      },
      {
        kind: 'comment',
        login: 'renovate[bot]',
        node: {
          __typename: 'IssueComment',
          author: { login: 'renovate[bot]' },
          id: 'com-1',
          isMinimized: false,
        },
      },
    ],
    threads: [{ id: 'thr-1', login: 'coderabbitai[bot]' }],
  })

  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'substep' &&
        l.message.includes('resolveReviewThread(thr-1)'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'substep' &&
        l.message.includes('minimizeComment(rev-1) — coderabbitai review'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'substep' &&
        l.message.includes('post "@coderabbitai resolve" on the PR'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'substep' &&
        l.message.includes('needs-ui — renovate has no verified directive'),
    ),
  )
})

test('applyFallbackDirectives posts verified directives and reports needs-ui bots', async () => {
  resetMocks()
  const results = await applyFallbackDirectives({
    ownerRepo: 'org/repo',
    pr: 10,
    remaining: [
      {
        kind: 'comment',
        login: 'coderabbitai[bot]',
        node: {
          __typename: 'IssueComment',
          author: { login: 'coderabbitai[bot]' },
          id: 'c1',
          isMinimized: false,
        },
      },
      {
        kind: 'review',
        login: 'renovate[bot]',
        node: {
          __typename: 'PullRequestReview',
          author: { login: 'renovate[bot]' },
          id: 'r1',
          isMinimized: false,
        },
      },
    ],
  })

  assert.deepEqual(results, [
    {
      id: 'c1',
      kind: 'comment',
      login: 'coderabbitai[bot]',
      status: 'fallback-directive-posted',
    },
    {
      id: 'r1',
      kind: 'review',
      login: 'renovate[bot]',
      status: 'needs-ui',
    },
  ])
  assert.equal(mockState.spawnCalls.length, 1)
  assert.deepEqual(mockState.spawnCalls[0]?.args, [
    'pr',
    'comment',
    '10',
    '--repo',
    'org/repo',
    '--body',
    '@coderabbitai resolve',
  ])
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('renovate[bot] review r1 needs the PR UI'),
    ),
  )
})

test('main refuses invalid CLI invocation and logs fail', async () => {
  resetMocks()
  mockState.scriptArgs = ['invalid-target']
  const exitCode = await main()
  assert.equal(exitCode, 1)
  assert.equal(mockState.spawnCalls.length, 0)
  assert.equal(mockState.logs[0]?.level, 'fail')
})

test('main throws when fetchPrSurfaces receives no pullRequest node or gh fails', async () => {
  resetMocks()
  mockState.scriptArgs = ['org/repo', '1']
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: JSON.stringify({ data: { repository: { pullRequest: null } } }),
    stderr: '',
  })
  await assert.rejects(() => main(), /cannot load PR surfaces for org\/repo#1/)

  resetMocks()
  mockState.scriptArgs = ['org/repo', '1']
  mockState.spawnHandler = async () => {
    throw makeSpawnError('Command failed: gh', 'GraphQL error from stderr')
  }
  await assert.rejects(() => main(), /GraphQL error from stderr/)

  resetMocks()
  mockState.scriptArgs = ['org/repo', '1']
  mockState.spawnHandler = async () => {
    throw makeSpawnError('Command failed: gh', '')
  }
  await assert.rejects(() => main(), /Command failed: gh/)

  resetMocks()
  mockState.scriptArgs = ['org/repo', '1']
  mockState.spawnHandler = async () => {
    throw new Error('plain non-spawn error')
  }
  await assert.rejects(() => main(), /plain non-spawn error/)
})

test('main --dry-run prints plan without mutations and respects isWin32 shell option', async () => {
  resetMocks()
  mockState.win32 = true
  mockState.scriptArgs = ['org/repo', '15', '--dry-run']
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: JSON.stringify(
      makePrData({
        comments: [
          {
            __typename: 'IssueComment',
            author: { __typename: 'Bot', login: 'coderabbitai' },
            id: 'ic-1',
            isMinimized: false,
          },
        ],
        threads: [
          {
            comments: { nodes: [{ author: { login: 'coderabbitai[bot]' } }] },
            id: 'rt-1',
            isResolved: false,
          },
        ],
      }),
    ),
    stderr: '',
  })

  const exitCode = await main()
  assert.equal(exitCode, 0)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.deepEqual(mockState.spawnCalls[0]?.options, { shell: true })
  assert.ok(
    mockState.logs.some(l =>
      l.message.includes('[hide-comments] plan for org/repo#15:'),
    ),
  )
})

test('main resolves threads (warn on failure), minimizes bot + opted-in human surfaces, and logs success', async () => {
  resetMocks()
  mockState.scriptArgs = [
    'org/repo',
    '22',
    '--reason',
    'outdated',
    '--user',
    'Alice',
  ]
  mockState.spawnHandler = async (_cmd, args) => {
    const query = args.find(a => a.startsWith('query=')) ?? ''
    if (query.includes('CollapseBotComments')) {
      return {
        code: 0,
        signal: null,
        stdout: JSON.stringify(
          makePrData({
            comments: [
              {
                __typename: 'IssueComment',
                author: { __typename: 'User', login: 'alice' },
                id: 'ic-alice',
                isMinimized: false,
              },
              {
                __typename: 'IssueComment',
                author: { __typename: 'User', login: 'bob' },
                id: 'ic-bob',
                isMinimized: false,
              },
            ],
            reviews: [
              {
                __typename: 'PullRequestReview',
                author: { __typename: 'Bot', login: 'coderabbitai' },
                id: 'prr-1',
                isMinimized: false,
              },
            ],
            threads: [
              {
                comments: {
                  nodes: [{ author: { login: 'coderabbitai[bot]' } }],
                },
                id: 'rt-ok',
                isResolved: false,
              },
              {
                comments: {
                  nodes: [{ author: { login: 'coderabbitai[bot]' } }],
                },
                id: 'rt-fail',
                isResolved: false,
              },
            ],
          }),
        ),
        stderr: '',
      }
    }
    if (query.includes('rt-fail')) {
      throw makeSpawnError('failed', 'already resolved')
    }
    return { code: 0, signal: null, stdout: '{}', stderr: '' }
  }

  const exitCode = await main()
  assert.equal(exitCode, 0)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'substep' &&
        l.message.includes('resolved review thread rt-ok'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message.includes('resolveReviewThread(rt-fail) failed'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message.includes('every bot surface is minimized'),
    ),
  )
  const minimizeCalls = mockState.spawnCalls.filter(c =>
    c.args.some(a => a.includes('minimizeComment')),
  )
  assert.equal(minimizeCalls.length, 2)
  assert.ok(
    minimizeCalls.every(c =>
      c.args.some(a => a.includes('classifier: OUTDATED')),
    ),
  )
})

test('main falls back on FORBIDDEN and returns 0 when all bots have directives or 1 when any needs UI', async () => {
  resetMocks()
  mockState.scriptArgs = ['org/repo', '30']
  mockState.spawnHandler = async (_cmd, args) => {
    const query = args.find(a => a.startsWith('query=')) ?? ''
    if (query.includes('CollapseBotComments')) {
      return {
        code: 0,
        signal: null,
        stdout: JSON.stringify(
          makePrData({
            comments: [
              {
                __typename: 'IssueComment',
                author: { __typename: 'Bot', login: 'coderabbitai' },
                id: 'ic-1',
                isMinimized: false,
              },
              {
                __typename: 'IssueComment',
                author: { __typename: 'Bot', login: 'coderabbitai' },
                id: 'ic-2',
                isMinimized: false,
              },
            ],
          }),
        ),
        stderr: '',
      }
    }
    if (query.includes('minimizeComment')) {
      throw makeSpawnError('failed', 'Resource not accessible: FORBIDDEN')
    }
    return { code: 0, signal: null, stdout: '', stderr: '' }
  }

  const okCode = await main()
  assert.equal(okCode, 0)
  const minimizeAttempts = mockState.spawnCalls.filter(c =>
    c.args.some(a => a.includes('minimizeComment')),
  )
  assert.equal(minimizeAttempts.length, 1)
  assert.ok(mockState.logs.some(l => l.level === 'success'))

  resetMocks()
  mockState.scriptArgs = ['org/repo', '31']
  mockState.spawnHandler = async (_cmd, args) => {
    const query = args.find(a => a.startsWith('query=')) ?? ''
    if (query.includes('CollapseBotComments')) {
      return {
        code: 0,
        signal: null,
        stdout: JSON.stringify(
          makePrData({
            comments: [
              {
                __typename: 'IssueComment',
                author: { __typename: 'Bot', login: 'renovate[bot]' },
                id: 'ic-r',
                isMinimized: false,
              },
            ],
          }),
        ),
        stderr: '',
      }
    }
    if (query.includes('minimizeComment')) {
      throw makeSpawnError('failed', 'insufficient permission')
    }
    return { code: 0, signal: null, stdout: '', stderr: '' }
  }

  const failCode = await main()
  assert.equal(failCode, 1)
  assert.equal(
    mockState.logs.some(l => l.level === 'success'),
    false,
  )
})

test('main rethrows unexpected non-FORBIDDEN errors from minimizeComment', async () => {
  resetMocks()
  mockState.scriptArgs = ['org/repo', '40']
  mockState.spawnHandler = async (_cmd, args) => {
    const query = args.find(a => a.startsWith('query=')) ?? ''
    if (query.includes('CollapseBotComments')) {
      return {
        code: 0,
        signal: null,
        stdout: JSON.stringify(
          makePrData({
            comments: [
              {
                __typename: 'IssueComment',
                author: { __typename: 'Bot', login: 'coderabbitai' },
                id: 'ic-err',
                isMinimized: false,
              },
            ],
          }),
        ),
        stderr: '',
      }
    }
    throw makeSpawnError('failed', '502 Bad Gateway')
  }

  await assert.rejects(
    () => main(),
    /minimizeComment\(ic-err\) failed with an unexpected error/,
  )
})

test('CLI entrypoint runs when invoked as main module', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gh-hide-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const describeResult = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(describeResult.stdout, /hides a PR's review noise/)

  const childMock = path.join(dir, 'child.mjs')
  const outputMock = path.join(dir, 'output.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    childMock,
    `export function isSpawnError() { return false }
export async function spawn() {
  return {
    code: 0,
    signal: null,
    stdout: JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            comments: { nodes: [] },
            reviewThreads: { nodes: [] },
            reviews: { nodes: [] },
          },
        },
      },
    }),
    stderr: '',
  }
}
`,
  )
  writeFileSync(
    outputMock,
    `import process from 'node:process'
export function getScriptArgs() {
  return process.argv.slice(2).filter(arg => arg !== '--json')
}
export function getScriptLogger() {
  return {
    info: msg => process.stdout.write(msg + '\\n'),
    log: msg => process.stdout.write(msg + '\\n'),
    warn: msg => process.stderr.write(msg + '\\n'),
    error: msg => process.stderr.write(msg + '\\n'),
    fail: msg => process.stderr.write(msg + '\\n'),
    substep: msg => process.stdout.write(msg + '\\n'),
    success: msg => process.stdout.write(msg + '\\n'),
  }
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/github/comments/hide.mts')) {
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childMock).href)} }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(outputMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const dryRunResult = nodeSpawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, 'org/repo', '123', '--dry-run'],
    { encoding: 'utf8' },
  )
  assert.equal(dryRunResult.status, 0, dryRunResult.stderr)
  assert.match(dryRunResult.stdout, /\[hide-comments\] plan for org\/repo#123:/)
})
