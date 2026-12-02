import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

const OPEN_BROWSE_MOCK_KEY = Symbol.for(
  'vowen.test.auth-navigation.openBrowseTask',
)

type OpenBrowseTaskMock = (options: {
  allowedOrigins: readonly string[]
  group: string
  targetUrl: string
}) => Promise<unknown>

registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith(
        '/.vowen/scripts/ai/browser/auth-navigation.mts',
      ) &&
      specifier === '../../browser/browse/task.mts'
    ) {
      return { shortCircuit: true, url: 'mock://auth-navigation-task.mjs' }
    }
    return nextResolve(specifier, ctx)
  },
  load(url, ctx, nextLoad) {
    if (url === 'mock://auth-navigation-task.mjs') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `export function openBrowseTask(options) {
          return globalThis[Symbol.for('vowen.test.auth-navigation.openBrowseTask')](options)
        }`,
      }
    }
    return nextLoad(url, ctx)
  },
})

const { withBrowserAuthNavigation } =
  await import('../../../../../.vowen/scripts/ai/browser/auth-navigation.mts')

function setOpenBrowseMock(fn: OpenBrowseTaskMock, t: test.TestContext): void {
  const g = globalThis as Record<symbol, unknown>
  g[OPEN_BROWSE_MOCK_KEY] = fn
  t.after(() => {
    delete g[OPEN_BROWSE_MOCK_KEY]
  })
}

test('withBrowserAuthNavigation succeeds when run never opens a browser', async t => {
  let called = false
  setOpenBrowseMock(async () => {
    called = true
    throw new Error('should not open')
  }, t)

  const value = await withBrowserAuthNavigation(
    'auth-test',
    async () => 'done',
    { allowedOrigins: ['https://auth.example'] },
  )
  assert.equal(value, 'done')
  assert.equal(called, false)
})

test('withBrowserAuthNavigation validates origins, deduplicates same target, blocks second target and post-run calls', async t => {
  let openCalls = 0
  let closeCalls = 0
  let handoffReason = ''

  setOpenBrowseMock(async options => {
    openCalls += 1
    assert.equal(options.group, 'oauth-group')
    assert.equal(options.targetUrl, 'https://auth.example/login?x=1')
    return {
      tabId: 1,
      call: async () => undefined,
      close: async () => {
        closeCalls += 1
      },
      handoff: async (reason: string) => {
        handoffReason = reason
        return { outcome: 'continued' }
      },
      navigate: async () => undefined,
    }
  }, t)

  let capturedOpen: ((url: string) => Promise<void>) | undefined
  const result = await withBrowserAuthNavigation(
    'oauth-group',
    async open => {
      capturedOpen = open
      await assert.rejects(
        () => open('https://evil.example/login'),
        /outside the allowed origins/,
      )
      const first = open('https://auth.example/login?x=1')
      const deduped = open('https://auth.example/login?x=1')
      assert.equal(first, deduped)
      await assert.rejects(
        () => open('https://auth.example/other'),
        /requested a second target/,
      )
      await first
      return 42
    },
    { allowedOrigins: ['https://auth.example'] },
  )

  assert.equal(result, 42)
  assert.equal(openCalls, 1)
  assert.equal(closeCalls, 1)
  assert.match(handoffReason, /Complete the sign-in or approval in Chrome/)
  await assert.rejects(
    () => capturedOpen!('https://auth.example/login?x=1'),
    /Browser authentication has finished\./,
  )
})

test('withBrowserAuthNavigation rejects when handoff does not continue', async t => {
  for (const handoffResult of [null, 'continued', { outcome: 'cancelled' }]) {
    let closed = 0
    setOpenBrowseMock(
      async () => ({
        tabId: 2,
        call: async () => undefined,
        close: async () => {
          closed += 1
        },
        handoff: async () => handoffResult,
        navigate: async () => undefined,
      }),
      t,
    )

    await assert.rejects(
      () =>
        withBrowserAuthNavigation(
          'handoff-fail',
          open => open('https://auth.example/start'),
          { allowedOrigins: ['https://auth.example'] },
        ),
      /handoff did not continue/,
    )
    assert.equal(closed, 1)
  }
})

test('withBrowserAuthNavigation supports onOpened, retainOnFailure, and cleanup failure propagation', async t => {
  let closedCount = 0
  let onOpenedUrl = ''

  setOpenBrowseMock(
    async () => ({
      tabId: 3,
      call: async () => undefined,
      close: async () => {
        closedCount += 1
      },
      handoff: async () => {
        throw new Error('handoff should not be called when onOpened is set')
      },
      navigate: async () => undefined,
    }),
    t,
  )

  const retained = await withBrowserAuthNavigation(
    'retain-task',
    async open => {
      await open('https://auth.example/callback')
      return { ok: false }
    },
    {
      allowedOrigins: ['https://auth.example'],
      onOpened: async (_task, url) => {
        onOpenedUrl = url
      },
      retainOnFailure: async res => !res.ok,
    },
  )
  assert.deepEqual(retained, { ok: false })
  assert.equal(onOpenedUrl, 'https://auth.example/callback')
  assert.equal(closedCount, 0)

  const notRetained = await withBrowserAuthNavigation(
    'close-task',
    async open => {
      await open('https://auth.example/callback')
      return { ok: true }
    },
    {
      allowedOrigins: ['https://auth.example'],
      onOpened: async () => undefined,
      retainOnFailure: async res => !res.ok,
    },
  )
  assert.deepEqual(notRetained, { ok: true })
  assert.equal(closedCount, 1)

  setOpenBrowseMock(
    async () => ({
      tabId: 4,
      call: async () => undefined,
      close: async () => {
        throw new Error('close failed')
      },
      handoff: async () => ({ outcome: 'continued' }),
      navigate: async () => undefined,
    }),
    t,
  )

  await assert.rejects(
    () =>
      withBrowserAuthNavigation(
        'close-error',
        async open => {
          await open('https://auth.example/ok')
          return 'ok'
        },
        { allowedOrigins: ['https://auth.example'] },
      ),
    /close failed/,
  )
})

test('withBrowserAuthNavigation awaits pending open failure on run exit without unhandled rejection', async t => {
  setOpenBrowseMock(async () => {
    await new Promise(resolve => setTimeout(resolve, 10))
    throw new Error('open failed later')
  }, t)

  const value = await withBrowserAuthNavigation(
    'pending-open-fail',
    async open => {
      void open('https://auth.example/slow')
      return 'early-return'
    },
    { allowedOrigins: ['https://auth.example'] },
  )
  assert.equal(value, 'early-return')
})
