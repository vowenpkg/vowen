import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

type SpawnHandler = (
  command: string,
  args: readonly string[],
  options?: Record<string, unknown>,
) => Promise<unknown>

type LoggerSink = {
  info: (message: string) => void
  log: (message: string) => void
  warn: (message: string) => void
  error: (message: string) => void
  fail: (message: string) => void
  success: (message: string) => void
}

const SPAWN_MOCK_SYMBOL = Symbol.for('vowen.test.prePushGate.spawn')
const LOGGER_MOCK_SYMBOL = Symbol.for('vowen.test.prePushGate.logger')
const globals = globalThis as Record<symbol, unknown>

const childProcessMockSource = `
const sym = Symbol.for('vowen.test.prePushGate.spawn')
export async function spawn(command, args = [], options = {}) {
  const handler = globalThis[sym]
  if (typeof handler !== 'function') {
    throw new Error('Unexpected spawn call without mock handler')
  }
  return await handler(command, args, options)
}
`

const scriptOutputUrl = new URL(
  '../../../.vowen/scripts/process/script-output.mts',
  import.meta.url,
).href

const scriptOutputMockSource = `
import { scriptStdio } from ${JSON.stringify(scriptOutputUrl)}
export { scriptStdio }
const sym = Symbol.for('vowen.test.prePushGate.logger')
function emit(level, message) {
  const sink = globalThis[sym]
  if (sink && typeof sink[level] === 'function') {
    sink[level](message)
    return
  }
  const stream = level === 'info' || level === 'log' || level === 'success' ? process.stdout : process.stderr
  stream.write(message + '\\n')
}
export function getScriptLogger() {
  return {
    info: m => emit('info', m),
    log: m => emit('log', m),
    warn: m => emit('warn', m),
    error: m => emit('error', m),
    fail: m => emit('fail', m),
    success: m => emit('success', m),
  }
}
`

const childProcessMockUrl = `data:text/javascript,${encodeURIComponent(childProcessMockSource)}`
const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(scriptOutputMockSource)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/pre-push-gate.mts')) {
      if (specifier === './process/child-process.mts') {
        return { shortCircuit: true, url: childProcessMockUrl }
      }
      if (specifier === './process/script-output.mts') {
        return { shortCircuit: true, url: scriptOutputMockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete globals[SPAWN_MOCK_SYMBOL]
  delete globals[LOGGER_MOCK_SYMBOL]
})

const prePushGate = await import('../../../.vowen/scripts/pre-push-gate.mts')

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/pre-push-gate.mts', import.meta.url),
)

function withSpawnMock(t: test.TestContext, handler: SpawnHandler): void {
  const previous = globals[SPAWN_MOCK_SYMBOL]
  globals[SPAWN_MOCK_SYMBOL] = handler
  t.after(() => {
    if (previous === undefined) {
      delete globals[SPAWN_MOCK_SYMBOL]
    } else {
      globals[SPAWN_MOCK_SYMBOL] = previous
    }
  })
}

function captureLogger(t: test.TestContext): {
  events: Array<{ level: keyof LoggerSink; message: string }>
} {
  const events: Array<{ level: keyof LoggerSink; message: string }> = []
  const previous = globals[LOGGER_MOCK_SYMBOL]
  const sink: LoggerSink = {
    info: message => events.push({ level: 'info', message }),
    log: message => events.push({ level: 'log', message }),
    warn: message => events.push({ level: 'warn', message }),
    error: message => events.push({ level: 'error', message }),
    fail: message => events.push({ level: 'fail', message }),
    success: message => events.push({ level: 'success', message }),
  }
  globals[LOGGER_MOCK_SYMBOL] = sink
  t.after(() => {
    if (previous === undefined) {
      delete globals[LOGGER_MOCK_SYMBOL]
    } else {
      globals[LOGGER_MOCK_SYMBOL] = previous
    }
  })
  return { events }
}

test('exports expected prepare, verify, and combined gate step lists', () => {
  assert.deepEqual(prePushGate.PREPARE_STEPS, [
    ['pnpm', ['run', 'update']],
    ['pnpm', ['install']],
  ])
  assert.deepEqual(prePushGate.FAST_VERIFY_STEPS, [
    ['pnpm', ['run', 'check', '--all', '--release']],
  ])
  assert.deepEqual(prePushGate.SLOW_VERIFY_STEPS, [])
  assert.deepEqual(prePushGate.VERIFY_STEPS, [
    ...prePushGate.FAST_VERIFY_STEPS,
    ...prePushGate.SLOW_VERIFY_STEPS,
  ])
  assert.deepEqual(prePushGate.GATE_STEPS, [
    ...prePushGate.PREPARE_STEPS,
    ...prePushGate.VERIFY_STEPS,
  ])
})

test('defaultRunStep logs invocation and normalizes spawn exit codes', async t => {
  const { events } = captureLogger(t)

  withSpawnMock(t, async (command, args, options) => {
    assert.equal(command, 'pnpm')
    assert.deepEqual(args, ['run', 'update'])
    assert.equal(options?.stdio, 'inherit')
    return { code: 0, signal: null, stdout: '', stderr: '' }
  })
  assert.equal(await prePushGate.defaultRunStep('pnpm', ['run', 'update']), 0)
  assert.deepEqual(events, [
    { level: 'log', message: '[pre-push-gate] → pnpm run update' },
  ])

  withSpawnMock(t, async () => {
    throw Object.assign(new Error('exit 7'), { code: 7 })
  })
  assert.equal(await prePushGate.defaultRunStep('pnpm', ['install']), 7)

  withSpawnMock(t, async () => {
    throw Object.assign(new Error('enoent'), { code: 'ENOENT' })
  })
  assert.equal(await prePushGate.defaultRunStep('pnpm', ['install']), 1)

  withSpawnMock(t, async () => {
    throw undefined
  })
  assert.equal(await prePushGate.defaultRunStep('pnpm', ['install']), 1)
})

test('runGate sequences prepare and verify phases and handles short-circuit and multi-failure', async t => {
  // All steps pass via injected runStep.
  const ran: string[] = []
  const okRes = await prePushGate.runGate({
    runStep: async (cmd, args) => {
      ran.push(`${cmd} ${args.join(' ')}`)
      return 0
    },
  })
  assert.deepEqual(okRes, { ok: true })
  assert.deepEqual(ran, [
    'pnpm run update',
    'pnpm install',
    'pnpm run check --all --release',
  ])

  // Prepare failure short-circuits before remaining steps.
  const prepRan: string[] = []
  const prepFail = await prePushGate.runGate({
    runStep: async (cmd, args) => {
      const label = `${cmd} ${args.join(' ')}`
      prepRan.push(label)
      return label === 'pnpm run update' ? 2 : 0
    },
  })
  assert.deepEqual(prepFail, {
    ok: false,
    failed: 'pnpm run update',
    failedAll: ['pnpm run update'],
  })
  assert.deepEqual(prepRan, ['pnpm run update'])

  // Verify failure reports failed and failedAll.
  const verifyFail = await prePushGate.runGate({
    runStep: async (cmd, args) =>
      `${cmd} ${args.join(' ')}` === 'pnpm run check --all --release' ? 1 : 0,
  })
  assert.deepEqual(verifyFail, {
    ok: false,
    failed: 'pnpm run check --all --release',
    failedAll: ['pnpm run check --all --release'],
  })

  // Default runStep option works when deps is omitted.
  const { events } = captureLogger(t)
  withSpawnMock(t, async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  }))
  assert.deepEqual(await prePushGate.runGate(), { ok: true })
  assert.equal(events.length, 3)
})

test('main reports green, single red, and multi-step red outcomes', async t => {
  const previousExitCode = process.exitCode
  t.after(() => {
    process.exitCode = previousExitCode
  })

  // Green path
  {
    const { events } = captureLogger(t)
    process.exitCode = 0
    withSpawnMock(t, async () => ({
      code: 0,
      signal: null,
      stdout: '',
      stderr: '',
    }))
    await prePushGate.main()
    assert.equal(process.exitCode, 0)
    assert.equal(
      events.some(
        entry =>
          entry.level === 'success' &&
          entry.message === '[pre-push-gate] GREEN — safe to push.',
      ),
      true,
    )
    assert.equal(
      events.some(
        entry => entry.level === 'log' && entry.message.includes('git push'),
      ),
      true,
    )
  }

  // Single-step failure path
  {
    const { events } = captureLogger(t)
    process.exitCode = 0
    withSpawnMock(t, async (_cmd, args) => {
      if (args[0] === 'install') {
        throw Object.assign(new Error('install failed'), { code: 1 })
      }
      return { code: 0, signal: null, stdout: '', stderr: '' }
    })
    await prePushGate.main()
    assert.equal(process.exitCode, 1)
    assert.equal(
      events.some(
        entry =>
          entry.level === 'fail' &&
          entry.message ===
            '[pre-push-gate] RED at `pnpm install` — fix it before pushing; nothing pushed.',
      ),
      true,
    )
  }

  // Multi-step verify failure path
  {
    const { events } = captureLogger(t)
    process.exitCode = 0
    const mutableVerifySteps =
      prePushGate.FAST_VERIFY_STEPS as unknown as Array<
        readonly [string, readonly string[]]
      >
    mutableVerifySteps.push(['pnpm', ['run', 'extra-check']])
    t.after(() => {
      mutableVerifySteps.pop()
    })
    withSpawnMock(t, async (_cmd, args) => {
      if (args[0] === 'run' && args[1] !== 'update') {
        throw Object.assign(new Error('verify failed'), { code: 1 })
      }
      return { code: 0, signal: null, stdout: '', stderr: '' }
    })
    await prePushGate.main()
    assert.equal(process.exitCode, 1)
    assert.equal(
      events.some(
        entry =>
          entry.level === 'fail' &&
          entry.message ===
            '[pre-push-gate] RED at 2 steps — fix ALL of them before pushing; nothing pushed.',
      ),
      true,
    )
    assert.equal(events.filter(entry => entry.level === 'error').length, 2)
    assert.equal(
      events.some(
        entry =>
          entry.level === 'log' &&
          entry.message.includes('Every required verification ran on purpose'),
      ),
      true,
    )
  }
})

test('CLI entrypoint responds to --help, --describe --json, and executes via node --import registerHooks', t => {
  const helpResult = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpResult.status, 0, helpResult.stderr)
  assert.match(
    helpResult.stdout,
    /Usage: node \.vowen\/scripts\/pre-push-gate\.mts/,
  )

  const describeResult = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  const manifest = JSON.parse(describeResult.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'pre-push-gate.mts')
  assert.match(manifest.description, /before a push/)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pre-push-gate-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const childMockPath = path.join(dir, 'child-process-mock.mjs')
  const loggerMockPath = path.join(dir, 'script-output-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    childMockPath,
    `export async function spawn(cmd, args = []) {
  if (process.env.TEST_FAIL_CMD === cmd + ' ' + args.join(' ')) {
    throw Object.assign(new Error('mock fail'), { code: 3 })
  }
  return { code: 0, signal: null, stdout: '', stderr: '' }
}
`,
  )
  writeFileSync(
    loggerMockPath,
    `export function scriptStdio(stdio) { return stdio }
export function getScriptLogger() {
  return {
    info: m => process.stdout.write(m + '\\n'),
    log: m => process.stdout.write(m + '\\n'),
    warn: m => process.stderr.write(m + '\\n'),
    error: m => process.stderr.write(m + '\\n'),
    fail: m => process.stderr.write(m + '\\n'),
    success: m => process.stdout.write(m + '\\n'),
  }
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/pre-push-gate.mts')) {
      if (specifier === './process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childMockPath).href)} }
      }
      if (specifier === './process/script-output.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(loggerMockPath).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const greenCli = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH],
    { encoding: 'utf8' },
  )
  assert.equal(greenCli.status, 0, greenCli.stderr)
  assert.match(greenCli.stdout, /\[pre-push-gate\] GREEN — safe to push\./)

  const redCli = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH],
    {
      encoding: 'utf8',
      env: { ...process.env, TEST_FAIL_CMD: 'pnpm run update' },
    },
  )
  assert.equal(redCli.status, 1)
  assert.match(redCli.stderr, /RED at `pnpm run update`/)
})
