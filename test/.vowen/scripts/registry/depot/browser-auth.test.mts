import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import type { ChildProcess, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import type { BrowseTask } from '../../../../../.vowen/scripts/browser/browse/task.mts'
import {
  driveDepotBrowserAuth,
  main,
  runDepotCliLogin,
} from '../../../../../.vowen/scripts/registry/depot/browser-auth.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/registry/depot/browser-auth.mts',
    import.meta.url,
  ),
)

class FakeChildProcess extends EventEmitter {
  killedWith: string | undefined
  kill(signal?: NodeJS.Signals | number): boolean {
    this.killedWith = String(signal)
    this.emit('close', null)
    return true
  }
}

function createFakeSpawn(
  setup: (
    child: FakeChildProcess,
    command: string,
    args: readonly string[],
  ) => void,
): typeof spawn {
  return ((command: string, args: readonly string[]) => {
    const child = new FakeChildProcess()
    queueMicrotask(() => setup(child, command, args))
    return child as unknown as ChildProcess
  }) as unknown as typeof spawn
}

function createBrowseTask(overrides: {
  handoff?: () => Promise<unknown>
  call?: <T = unknown>(
    tool: string,
    args?: Record<string, unknown>,
  ) => Promise<T>
}): BrowseTask {
  return {
    tabId: 1,
    call:
      overrides.call ??
      (async <T = unknown,>() => ({ status: 'pending' }) as unknown as T),
    close: async () => {},
    handoff: overrides.handoff ?? (async () => ({ outcome: 'continued' })),
    navigate: async () => ({}),
  }
}

test('runDepotCliLogin handles exit codes, timeouts, ENOENT, and spawn errors', async () => {
  const seenCalls: Array<{ args: readonly string[]; command: string }> = []
  const okResult = await runDepotCliLogin({
    spawnCommand: createFakeSpawn((child, command, args) => {
      seenCalls.push({ args, command })
      child.emit('close', 0)
    }),
  })
  assert.deepEqual(okResult, { code: 0, status: 'completed' })
  assert.deepEqual(seenCalls, [{ args: ['login'], command: 'depot' }])

  const nullCodeResult = await runDepotCliLogin({
    spawnCommand: createFakeSpawn(child => {
      child.emit('close', null)
    }),
  })
  assert.deepEqual(nullCodeResult, { code: 1, status: 'completed' })

  let killedSignal: string | undefined
  const timeoutResult = await runDepotCliLogin({
    spawnCommand: ((_command: string, _args: readonly string[]) => {
      const child = new FakeChildProcess()
      const originalKill = child.kill.bind(child)
      child.kill = (signal?: NodeJS.Signals | number) => {
        killedSignal = String(signal)
        return originalKill(signal)
      }
      return child as unknown as ChildProcess
    }) as unknown as typeof spawn,
    timeoutMs: 15,
  })
  assert.equal(killedSignal, 'SIGTERM')
  assert.deepEqual(timeoutResult, { code: 1, status: 'completed' })

  const unavailableResult = await runDepotCliLogin({
    spawnCommand: createFakeSpawn(child => {
      child.emit(
        'error',
        Object.assign(new Error('not found'), { code: 'ENOENT' }),
      )
    }),
  })
  assert.deepEqual(unavailableResult, { status: 'unavailable' })

  const numericSpawnError = await runDepotCliLogin({
    spawnCommand: createFakeSpawn(child => {
      child.emit('error', Object.assign(new Error('exit 7'), { code: 7 }))
    }),
  })
  assert.deepEqual(numericSpawnError, { code: 7, status: 'completed' })

  await assert.rejects(
    () =>
      runDepotCliLogin({
        spawnCommand: createFakeSpawn(child => {
          child.emit(
            'error',
            Object.assign(new Error('permission denied'), { code: 'EACCES' }),
          )
        }),
      }),
    /permission denied/,
  )

  await assert.rejects(
    () =>
      runDepotCliLogin({
        spawnCommand: createFakeSpawn(child => {
          child.emit('error', new Error('plain error'))
        }),
      }),
    /plain error/,
  )
})

test('driveDepotBrowserAuth validates timeouts, handoff outcomes, origin, and org match', async () => {
  const dummyTask = createBrowseTask({})

  for (const invalidTimeout of [0, -1, 1.5, 300_001]) {
    await assert.rejects(
      () => driveDepotBrowserAuth(dummyTask, { timeoutMs: invalidTimeout }),
      RangeError,
    )
  }

  for (const closedHandoff of [null, 'string', { outcome: 'cancelled' }]) {
    const res = await driveDepotBrowserAuth(
      createBrowseTask({ handoff: async () => closedHandoff }),
    )
    assert.equal(res.status, 'closed')
    assert.match(res.message, /browser page closed/)
  }

  const unexpectedOrigin = await driveDepotBrowserAuth(
    createBrowseTask({
      async call<T = unknown>() {
        return { status: 'unexpected-origin' } as unknown as T
      },
    }),
  )
  assert.equal(unexpectedOrigin.status, 'browser-error')

  const pendingResult = await driveDepotBrowserAuth(
    createBrowseTask({
      async call<T = unknown>() {
        return { status: 'pending' } as unknown as T
      },
    }),
  )
  assert.equal(pendingResult.status, 'browser-error')

  let evalExpression = ''
  const authenticatedTask = createBrowseTask({
    async call<T = unknown>(_tool, args) {
      evalExpression = String(args?.['expression'] ?? '')
      return {
        organizationId: 'org-alpha',
        status: 'authenticated',
        url: 'https://depot.dev/orgs/org-alpha',
      } as unknown as T
    },
  })

  const okAnyOrg = await driveDepotBrowserAuth(authenticatedTask, {
    timeoutMs: 1000,
  })
  assert.deepEqual(okAnyOrg, {
    organizationId: 'org-alpha',
    status: 'authenticated',
    url: 'https://depot.dev/orgs/org-alpha',
  })
  assert.match(evalExpression, /signin\.depot\.dev/)

  const okMatchingOrg = await driveDepotBrowserAuth(authenticatedTask, {
    organization: 'org-alpha',
  })
  assert.equal(okMatchingOrg.status, 'authenticated')

  const wrongOrg = await driveDepotBrowserAuth(authenticatedTask, {
    organization: 'org-beta',
  })
  assert.equal(wrongOrg.status, 'browser-error')
})

test('main handles CLI login outcomes and browser fallback branches', async t => {
  const stderrMessages: string[] = []
  t.mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array): boolean => {
      stderrMessages.push(String(chunk))
      return true
    },
  )

  await assert.rejects(() => main(['--unknown-flag']))

  const cliFailure = await main([], {
    dependencies: {
      runCliLogin: async () => ({ code: 3, status: 'completed' }),
      withBrowseTask: async () => {
        throw new Error('should not launch browser')
      },
    },
  })
  assert.equal(cliFailure.exitCode, 1)
  assert.deepEqual(cliFailure.data, {
    __proto__: null,
    code: 3,
    status: 'cli-error',
  })
  assert.match(stderrMessages.at(-1) ?? '', /exit code 3/)

  const cliSuccess = await main(['--json'], {
    dependencies: {
      runCliLogin: async () => ({ code: 0, status: 'completed' }),
      withBrowseTask: async () => {
        throw new Error('should not launch browser')
      },
    },
  })
  assert.deepEqual(cliSuccess, {
    data: { method: 'cli', status: 'authenticated' },
    exitCode: 0,
  })

  let browseAllowedOrigins: readonly string[] = []
  let browseGroup = ''
  let browseTargetUrl = ''
  const browserSuccess = await main([], {
    dependencies: {
      runCliLogin: async () => ({ status: 'unavailable' }),
      withBrowseTask: async (opts, callback) => {
        browseAllowedOrigins = opts.allowedOrigins
        browseGroup = opts.group
        browseTargetUrl = opts.targetUrl
        return await callback(
          createBrowseTask({
            async call<T = unknown>() {
              return {
                organizationId: 'org-1',
                status: 'authenticated',
                url: 'https://depot.dev/orgs/org-1',
              } as unknown as T
            },
          }),
        )
      },
    },
  })
  assert.deepEqual(browseAllowedOrigins, [
    'https://depot.dev',
    'https://signin.depot.dev',
  ])
  assert.equal(browseGroup, 'depot-auth')
  assert.equal(browseTargetUrl, 'https://depot.dev/orgs')
  assert.deepEqual(browserSuccess, {
    data: {
      method: 'browser',
      organizationId: 'org-1',
      status: 'authenticated',
      url: 'https://depot.dev/orgs/org-1',
    },
    exitCode: 0,
  })

  const browserClosed = await main([], {
    dependencies: {
      runCliLogin: async () => ({ status: 'unavailable' }),
      withBrowseTask: async (_opts, callback) =>
        await callback(
          createBrowseTask({ handoff: async () => ({ outcome: 'cancelled' }) }),
        ),
    },
  })
  assert.equal(browserClosed.exitCode, 1)
  assert.equal((browserClosed.data as { status: string }).status, 'closed')
  assert.match(stderrMessages.at(-1) ?? '', /browser page closed/)

  const browserThrown = await main([], {
    dependencies: {
      runCliLogin: async () => ({ status: 'unavailable' }),
      withBrowseTask: async () => {
        throw new Error('chrome unavailable')
      },
    },
  })
  assert.equal(browserThrown.exitCode, 1)
  assert.equal(
    (browserThrown.data as { status: string }).status,
    'browser-error',
  )
  assert.match(stderrMessages.at(-1) ?? '', /could not inspect/)
})

test('CLI entrypoint responds to --describe --json and runs main via runMain', t => {
  const describeResult = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  const described = JSON.parse(describeResult.stdout) as {
    description?: string
  }
  assert.match(described.description ?? '', /Depot sign-in/)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-depot-auth-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { EventEmitter } from 'node:events'
          export function spawn() {
            const child = new EventEmitter()
            child.kill = () => {}
            queueMicrotask(() => child.emit('close', 0))
            return child
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/depot/browser-auth.mts') &&
      specifier === 'node:child_process'
    ) {
      return { shortCircuit: true, url: 'mock:child-process' }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const cliResult = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(cliResult.status, 0, cliResult.stderr)
  const parsed = JSON.parse(cliResult.stdout) as {
    data?: { method?: string; status?: string }
    exitCode?: number
    ok?: boolean
  }
  assert.equal(parsed.ok, true)
  assert.equal(parsed.exitCode, 0)
  assert.deepEqual(parsed.data, {
    method: 'cli',
    status: 'authenticated',
  })
})
