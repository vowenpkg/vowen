import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

type SpawnResult = {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string | Buffer
  stderr: string | Buffer
}

type SpawnHandler = (
  command: string,
  args: readonly string[],
  options?: Record<string, unknown>,
) => Promise<SpawnResult>

interface LoggerSink {
  info: (message: string) => void
  log: (message: string) => void
  warn: (message: string) => void
  error: (message: string) => void
  fail: (message: string) => void
  success: (message: string) => void
}

const SPAWN_MOCK_SYMBOL = Symbol.for('vowen.test.verifySubmoduleSparse.spawn')
const LOGGER_MOCK_SYMBOL = Symbol.for('vowen.test.verifySubmoduleSparse.logger')
const globals = globalThis as Record<symbol, unknown>

const scriptOutputUrl = new URL(
  '../../../.vowen/scripts/process/script-output.mts',
  import.meta.url,
).href

const childProcessMockSource = `
const sym = Symbol.for('vowen.test.verifySubmoduleSparse.spawn')
export async function spawn(command, args = [], options = {}) {
  const handler = globalThis[sym]
  if (typeof handler !== 'function') {
    throw new Error('Unexpected spawn call without mock handler')
  }
  return await handler(command, args, options)
}
`

const scriptOutputMockSource = `
import { getScriptArgs, scriptStdio } from ${JSON.stringify(scriptOutputUrl)}
export { getScriptArgs, scriptStdio }
const sym = Symbol.for('vowen.test.verifySubmoduleSparse.logger')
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

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/verify-submodule-sparse.mts')
    ) {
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

test.after(() => {
  hooks.deregister()
  delete globals[SPAWN_MOCK_SYMBOL]
  delete globals[LOGGER_MOCK_SYMBOL]
})

const { main, parseBlocks, runCheck, runOne } =
  await import('../../../.vowen/scripts/verify-submodule-sparse.mts')

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../.vowen/scripts/verify-submodule-sparse.mts',
    import.meta.url,
  ),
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
  globals[LOGGER_MOCK_SYMBOL] = {
    info: message => events.push({ level: 'info', message }),
    log: message => events.push({ level: 'log', message }),
    warn: message => events.push({ level: 'warn', message }),
    error: message => events.push({ level: 'error', message }),
    fail: message => events.push({ level: 'fail', message }),
    success: message => events.push({ level: 'success', message }),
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
  const previousArgv = process.argv
  const previousExitCode = process.exitCode
  process.argv = ['node', SCRIPT_PATH, ...args]
  process.exitCode = undefined
  t.after(() => {
    process.argv = previousArgv
    process.exitCode = previousExitCode
  })
}

function mockDefaultGitmodulesPath(
  t: test.TestContext,
  targetPath: string,
): void {
  const originalJoin = path.join
  t.mock.method(path, 'join', (...parts: string[]) => {
    if (parts.at(-1) === '.gitmodules') {
      return targetPath
    }
    return originalJoin(...parts)
  })
}

test('parseBlocks parses submodule sections, ignores preamble/comments, and skips empty optional values', () => {
  const text = [
    '# leading comment before any section',
    'orphan-key = ignored',
    '[submodule "alpha"]',
    '\tpath = vendor/alpha',
    '\turl = https://example.com/alpha.git',
    '\tsparse-checkout = src/ include/',
    '\tsparse-mode = no-cone',
    '\tverify = pnpm --filter @x/alpha test',
    '# comment inside block',
    '[submodule "beta"]',
    '\tpath = vendor/beta',
    '\turl = https://example.com/beta.git',
    '\tsparse-checkout =',
    '\tsparse-mode =',
    '\tverify =',
  ].join('\r\n')

  assert.deepEqual(parseBlocks(text), [
    {
      name: 'alpha',
      path: 'vendor/alpha',
      url: 'https://example.com/alpha.git',
      sparse: 'src/ include/',
      sparseMode: 'no-cone',
      verify: 'pnpm --filter @x/alpha test',
    },
    {
      name: 'beta',
      path: 'vendor/beta',
      url: 'https://example.com/beta.git',
      sparse: undefined,
      sparseMode: undefined,
      verify: undefined,
    },
  ])
})

test('runCheck passes when all sparse blocks declare verify and fails for unproven sparse blocks', t => {
  const { events } = captureLogger(t)
  const cleanCode = runCheck([
    {
      name: 'alpha',
      path: 'vendor/alpha',
      url: undefined,
      sparse: 'src/',
      sparseMode: undefined,
      verify: 'pnpm --filter alpha test',
    },
    {
      name: 'beta',
      path: 'vendor/beta',
      url: undefined,
      sparse: 'docs/',
      sparseMode: undefined,
      verify: 'none',
    },
    {
      name: 'gamma',
      path: 'vendor/gamma',
      url: undefined,
      sparse: undefined,
      sparseMode: undefined,
      verify: undefined,
    },
  ])
  assert.equal(cleanCode, 0)
  assert.equal(events.length, 1)
  assert.equal(events[0]?.level, 'success')
  assert.match(events[0]?.message ?? '', /2 sparse block\(s\)/)

  events.length = 0
  const failCode = runCheck([
    {
      name: 'unproven-a',
      path: 'vendor/a',
      url: undefined,
      sparse: 'src/',
      sparseMode: undefined,
      verify: undefined,
    },
    {
      name: 'unproven-b',
      path: 'vendor/b',
      url: undefined,
      sparse: 'lib/',
      sparseMode: undefined,
      verify: undefined,
    },
  ])
  assert.equal(failCode, 1)
  assert.equal(events.length, 3)
  assert.ok(events.every(e => e.level === 'fail'))
  assert.match(events[0]?.message ?? '', /unproven-a/)
  assert.match(events[1]?.message ?? '', /unproven-b/)
  assert.match(events[2]?.message ?? '', /2 sparse block\(s\) with no declared/)
})

test('runOne handles unset/none verify, missing path, and populate failure', async t => {
  const { events } = captureLogger(t)

  assert.equal(
    await runOne(
      {
        name: 'unset',
        path: 'vendor/unset',
        url: undefined,
        sparse: undefined,
        sparseMode: undefined,
        verify: undefined,
      },
      '/repo',
    ),
    0,
  )
  assert.match(events.at(-1)?.message ?? '', /verify = <unset>/)

  assert.equal(
    await runOne(
      {
        name: 'ref-only',
        path: 'vendor/ref',
        url: undefined,
        sparse: 'README.md',
        sparseMode: undefined,
        verify: 'none',
      },
      '/repo',
    ),
    0,
  )
  assert.match(events.at(-1)?.message ?? '', /verify = none/)

  assert.equal(
    await runOne(
      {
        name: 'no-path',
        path: undefined,
        url: undefined,
        sparse: 'src/',
        sparseMode: undefined,
        verify: 'echo ok',
      },
      '/repo',
    ),
    1,
  )
  assert.equal(events.at(-1)?.level, 'fail')
  assert.match(events.at(-1)?.message ?? '', /no `path =`/)

  withSpawnMock(t, async () => ({
    code: 1,
    signal: null,
    stdout: '',
    stderr: '',
  }))
  assert.equal(
    await runOne(
      {
        name: 'pop-fail',
        path: 'vendor/pop-fail',
        url: undefined,
        sparse: 'src/',
        sparseMode: undefined,
        verify: 'echo ok',
      },
      '/repo',
    ),
    1,
  )
  assert.match(events.at(-1)?.message ?? '', /sparse populate.*failed/)
})

test('runOne handles consumer failure for full and sparse blocks', async t => {
  const { events } = captureLogger(t)

  const calls: Array<{
    command: string
    args: readonly string[]
    options?: Record<string, unknown>
  }> = []
  withSpawnMock(t, async (command, args, options) => {
    calls.push({ command, args, options })
    if (command === process.execPath) {
      return { code: 0, signal: null, stdout: '', stderr: '' }
    }
    return { code: 2, signal: null, stdout: '', stderr: '' }
  })

  assert.equal(
    await runOne(
      {
        name: 'consumer-fail-full',
        path: 'vendor/cf',
        url: undefined,
        sparse: undefined,
        sparseMode: undefined,
        verify: 'pnpm test',
      },
      '/repo',
    ),
    1,
  )
  assert.match(events.at(-1)?.message ?? '', /sparse `<full>`/)
  assert.equal(calls[0]?.command, process.execPath)
  assert.deepEqual(calls[0]?.args, [
    '.vowen/scripts/git/submodule/partial.mts',
    'clone',
    'vendor/cf',
  ])
  assert.equal(calls[1]?.command, 'pnpm test')
  assert.equal(calls[1]?.options?.shell, true)

  assert.equal(
    await runOne(
      {
        name: 'consumer-fail-sparse',
        path: 'vendor/cs',
        url: undefined,
        sparse: 'pkg/',
        sparseMode: undefined,
        verify: 'pnpm test',
      },
      '/repo',
    ),
    1,
  )
  assert.match(events.at(-1)?.message ?? '', /sparse `pkg\/`/)
})

test('runOne handles consumer success for full and sparse blocks', async t => {
  const { events } = captureLogger(t)

  withSpawnMock(t, async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  }))
  assert.equal(
    await runOne(
      {
        name: 'pass-full',
        path: 'vendor/pf',
        url: undefined,
        sparse: undefined,
        sparseMode: undefined,
        verify: 'pnpm test',
      },
      '/repo',
    ),
    0,
  )
  assert.equal(events.at(-1)?.level, 'success')
  assert.match(events.at(-1)?.message ?? '', /sparse `<full>`/)

  assert.equal(
    await runOne(
      {
        name: 'pass-sparse',
        path: 'vendor/ps',
        url: undefined,
        sparse: 'src/',
        sparseMode: undefined,
        verify: 'pnpm test',
      },
      '/repo',
    ),
    0,
  )
  assert.equal(events.at(-1)?.level, 'success')
  assert.match(events.at(-1)?.message ?? '', /sparse `src\/`/)
})

test('main aborts with usage when no mode flag is passed', async t => {
  withArgv(t, [])
  let stderrText = ''
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderrText += String(chunk)
    return true
  })

  await assert.rejects(() => main(), { name: 'ScriptExit', exitCode: 2 })
  assert.match(stderrText, /verify-submodule-sparse — prove a sparse-checkout/)
})

test('main handles missing .gitmodules for --check, --run-all, and --run', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vss-missing-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))
  const missingFile = path.join(tmpDir, 'nonexistent.gitmodules')

  const { events } = captureLogger(t)

  withArgv(t, ['--check', missingFile])
  await main()
  assert.equal(process.exitCode, 0)
  assert.equal(events.at(-1)?.level, 'success')
  assert.match(events.at(-1)?.message ?? '', /no \.gitmodules/)

  withArgv(t, ['--run-all', missingFile])
  await main()
  assert.equal(process.exitCode, 0)

  withArgv(t, ['--run', 'alpha', missingFile])
  await assert.rejects(() => main(), { name: 'ScriptExit', exitCode: 1 })
  assert.equal(events.at(-1)?.level, 'fail')
  assert.match(events.at(-1)?.message ?? '', /no \.gitmodules at/)
})

test('main executes --check via default .gitmodules path and explicit file path', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vss-check-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))
  const gitmodulesPath = path.join(tmpDir, '.gitmodules')

  writeFileSync(
    gitmodulesPath,
    [
      '[submodule "ok"]',
      '  path = vendor/ok',
      '  sparse-checkout = src/',
      '  verify = echo ok',
      '',
    ].join('\n'),
    'utf8',
  )

  const { events } = captureLogger(t)
  mockDefaultGitmodulesPath(t, gitmodulesPath)

  withArgv(t, ['--check'])
  await main()
  assert.equal(process.exitCode, 0)
  assert.equal(events.at(-1)?.level, 'success')

  writeFileSync(
    gitmodulesPath,
    [
      '[submodule "bad"]',
      '  path = vendor/bad',
      '  sparse-checkout = src/',
    ].join('\n'),
    'utf8',
  )
  withArgv(t, ['--check', gitmodulesPath])
  await main()
  assert.equal(process.exitCode, 1)
  assert.equal(events.at(-1)?.level, 'fail')
})

test('main handles --run validation errors, selector matching, and --run-all results', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vss-run-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))
  const gitmodulesPath = path.join(tmpDir, '.gitmodules')

  writeFileSync(
    gitmodulesPath,
    [
      '[submodule "alpha"]',
      '  path = vendor/alpha',
      '  sparse-checkout = src/',
      '  verify = echo alpha',
      '[submodule "beta"]',
      '  path = vendor/beta',
      '  sparse-checkout = lib/',
      '  verify = echo beta',
      '',
    ].join('\n'),
    'utf8',
  )

  const { events } = captureLogger(t)
  mockDefaultGitmodulesPath(t, gitmodulesPath)

  withArgv(t, ['--run'])
  await assert.rejects(() => main(), { name: 'ScriptExit', exitCode: 2 })
  assert.match(events.at(-1)?.message ?? '', /needs a <name\|path>/)

  withArgv(t, ['--run', '--extra-flag', gitmodulesPath])
  await assert.rejects(() => main(), { name: 'ScriptExit', exitCode: 2 })
  assert.match(events.at(-1)?.message ?? '', /needs a <name\|path>/)

  withArgv(t, ['--run', 'unknown-mod', gitmodulesPath])
  await assert.rejects(() => main(), { name: 'ScriptExit', exitCode: 1 })
  assert.match(
    events.at(-1)?.message ?? '',
    /no submodule matching `unknown-mod`/,
  )

  withSpawnMock(t, async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  }))
  withArgv(t, ['--run', 'alpha', gitmodulesPath])
  await main()
  assert.equal(process.exitCode, 0)

  withArgv(t, ['--run', 'vendor/beta', gitmodulesPath])
  await main()
  assert.equal(process.exitCode, 0)

  withArgv(t, ['--run-all', gitmodulesPath])
  await main()
  assert.equal(process.exitCode, 0)

  withSpawnMock(t, async command =>
    command === 'echo beta'
      ? { code: 1, signal: null, stdout: '', stderr: '' }
      : { code: 0, signal: null, stdout: '', stderr: '' },
  )
  withArgv(t, ['--run-all', gitmodulesPath])
  await main()
  assert.equal(process.exitCode, 1)
  assert.match(
    events.at(-1)?.message ?? '',
    /1 submodule\(s\) failed verification/,
  )
})

test('CLI entrypoint executes via isMainModule and supports --describe --json', t => {
  const describeRes = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  const parsed = JSON.parse(describeRes.stdout) as {
    name: string
    description: string
  }
  assert.equal(parsed.name, 'verify-submodule-sparse.mts')
  assert.match(parsed.description, /sparse-checkout pattern/)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vss-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const gitmodulesPath = path.join(dir, '.gitmodules')
  writeFileSync(
    gitmodulesPath,
    '[submodule "cli"]\n  path = vendor/cli\n  sparse-checkout = src/\n  verify = none\n',
    'utf8',
  )

  const scriptOutputMockPath = path.join(dir, 'script-output-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    scriptOutputMockPath,
    `import { getScriptArgs, scriptStdio } from ${JSON.stringify(scriptOutputUrl)}
export { getScriptArgs, scriptStdio }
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
    if (
      ctx.parentURL?.endsWith('/.vowen/scripts/verify-submodule-sparse.mts') &&
      specifier === './process/script-output.mts'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(scriptOutputMockPath).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const cliRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--check', gitmodulesPath],
    { encoding: 'utf8' },
  )
  assert.equal(cliRes.status, 0, cliRes.stderr)
  assert.match(cliRes.stdout, /1 sparse block\(s\) declare a `verify =`/)
})
