import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'

interface SpawnCall {
  readonly args: readonly string[]
  readonly command: string
  readonly options: Record<string, unknown>
}

interface MockState {
  buildCalls: Array<readonly string[]>
  buildResult: {
    readonly args: string[]
    readonly env: Record<string, string | undefined>
    readonly executable: string
  }
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{
    readonly code?: number | null | undefined
    readonly stderr?: string | undefined
    readonly stdout?: string | undefined
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.prCareStackMergeMocks')
const mockState: MockState = {
  buildCalls: [],
  buildResult: {
    args: ['exec', '--', 'gh'],
    env: { FNOX_TEST: '1' },
    executable: '/mock/bin/fnox',
  },
  spawnCalls: [],
  spawnHandler: async () => ({ code: 0, stderr: '', stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:stack-merge-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prCareStackMergeMocks')]
          export async function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:stack-merge-fnox') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prCareStackMergeMocks')]
          export function buildFnoxGhInvocation(command) {
            state.buildCalls.push(command)
            return {
              ...state.buildResult,
              args: ['exec', '--', ...command],
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/github/pr/care/stack-merge.mts',
      )
    ) {
      if (specifier === '../../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:stack-merge-child-process' }
      }
      if (specifier === '../../../auth/gh/fnox.mts') {
        return { shortCircuit: true, url: 'mock:stack-merge-fnox' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  commandStackMerge,
  commandStackMergePlan,
  commandStackMergeStatus,
  runProtectedGh,
} =
  await import('../../../../../../.vowen/scripts/github/pr/care/stack-merge.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

interface GhStubResult {
  readonly exitCode: number
  readonly stderr: string
  readonly stdout: string
}

function captureOutput(t: test.TestContext): {
  readonly stderr: string[]
  readonly stdout: string[]
} {
  const stdout: string[] = []
  const stderr: string[] = []
  t.mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array): boolean => {
      stdout.push(typeof chunk === 'string' ? chunk : chunk.toString())
      return true
    },
  )
  t.mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array): boolean => {
      stderr.push(typeof chunk === 'string' ? chunk : chunk.toString())
      return true
    },
  )
  return { stderr, stdout }
}

function okJson(data: unknown): GhStubResult {
  return { exitCode: 0, stderr: '', stdout: JSON.stringify(data) }
}

function makePr(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    baseRefName: 'main',
    baseRefOid: 'trunk111111111111',
    headRefName: 'feat/one',
    headRefOid: 'head1111111111111',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergedAt: null,
    number: 101,
    reviewDecision: 'APPROVED',
    state: 'OPEN',
    statusCheckRollup: [
      { conclusion: 'SUCCESS', name: 'ci', status: 'COMPLETED' },
    ],
    ...overrides,
  }
}

function makeStack(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    base: { ref: 'main' },
    number: 7,
    pull_requests: [
      {
        head: { ref: 'feat/one', sha: 'head1111111111111' },
        number: 101,
        state: 'open',
      },
    ],
    ...overrides,
  }
}

function createGhPorts(
  responder: (args: readonly string[]) => GhStubResult | Promise<GhStubResult>,
): {
  readonly calls: Array<readonly string[]>
  readonly ports: {
    readonly runGh: (args: readonly string[]) => Promise<GhStubResult>
  }
} {
  const calls: Array<readonly string[]> = []
  return {
    calls,
    ports: {
      runGh: async (args: readonly string[]) => {
        calls.push(args)
        return responder(args)
      },
    },
  }
}

function createStackPorts(
  options: {
    readonly mergeHandler?: (args: readonly string[]) => GhStubResult
    readonly pr?: (args: readonly string[]) => unknown
    readonly stack?: Record<string, unknown>
    readonly stackDetail?: Record<string, unknown>
    readonly trunkSha?: () => string
  } = {},
): {
  readonly ports: {
    readonly runGh: (args: readonly string[]) => Promise<GhStubResult>
  }
} {
  const stack = options.stack ?? makeStack()
  return createGhPorts(args => {
    if (args[1]?.includes('/stacks?')) {
      return okJson([stack])
    }
    if (args[1] === 'repos/octo/repo/stacks/7') {
      return okJson(options.stackDetail ?? stack)
    }
    if (args[1]?.includes('/git/ref/heads/')) {
      return okJson({
        object: {
          sha: options.trunkSha ? options.trunkSha() : 'trunk111111111111',
        },
      })
    }
    if (args[0] === 'pr') {
      return okJson(options.pr ? options.pr(args) : makePr())
    }
    if (
      args[1] === 'repos/octo/repo/pulls/101/merge-async' &&
      options.mergeHandler
    ) {
      return options.mergeHandler(args)
    }
    throw new Error(`unexpected args: ${args.join(' ')}`)
  })
}

test('runProtectedGh builds fnox invocation and normalizes spawn output', async () => {
  mockState.buildCalls.length = 0
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = async () => ({
    code: 0,
    stderr: 'warn',
    stdout: 'ok',
  })

  const ok = await runProtectedGh(['api', 'user'])
  assert.deepEqual(ok, { exitCode: 0, stderr: 'warn', stdout: 'ok' })
  assert.deepEqual(mockState.buildCalls, [['gh', 'api', 'user']])
  assert.deepEqual(mockState.spawnCalls, [
    {
      args: ['exec', '--', 'gh', 'api', 'user'],
      command: '/mock/bin/fnox',
      options: {
        env: { FNOX_TEST: '1' },
        shell: false,
        stdio: 'pipe',
        stdioString: true,
        throws: false,
      },
    },
  ])

  mockState.spawnHandler = async () => ({
    code: null,
    stderr: undefined,
    stdout: undefined,
  })
  assert.deepEqual(await runProtectedGh(['status']), {
    exitCode: 1,
    stderr: '',
    stdout: '',
  })
})

test('commandStackMergePlan uses default ports via runProtectedGh and reports ready multi-PR stack', async t => {
  const out = captureOutput(t)
  const stack = makeStack({
    pull_requests: [
      {
        head: { ref: 'feat/one', sha: 'head1111111111111' },
        number: 101,
        state: 'open',
      },
      {
        head: { ref: 'feat/two', sha: 'head2222222222222' },
        number: 102,
        state: 'open',
      },
      {
        head: { ref: 'feat/three', sha: 'head3333333333333' },
        number: 103,
        state: 'open',
      },
    ],
  })

  mockState.spawnHandler = async (_cmd, args) => {
    const ghArgs = args.slice(3)
    if (ghArgs[0] === 'api' && ghArgs[1]?.includes('/stacks?')) {
      return { code: 0, stderr: '', stdout: JSON.stringify([stack]) }
    }
    if (ghArgs[0] === 'api' && ghArgs[1] === 'repos/octo/repo/stacks/7') {
      return { code: 0, stderr: '', stdout: JSON.stringify(stack) }
    }
    if (
      ghArgs[0] === 'api' &&
      ghArgs[1] === 'repos/octo/repo/git/ref/heads/main'
    ) {
      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify({ object: { sha: 'trunk111111111111' } }),
      }
    }
    if (ghArgs[0] === 'pr' && ghArgs[2] === '101') {
      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify(
          makePr({
            statusCheckRollup: [
              { conclusion: 'NEUTRAL', name: 'lint', status: 'COMPLETED' },
              { conclusion: 'SKIPPED', name: 'opt', status: 'COMPLETED' },
              { context: 'legacy-ci', state: 'SUCCESS' },
            ],
          }),
        ),
      }
    }
    if (ghArgs[0] === 'pr' && ghArgs[2] === '102') {
      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify(
          makePr({
            baseRefName: 'feat/one',
            baseRefOid: 'head1111111111111',
            headRefName: 'feat/two',
            headRefOid: 'head2222222222222',
            number: 102,
          }),
        ),
      }
    }
    throw new Error(`Unexpected gh args: ${ghArgs.join(' ')}`)
  }

  const code = await commandStackMergePlan('octo/repo', 102)
  assert.equal(code, 0)
  assert.match(out.stdout.join(''), /Stack 7: main → #102/u)
  assert.match(out.stdout.join(''), /#101 main → feat\/one head11111111 ready/u)
  assert.match(
    out.stdout.join(''),
    /#102 feat\/one → feat\/two head22222222 ready/u,
  )
  assert.doesNotMatch(out.stdout.join(''), /#103/u)
  assert.equal(out.stderr.join(''), '')
})

test('commandStackMergePlan reports all blocker types and stale base warning', async t => {
  const out = captureOutput(t)
  const { ports } = createStackPorts({
    pr: () =>
      makePr({
        isDraft: true,
        mergeable: null,
        mergedAt: '2026-01-01T00:00:00Z',
        reviewDecision: null,
        state: 'MERGED',
        statusCheckRollup: [],
      }),
    trunkSha: () => 'trunk-new-sha-0000',
  })

  assert.equal(await commandStackMergePlan('octo/repo', 101, ports), 1)
  assert.match(
    out.stderr.join(''),
    /#101: base is stale; expected main@trunk-new-sh\./u,
  )
  assert.match(
    out.stdout.join(''),
    /blocked: not open; draft; mergeable=unknown; review=unknown; stale base; no check evidence/u,
  )
})

test('commandStackMergePlan reports failing check names and non-array rollup', async t => {
  const out = captureOutput(t)
  const { ports } = createStackPorts({
    pr: () =>
      makePr({
        reviewDecision: 'CHANGES_REQUESTED',
        statusCheckRollup: [
          { conclusion: 'FAILURE', name: 'unit', status: 'COMPLETED' },
          { context: 'legacy-lint' },
          {},
        ],
      }),
  })

  assert.equal(await commandStackMergePlan('octo/repo', 101, ports), 1)
  assert.match(
    out.stdout.join(''),
    /blocked: review=changes_requested; checks=unit,legacy-lint,unnamed check/u,
  )

  const { ports: noArrayPorts } = createStackPorts({
    pr: () => makePr({ statusCheckRollup: null }),
  })
  assert.equal(await commandStackMergePlan('octo/repo', 101, noArrayPorts), 1)
  assert.match(out.stdout.join(''), /no check evidence/u)
})

test('commandStackMergePlan validates inputs, gh errors, JSON responses, and stack consistency', async () => {
  await assert.rejects(
    () =>
      commandStackMergePlan(
        'invalid-repo',
        101,
        createGhPorts(() => okJson([])).ports,
      ),
    /Repository must use owner\/name form\./u,
  )

  await assert.rejects(
    () =>
      commandStackMergePlan(
        'octo/repo',
        101,
        createGhPorts(() => ({
          exitCode: 2,
          stderr: 'boom',
          stdout: 'ignored',
        })).ports,
      ),
    /GitHub CLI request failed\. boom/u,
  )

  await assert.rejects(
    () =>
      commandStackMergePlan(
        'octo/repo',
        101,
        createGhPorts(() => ({
          exitCode: 3,
          stderr: '   ',
          stdout: 'stdout err',
        })).ports,
      ),
    /GitHub CLI request failed\. stdout err/u,
  )

  await assert.rejects(
    () =>
      commandStackMergePlan(
        'octo/repo',
        101,
        createGhPorts(() => ({ exitCode: 4, stderr: '', stdout: '' })).ports,
      ),
    /GitHub CLI request failed\. exit 4/u,
  )

  await assert.rejects(
    () =>
      commandStackMergePlan(
        'octo/repo',
        101,
        createGhPorts(() => ({ exitCode: 0, stderr: '', stdout: '{bad' }))
          .ports,
      ),
    /GitHub CLI returned invalid JSON\./u,
  )

  await assert.rejects(
    () =>
      commandStackMergePlan(
        'octo/repo',
        101,
        createGhPorts(() => okJson({ not: 'an array' })).ports,
      ),
    /GitHub stack response has an invalid stack list\./u,
  )

  await assert.rejects(
    () =>
      commandStackMergePlan(
        'octo/repo',
        101,
        createGhPorts(() => okJson([])).ports,
      ),
    /Expected one stack containing PR 101; found 0\./u,
  )

  await assert.rejects(
    () =>
      commandStackMergePlan(
        'octo/repo',
        101,
        createStackPorts({
          stackDetail: makeStack({ pull_requests: [] }),
        }).ports,
      ),
    /PR 101 is no longer in stack 7\./u,
  )

  await assert.rejects(
    () =>
      commandStackMergePlan(
        'octo/repo',
        101,
        createStackPorts({
          pr: () => makePr({ headRefOid: 'different-sha' }),
        }).ports,
      ),
    /Stack topology changed while reading PR 101; refresh the plan\./u,
  )

  await assert.rejects(
    () =>
      commandStackMergePlan(
        'octo/repo',
        101,
        createGhPorts(() => okJson(['not-an-object'])).ports,
      ),
    /GitHub stack response has an invalid stack\./u,
  )

  await assert.rejects(
    () =>
      commandStackMergePlan(
        'octo/repo',
        101,
        createGhPorts(() =>
          okJson([{ base: { ref: '' }, number: 1, pull_requests: [] }]),
        ).ports,
      ),
    /GitHub stack response is missing stack base ref\./u,
  )

  await assert.rejects(
    () =>
      commandStackMergePlan(
        'octo/repo',
        101,
        createGhPorts(() =>
          okJson([{ base: { ref: 'main' }, number: 1.5, pull_requests: [] }]),
        ).ports,
      ),
    /GitHub stack response has an invalid stack number\./u,
  )
})

test('commandStackMerge validates flags, readiness, head SHA, and stack drift', async t => {
  const out = captureOutput(t)

  await assert.rejects(
    () =>
      commandStackMerge(
        'octo/repo',
        101,
        new Map([['merge-method', 'squash']]),
        createGhPorts(() => okJson([])).ports,
      ),
    /Missing --expected-head\./u,
  )

  await assert.rejects(
    () =>
      commandStackMerge(
        'octo/repo',
        101,
        new Map([
          ['expected-head', 'head1111111111111'],
          ['merge-method', 'fast-forward'],
        ]),
        createGhPorts(() => okJson([])).ports,
      ),
    /--merge-method must be merge, squash, or rebase\./u,
  )

  const blockedPorts = createStackPorts({
    pr: () => makePr({ isDraft: true }),
  }).ports

  assert.equal(
    await commandStackMerge(
      'octo/repo',
      101,
      new Map([
        ['expected-head', 'head1111111111111'],
        ['merge-method', 'merge'],
      ]),
      blockedPorts,
    ),
    1,
  )
  assert.match(out.stderr.join(''), /Stack requirements are not met/u)

  const readyPorts = createStackPorts().ports

  assert.equal(
    await commandStackMerge(
      'octo/repo',
      101,
      new Map([
        ['expected-head', 'wrong-head'],
        ['merge-method', 'rebase'],
      ]),
      readyPorts,
    ),
    1,
  )
  assert.match(out.stderr.join(''), /Expected head SHA does not match/u)

  let trunkReads = 0
  const driftPorts = createStackPorts({
    pr: () =>
      makePr({
        baseRefOid:
          trunkReads === 1 ? 'trunk111111111111' : 'trunk222222222222',
      }),
    trunkSha: () => {
      trunkReads += 1
      return trunkReads === 1 ? 'trunk111111111111' : 'trunk222222222222'
    },
  }).ports

  assert.equal(
    await commandStackMerge(
      'octo/repo',
      101,
      new Map([
        ['expected-head', 'head1111111111111'],
        ['merge-method', 'squash'],
      ]),
      driftPorts,
    ),
    1,
  )
  assert.match(out.stderr.join(''), /Stack heads or bases changed/u)
})

test('commandStackMerge submits temp request JSON, cleans up temp dir, and handles async responses', async t => {
  const out = captureOutput(t)
  let capturedInputPath = ''
  let capturedRequestBody: unknown

  const makeMergePorts = (mergeResponse: GhStubResult) =>
    createStackPorts({
      mergeHandler: args => {
        const inputFlagIndex = args.indexOf('--input')
        capturedInputPath = args[inputFlagIndex + 1]!
        assert.equal(existsSync(capturedInputPath), true)
        capturedRequestBody = JSON.parse(
          readFileSync(capturedInputPath, 'utf8'),
        )
        return mergeResponse
      },
    })

  // 202 with details.uuid and multiple HTTP status lines
  const accepted = makeMergePorts({
    exitCode: 0,
    stderr: '',
    stdout:
      'HTTP/1.1 100 Continue\r\n\r\nHTTP/2 202 \r\ncontent-type: application/json\r\n\r\n{"details":{"uuid":"abc-123"}}',
  })
  assert.equal(
    await commandStackMerge(
      'octo/repo',
      101,
      new Map([
        ['expected-head', 'head1111111111111'],
        ['merge-method', 'squash'],
      ]),
      accepted.ports,
    ),
    0,
  )
  assert.deepEqual(capturedRequestBody, {
    bypass_rules: false,
    merge_action: 'default',
    merge_method: 'squash',
    sha: 'head1111111111111',
  })
  assert.equal(existsSync(path.dirname(capturedInputPath)), false)
  assert.match(
    out.stdout.join(''),
    /Stack merge pending; uuid=abc-123\. Run merge-status 101 --uuid abc-123\./u,
  )

  // 409 without details object and without uuid
  const conflict = makeMergePorts({
    exitCode: 1,
    stderr: '',
    stdout: 'HTTP/2 409\r\n\r\n{"status":"in_progress"}',
  })
  assert.equal(
    await commandStackMerge(
      'octo/repo',
      101,
      new Map([
        ['expected-head', 'head1111111111111'],
        ['merge-method', 'merge'],
      ]),
      conflict.ports,
    ),
    0,
  )
  assert.match(
    out.stdout.join(''),
    /Stack merge in_progress; verify the pull request state before reporting completion\./u,
  )

  // 409 without status -> defaults to pending
  const conflictPending = makeMergePorts({
    exitCode: 1,
    stderr: '',
    stdout: 'HTTP/2 409\r\n\r\n{"uuid":"top-uuid"}',
  })
  assert.equal(
    await commandStackMerge(
      'octo/repo',
      101,
      new Map([
        ['expected-head', 'head1111111111111'],
        ['merge-method', 'merge'],
      ]),
      conflictPending.ports,
    ),
    0,
  )
  assert.match(out.stdout.join(''), /Stack merge pending; uuid=top-uuid\./u)

  // 200 without status -> unknown -> returns 1
  const unknownStatus = makeMergePorts({
    exitCode: 0,
    stderr: '',
    stdout: 'HTTP/2 200\r\n\r\n{}',
  })
  assert.equal(
    await commandStackMerge(
      'octo/repo',
      101,
      new Map([
        ['expected-head', 'head1111111111111'],
        ['merge-method', 'merge'],
      ]),
      unknownStatus.ports,
    ),
    1,
  )

  // HTTP 422 rejection with stderr vs body fallback
  const rejectedStderr = makeMergePorts({
    exitCode: 1,
    stderr: 'unprocessable',
    stdout: 'HTTP/2 422\r\n\r\n{"message":"nope"}',
  })
  assert.equal(
    await commandStackMerge(
      'octo/repo',
      101,
      new Map([
        ['expected-head', 'head1111111111111'],
        ['merge-method', 'merge'],
      ]),
      rejectedStderr.ports,
    ),
    1,
  )
  assert.match(
    out.stderr.join(''),
    /GitHub rejected the merge request with HTTP 422: unprocessable/u,
  )

  const rejectedBody = makeMergePorts({
    exitCode: 1,
    stderr: '',
    stdout: 'HTTP/2 500\r\n\r\n{"message":"server err"}',
  })
  assert.equal(
    await commandStackMerge(
      'octo/repo',
      101,
      new Map([
        ['expected-head', 'head1111111111111'],
        ['merge-method', 'merge'],
      ]),
      rejectedBody.ports,
    ),
    1,
  )
  assert.match(
    out.stderr.join(''),
    /GitHub rejected the merge request with HTTP 500: \{"message":"server err"\}/u,
  )

  // Unparseable responses: stderr, stdout, exit fallback
  for (const bad of [
    { exitCode: 1, stderr: 'bad transport', stdout: '' },
    { exitCode: 1, stderr: '', stdout: 'plain text failure' },
    { exitCode: 7, stderr: '', stdout: '' },
  ]) {
    assert.equal(
      await commandStackMerge(
        'octo/repo',
        101,
        new Map([
          ['expected-head', 'head1111111111111'],
          ['merge-method', 'merge'],
        ]),
        makeMergePorts(bad).ports,
      ),
      1,
    )
  }
  assert.match(
    out.stderr.join(''),
    /GitHub async merge response could not be parsed: exit 7/u,
  )
})

test('commandStackMergeStatus handles all status variants and missing uuid', async t => {
  const out = captureOutput(t)

  await assert.rejects(
    () =>
      commandStackMergeStatus(
        'octo/repo',
        101,
        new Map(),
        createGhPorts(() => okJson({})).ports,
      ),
    /Missing --uuid\./u,
  )

  assert.equal(
    await commandStackMergeStatus(
      'octo/repo',
      101,
      new Map([['uuid', 'u-1']]),
      createGhPorts(() =>
        okJson({
          details: { message: 'waiting in queue' },
          status: 'enqueued',
        }),
      ).ports,
    ),
    0,
  )
  assert.match(
    out.stdout.join(''),
    /Stack merge enqueued for #101: waiting in queue/u,
  )
  assert.match(out.stdout.join(''), /Enqueued does not mean merged/u)

  assert.equal(
    await commandStackMergeStatus(
      'octo/repo',
      101,
      new Map([['uuid', 'u-2']]),
      createGhPorts(() => okJson({ details: null, status: 'succeeded' })).ports,
    ),
    0,
  )

  assert.equal(
    await commandStackMergeStatus(
      'octo/repo',
      101,
      new Map([['uuid', 'u-3']]),
      createGhPorts(() => okJson({ details: {}, status: 'cancelled' })).ports,
    ),
    1,
  )

  assert.equal(
    await commandStackMergeStatus(
      'octo/repo',
      101,
      new Map([['uuid', 'u-4']]),
      createGhPorts(() => okJson({ status: 'failed' })).ports,
    ),
    1,
  )

  assert.equal(
    await commandStackMergeStatus(
      'octo/repo',
      101,
      new Map([['uuid', 'u-5']]),
      createGhPorts(() => okJson({ status: 'mystery' })).ports,
    ),
    1,
  )
  assert.match(out.stderr.join(''), /Unknown async merge status: mystery/u)
})
