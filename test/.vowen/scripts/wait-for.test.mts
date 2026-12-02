import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

type GitSyncHandler = (
  args: readonly string[],
  options?: Record<string, unknown>,
) => { stdout?: string | Buffer | undefined }

interface LoggerSink {
  info: (message: string) => void
  log: (message: string) => void
  warn: (message: string) => void
  error: (message: string) => void
  fail: (message: string) => void
}

const GIT_SYNC_MOCK_SYMBOL = Symbol.for('vowen.test.waitFor.gitSync')
const LOGGER_MOCK_SYMBOL = Symbol.for('vowen.test.waitFor.logger')
const ARGS_MOCK_SYMBOL = Symbol.for('vowen.test.waitFor.args')
const globals = globalThis as Record<symbol, unknown>

const scriptOutputUrl = new URL(
  '../../../.vowen/scripts/process/script-output.mts',
  import.meta.url,
).href

const gitExecMockSource = `
const sym = Symbol.for('vowen.test.waitFor.gitSync')
export function gitSync(args, options) {
  const handler = globalThis[sym]
  if (typeof handler !== 'function') {
    throw new Error('Unexpected gitSync call without mock handler')
  }
  return handler(args, options)
}
`

const scriptOutputMockSource = `
import { getScriptArgs as realGetScriptArgs } from ${JSON.stringify(scriptOutputUrl)}
const argsSym = Symbol.for('vowen.test.waitFor.args')
export function getScriptArgs(options) {
  const override = globalThis[argsSym]
  if (typeof override === 'function') {
    return override(options)
  }
  return realGetScriptArgs(options)
}
const sym = Symbol.for('vowen.test.waitFor.logger')
function emit(level, message) {
  const sink = globalThis[sym]
  if (sink && typeof sink[level] === 'function') {
    sink[level](message)
    return
  }
  const stream = level === 'info' || level === 'log' ? process.stdout : process.stderr
  stream.write(message + '\\n')
}
export function getScriptLogger() {
  return {
    info: m => emit('info', m),
    log: m => emit('log', m),
    warn: m => emit('warn', m),
    error: m => emit('error', m),
    fail: m => emit('fail', m),
  }
}
`

const gitExecMockUrl = `data:text/javascript,${encodeURIComponent(gitExecMockSource)}`
const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(scriptOutputMockSource)}`

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/wait-for.mts')) {
      if (specifier === './git/exec.mts') {
        return { shortCircuit: true, url: gitExecMockUrl }
      }
      if (specifier === './process/script-output.mts') {
        return { shortCircuit: true, url: scriptOutputMockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

test.after(() => {
  hooks.deregister()
  delete globals[GIT_SYNC_MOCK_SYMBOL]
  delete globals[LOGGER_MOCK_SYMBOL]
  delete globals[ARGS_MOCK_SYMBOL]
})

const {
  DEFAULT_BUDGET_SECONDS,
  WAIT_CONDITIONS,
  conditionHolds,
  isWaitCondition,
  parseBudgetMs,
  readStatusLines,
  runWaitFor,
} = await import('../../../.vowen/scripts/wait-for.mts')

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/wait-for.mts', import.meta.url),
)

function withGitSyncMock(t: test.TestContext, handler: GitSyncHandler): void {
  const previous = globals[GIT_SYNC_MOCK_SYMBOL]
  globals[GIT_SYNC_MOCK_SYMBOL] = handler
  t.after(() => {
    if (previous === undefined) {
      delete globals[GIT_SYNC_MOCK_SYMBOL]
    } else {
      globals[GIT_SYNC_MOCK_SYMBOL] = previous
    }
  })
}

function captureLogger(t: test.TestContext): {
  events: Array<{ level: keyof LoggerSink; message: string }>
} {
  const events: Array<{ level: keyof LoggerSink; message: string }> = []
  const previous = globals[LOGGER_MOCK_SYMBOL]
  globals[LOGGER_MOCK_SYMBOL] = {
    info: message => events.push({ level: 'info', message }),
    log: message => events.push({ level: 'log', message }),
    warn: message => events.push({ level: 'warn', message }),
    error: message => events.push({ level: 'error', message }),
    fail: message => events.push({ level: 'fail', message }),
  } satisfies LoggerSink
  t.after(() => {
    if (previous === undefined) {
      delete globals[LOGGER_MOCK_SYMBOL]
    } else {
      globals[LOGGER_MOCK_SYMBOL] = previous
    }
  })
  return { events }
}

function withArgv(t: test.TestContext, args: readonly string[]): void {
  const previous = process.argv
  process.argv = ['node', SCRIPT_PATH, ...args]
  t.after(() => {
    process.argv = previous
  })
}

test('isWaitCondition and WAIT_CONDITIONS validate supported conditions', () => {
  assert.deepEqual(WAIT_CONDITIONS, [
    'index-clean',
    'no-peer-staged',
    'tree-clean',
  ])
  assert.equal(isWaitCondition('index-clean'), true)
  assert.equal(isWaitCondition('no-peer-staged'), true)
  assert.equal(isWaitCondition('tree-clean'), true)
  assert.equal(isWaitCondition('unknown'), false)
})

test('parseBudgetMs handles default, custom defaultSeconds, valid --budget, and invalid --budget', () => {
  assert.equal(DEFAULT_BUDGET_SECONDS, 300)
  assert.equal(parseBudgetMs([]), 300_000)
  assert.equal(parseBudgetMs([], { defaultSeconds: 42 }), 42_000)
  assert.equal(parseBudgetMs(['--budget', '15']), 15_000)
  assert.equal(parseBudgetMs(['--budget', '0']), 300_000)
  assert.equal(parseBudgetMs(['--budget', '-5']), 300_000)
  assert.equal(parseBudgetMs(['--budget', 'not-a-number']), 300_000)
  assert.equal(parseBudgetMs(['--budget']), 300_000)
})

test('readStatusLines runs git status --porcelain and strips blank lines', t => {
  const calls: Array<{
    args: readonly string[]
    options?: Record<string, unknown>
  }> = []
  withGitSyncMock(t, (args, options) => {
    calls.push({ args, options })
    return { stdout: ' M src/a.ts\n\n?? temp.txt\n   \n' }
  })

  assert.deepEqual(readStatusLines('/tmp/repo'), [' M src/a.ts', '?? temp.txt'])
  assert.deepEqual(calls, [
    { args: ['status', '--porcelain'], options: { cwd: '/tmp/repo' } },
  ])

  withGitSyncMock(t, () => ({ stdout: undefined }))
  assert.deepEqual(readStatusLines('/tmp/repo'), [])
})

test('conditionHolds evaluates tree-clean, index-clean, and no-peer-staged', () => {
  assert.equal(conditionHolds('tree-clean', []), true)
  assert.equal(conditionHolds('tree-clean', ['?? untracked.txt']), false)

  assert.equal(conditionHolds('index-clean', []), true)
  assert.equal(
    conditionHolds('index-clean', [' M modified.txt', '?? untracked.txt']),
    true,
  )
  assert.equal(conditionHolds('index-clean', ['M  staged.txt']), false)
  assert.equal(conditionHolds('no-peer-staged', ['A  added.txt']), false)
  assert.equal(
    conditionHolds('no-peer-staged', [' M unstaged.txt', '?? untracked.txt']),
    true,
  )
})

test('runWaitFor returns 1 when condition is missing or unknown', async t => {
  const { events } = captureLogger(t)

  withArgv(t, [])
  assert.equal(await runWaitFor(), 1)
  assert.equal(events.length, 4)
  assert.ok(events.every(e => e.level === 'error'))
  assert.match(events[2]?.message ?? '', /\(no arguments\)/)

  events.length = 0
  withArgv(t, ['--bogus'])
  assert.equal(await runWaitFor(), 1)
  assert.match(events[2]?.message ?? '', /Saw: --bogus/)
})

test('runWaitFor succeeds immediately, polls until ready, reports JSON, and handles timeouts', async t => {
  const { events } = captureLogger(t)

  // Immediate success in human mode
  withGitSyncMock(t, () => ({ stdout: '' }))
  withArgv(t, ['tree-clean'])
  assert.equal(await runWaitFor(), 0)
  assert.equal(events.length, 1)
  assert.equal(events[0]?.level, 'log')
  assert.match(events[0]?.message ?? '', /^tree-clean after \d+ms\.$/)

  // Polls once (not ready -> ready) in human mode, triggering onFirstWait and sleep
  events.length = 0
  let pollCount = 0
  withGitSyncMock(t, () => {
    pollCount += 1
    return { stdout: pollCount === 1 ? 'M  dirty.ts\n' : '' }
  })
  withArgv(t, ['index-clean', '--budget', '0.5'])
  assert.equal(await runWaitFor(), 0)
  assert.equal(events[0]?.level, 'log')
  assert.equal(events[0]?.message, 'Waiting for index-clean...')
  assert.match(events[1]?.message ?? '', /^index-clean after \d+ms\.$/)

  // Polls in --json mode without emitting human Waiting message
  events.length = 0
  let jsonPollCount = 0
  withGitSyncMock(t, () => {
    jsonPollCount += 1
    return { stdout: jsonPollCount === 1 ? 'M  dirty.ts\n' : '' }
  })
  const prevArgsMock = globals[ARGS_MOCK_SYMBOL]
  globals[ARGS_MOCK_SYMBOL] = () => [
    'no-peer-staged',
    '--budget',
    '0.5',
    '--json',
  ]
  t.after(() => {
    if (prevArgsMock === undefined) {
      delete globals[ARGS_MOCK_SYMBOL]
    } else {
      globals[ARGS_MOCK_SYMBOL] = prevArgsMock
    }
  })
  assert.equal(await runWaitFor(), 0)
  delete globals[ARGS_MOCK_SYMBOL]
  assert.equal(events.length, 1)
  const payload = JSON.parse(events[0]?.message ?? '{}') as {
    attempts: number
    condition: string
    elapsedMs: number
    timedOut: boolean
  }
  assert.equal(payload.condition, 'no-peer-staged')
  assert.equal(payload.timedOut, false)
  assert.ok(payload.attempts >= 2)

  // Times out when condition never becomes true
  events.length = 0
  withGitSyncMock(t, () => ({ stdout: 'M  still-staged.ts\n' }))
  withArgv(t, ['index-clean', '--budget', '0.02'])
  assert.equal(await runWaitFor(), 1)
  assert.equal(events[0]?.level, 'log')
  assert.equal(events[0]?.message, 'Waiting for index-clean...')
  assert.ok(events.slice(1).every(e => e.level === 'error'))
  assert.match(events[1]?.message ?? '', /Timed out waiting for index-clean\./)
})

test('CLI entrypoint runs via isMainModule and answers --describe --json', t => {
  const describeRes = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  const manifest = JSON.parse(describeRes.stdout) as {
    name: string
    description: string
  }
  assert.equal(manifest.name, 'wait-for.mts')
  assert.match(manifest.description, /repository condition holds/)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-wait-for-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const gitMockPath = path.join(dir, 'git-exec-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    gitMockPath,
    "export function gitSync() { return { stdout: '' } }\n",
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith('/.vowen/scripts/wait-for.mts') &&
      specifier === './git/exec.mts'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(gitMockPath).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const cliRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, 'tree-clean'],
    { encoding: 'utf8' },
  )
  assert.equal(cliRes.status, 0, cliRes.stderr)
  assert.match(cliRes.stdout, /^tree-clean after \d+ms\./)
})
