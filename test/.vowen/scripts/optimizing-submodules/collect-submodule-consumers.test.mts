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
}

const SPAWN_MOCK_SYMBOL = Symbol.for(
  'vowen.test.collectSubmoduleConsumers.spawn',
)
const LOGGER_MOCK_SYMBOL = Symbol.for(
  'vowen.test.collectSubmoduleConsumers.logger',
)
const WRITE_STDOUT_MOCK_SYMBOL = Symbol.for(
  'vowen.test.collectSubmoduleConsumers.writeStdout',
)
const globals = globalThis as Record<symbol, unknown>

const TARGET_SUFFIX =
  '/.vowen/scripts/optimizing-submodules/collect-submodule-consumers.mts'

const scriptOutputUrl = new URL(
  '../../../../.vowen/scripts/process/script-output.mts',
  import.meta.url,
).href

const childProcessMockSource = `
const sym = Symbol.for('vowen.test.collectSubmoduleConsumers.spawn')
export async function spawn(command, args = [], options = {}) {
  const handler = globalThis[sym]
  if (typeof handler !== 'function') {
    throw new Error('Unexpected spawn call without mock handler')
  }
  return await handler(command, args, options)
}
`

const scriptOutputMockSource = `
import { getScriptArgs, writeScriptStdout as realWriteScriptStdout } from ${JSON.stringify(scriptOutputUrl)}
export { getScriptArgs }
const writeStdoutSym = Symbol.for('vowen.test.collectSubmoduleConsumers.writeStdout')
export function writeScriptStdout(...args) {
  const fn = globalThis[writeStdoutSym]
  if (typeof fn === 'function') {
    return fn(...args)
  }
  return realWriteScriptStdout(...args)
}
const sym = Symbol.for('vowen.test.collectSubmoduleConsumers.logger')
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

const childProcessMockUrl = `data:text/javascript,${encodeURIComponent(childProcessMockSource)}`
const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(scriptOutputMockSource)}`

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith(TARGET_SUFFIX)) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: childProcessMockUrl }
      }
      if (specifier === '../process/script-output.mts') {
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
  delete globals[WRITE_STDOUT_MOCK_SYMBOL]
})

const { bucketForFile, collect, collectForBlock, isInsideSubmodule, main } =
  await import('../../../../.vowen/scripts/optimizing-submodules/collect-submodule-consumers.mts')

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/optimizing-submodules/collect-submodule-consumers.mts',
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

function withWriteStdoutMock(
  t: test.TestContext,
  handler: (chunk: string | Uint8Array) => boolean,
): void {
  const previous = globals[WRITE_STDOUT_MOCK_SYMBOL]
  globals[WRITE_STDOUT_MOCK_SYMBOL] = handler
  t.after(() => {
    if (previous === undefined) {
      delete globals[WRITE_STDOUT_MOCK_SYMBOL]
    } else {
      globals[WRITE_STDOUT_MOCK_SYMBOL] = previous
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

const restoredArgvTests = new WeakSet<test.TestContext>()

function withArgv(t: test.TestContext, args: readonly string[]): void {
  if (!restoredArgvTests.has(t)) {
    restoredArgvTests.add(t)
    const previousArgv = process.argv
    const previousExitCode = process.exitCode
    t.after(() => {
      process.argv = previousArgv
      process.exitCode = previousExitCode
    })
  }
  process.argv = ['node', SCRIPT_PATH, ...args]
  process.exitCode = undefined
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

test('bucketForFile classifies all consumer buckets and normalizes separators', () => {
  assert.equal(bucketForFile('native/build.rs'), 'rust')
  assert.equal(bucketForFile('crates/foo/Cargo.toml'), 'rust')
  assert.equal(bucketForFile('binding.gyp'), 'cpp')
  assert.equal(bucketForFile('vendor/CMakeLists.txt'), 'cpp')
  assert.equal(bucketForFile('go.mod'), 'go')
  assert.equal(bucketForFile('cmd/go.sum'), 'go')
  assert.equal(bucketForFile('packages/app/package.json'), 'jsts')
  assert.equal(bucketForFile('src/index.js'), 'jsts')
  assert.equal(bucketForFile('src/index.mjs'), 'jsts')
  assert.equal(bucketForFile('src/index.cjs'), 'jsts')
  assert.equal(bucketForFile('src/index.ts'), 'jsts')
  assert.equal(bucketForFile('src/index.mts'), 'jsts')
  assert.equal(bucketForFile('src/index.cts'), 'jsts')
  assert.equal(bucketForFile('vitest.config.yml'), 'jsts')
  assert.equal(bucketForFile('test/fixtures/sample.txt'), 'testCorpus')
  assert.equal(bucketForFile('packages\\core\\test\\case.txt'), 'testCorpus')
  assert.equal(bucketForFile('scripts/build.sh'), 'build')
  assert.equal(bucketForFile('tools/scripts/gen.py'), 'build')
  assert.equal(bucketForFile('README.md'), 'other')
  assert.equal(bucketForFile('docs/guide.mdx'), 'other')
})

test('isInsideSubmodule distinguishes internal self-references from outside paths', () => {
  assert.equal(isInsideSubmodule('upstream/foo', 'upstream/foo'), true)
  assert.equal(
    isInsideSubmodule('upstream/foo/src/lib.rs', 'upstream/foo'),
    true,
  )
  assert.equal(
    isInsideSubmodule('upstream\\foo\\src\\lib.rs', 'upstream/foo/'),
    true,
  )
  assert.equal(
    isInsideSubmodule('upstream/foobar/src/lib.rs', 'upstream/foo'),
    false,
  )
  assert.equal(
    isInsideSubmodule('packages/app/index.ts', 'upstream/foo'),
    false,
  )
})

test('collectForBlock handles missing path, buckets outside hits, and handles rg/du errors', async t => {
  const noPath = await collectForBlock(
    {
      name: 'empty',
      path: undefined,
      url: undefined,
      sparse: undefined,
      sparseMode: undefined,
      verify: undefined,
    },
    '/repo',
  )
  assert.deepEqual(noPath, {
    currentSparse: undefined,
    currentVerify: undefined,
    internalHitCount: 0,
    name: 'empty',
    outsideHits: {
      build: [],
      cpp: [],
      go: [],
      jsts: [],
      other: [],
      rust: [],
      testCorpus: [],
    },
    path: undefined,
    treeSize: 'unknown',
  })

  const calls: Array<{
    command: string
    args: readonly string[]
    cwd: unknown
  }> = []
  withSpawnMock(t, async (command, args, options) => {
    calls.push({ command, args, cwd: options?.cwd })
    if (command === 'rg') {
      return {
        code: 0,
        signal: null,
        stdout: [
          '  upstream/alpha/Cargo.toml  ',
          'upstream/alpha/src/index.ts',
          '',
          'packages/app/index.mts',
          'test/fixtures/sample.txt',
          'README.md',
        ].join('\r\n'),
        stderr: '',
      }
    }
    return {
      code: 0,
      signal: null,
      stdout: '12M\tupstream/alpha\n',
      stderr: '',
    }
  })

  const withHits = await collectForBlock(
    {
      name: 'alpha',
      path: 'upstream/alpha',
      url: undefined,
      sparse: 'src/',
      sparseMode: undefined,
      verify: 'pnpm test',
    },
    '/repo',
  )
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], {
    command: 'rg',
    args: [
      '--no-messages',
      '--files-with-matches',
      '--fixed-strings',
      'upstream/alpha/',
    ],
    cwd: '/repo',
  })
  assert.deepEqual(calls[1], {
    command: 'du',
    args: ['-sh', 'upstream/alpha'],
    cwd: '/repo',
  })
  assert.equal(withHits.internalHitCount, 2)
  assert.equal(withHits.treeSize, '12M')
  assert.deepEqual(withHits.outsideHits.jsts, ['packages/app/index.mts'])
  assert.deepEqual(withHits.outsideHits.testCorpus, [
    'test/fixtures/sample.txt',
  ])
  assert.deepEqual(withHits.outsideHits.other, ['README.md'])

  withSpawnMock(t, async command => {
    if (command === 'rg') {
      throw Object.assign(new Error('rg exit 1'), {
        code: 1,
        stdout: Buffer.from('not-a-string'),
      })
    }
    throw new Error('du missing')
  })

  const onErrors = await collectForBlock(
    {
      name: 'beta',
      path: 'upstream/beta',
      url: undefined,
      sparse: undefined,
      sparseMode: undefined,
      verify: undefined,
    },
    '/repo',
  )
  assert.equal(onErrors.internalHitCount, 0)
  assert.equal(onErrors.treeSize, '')
  assert.deepEqual(onErrors.outsideHits.other, [])
})

test('collect returns empty for missing file and supports name, path, and all selectors', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-csc-collect-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

  assert.deepEqual(
    await collect(path.join(tmpDir, 'missing.gitmodules'), tmpDir, {}),
    [],
  )

  const gitmodulesPath = path.join(tmpDir, '.gitmodules')
  writeFileSync(
    gitmodulesPath,
    [
      '[submodule "alpha"]',
      '  path = upstream/alpha',
      '  sparse-checkout = src/',
      '  verify = none',
      '[submodule "beta"]',
      '  path = upstream/beta',
      '',
    ].join('\n'),
    'utf8',
  )

  withSpawnMock(t, async command =>
    command === 'rg'
      ? { code: 0, signal: null, stdout: '', stderr: '' }
      : { code: 0, signal: null, stdout: '4K\t.\n', stderr: '' },
  )

  const all = await collect(gitmodulesPath, tmpDir, {})
  assert.equal(all.length, 2)
  assert.equal(all[0]?.name, 'alpha')
  assert.equal(all[1]?.name, 'beta')

  const byName = await collect(gitmodulesPath, tmpDir, { name: 'beta' })
  assert.equal(byName.length, 1)
  assert.equal(byName[0]?.name, 'beta')

  const byPath = await collect(gitmodulesPath, tmpDir, {
    path: 'upstream/alpha',
  })
  assert.equal(byPath.length, 1)
  assert.equal(byPath[0]?.name, 'alpha')
})

test('main writes JSON envelope for default and positional .gitmodules with selectors', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-csc-json-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

  const gitmodulesPath = path.join(tmpDir, '.gitmodules')
  writeFileSync(
    gitmodulesPath,
    [
      '[submodule "alpha"]',
      '  path = upstream/alpha',
      '  sparse-checkout = src/',
      '  verify = none',
      '[submodule "beta"]',
      '  path = upstream/beta',
      '',
    ].join('\n'),
    'utf8',
  )

  mockDefaultGitmodulesPath(t, gitmodulesPath)
  withSpawnMock(t, async (command, args) => {
    if (command === 'rg') {
      return {
        code: 0,
        signal: null,
        stdout: `${args[3]}lib.ts\npackages/consumer/index.ts\n`,
        stderr: '',
      }
    }
    return { code: 0, signal: null, stdout: '8K\tupstream\n', stderr: '' }
  })

  let stdoutText = ''
  withWriteStdoutMock(t, (chunk: string | Uint8Array) => {
    stdoutText += String(chunk)
    return true
  })

  withArgv(t, ['--name', 'alpha'])
  await main()
  assert.equal(process.exitCode, undefined)
  const parsedDefault = JSON.parse(stdoutText) as {
    submodules: Array<{ name: string; internalHitCount: number }>
  }
  assert.equal(parsedDefault.submodules.length, 1)
  assert.equal(parsedDefault.submodules[0]?.name, 'alpha')
  assert.equal(parsedDefault.submodules[0]?.internalHitCount, 1)

  stdoutText = ''
  withArgv(t, ['--path', 'upstream/beta', gitmodulesPath])
  await main()
  const parsedPositional = JSON.parse(stdoutText) as {
    submodules: Array<{ name: string; path: string }>
  }
  assert.equal(parsedPositional.submodules.length, 1)
  assert.equal(parsedPositional.submodules[0]?.name, 'beta')
  assert.equal(parsedPositional.submodules[0]?.path, 'upstream/beta')
})

test('main --pretty prints empty notice and formatted submodule summary', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-csc-pretty-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

  const { events } = captureLogger(t)
  const missingPath = path.join(tmpDir, 'missing.gitmodules')

  withArgv(t, ['--pretty', missingPath])
  await main()
  assert.equal(events.length, 1)
  assert.equal(events[0]?.level, 'info')
  assert.equal(events[0]?.message, 'no submodules found')

  const gitmodulesPath = path.join(tmpDir, '.gitmodules')
  writeFileSync(
    gitmodulesPath,
    [
      '[submodule "alpha"]',
      '  path = upstream/alpha',
      '  sparse-checkout = src/',
      '  verify = pnpm test',
      '[submodule "no-path"]',
      '',
    ].join('\n'),
    'utf8',
  )

  withSpawnMock(t, async command => {
    if (command === 'rg') {
      return {
        code: 0,
        signal: null,
        stdout: 'packages/a/mod.ts\nREADME.md\n',
        stderr: '',
      }
    }
    return {
      code: 0,
      signal: null,
      stdout: '24M\tupstream/alpha\n',
      stderr: '',
    }
  })

  events.length = 0
  withArgv(t, ['--pretty', gitmodulesPath])
  await main()

  const output = events.map(e => e.message).join('\n')
  assert.match(output, /── alpha \(upstream\/alpha\) — 24M ──/)
  assert.match(output, /sparse: src\/\s+verify: pnpm test/)
  assert.match(output, /outside hits: 2\s+\(internal self-refs excluded: 0\)/)
  assert.match(output, /jsts: packages\/a\/mod\.ts/)
  assert.match(output, /other: README\.md/)
  assert.match(output, /── no-path \(\?\) — unknown ──/)
  assert.match(output, /sparse: \(none\)\s+verify: \(none\)/)
})

test('main catches Error and non-Error failures and sets exitCode = 1', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-csc-err-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

  const gitmodulesPath = path.join(tmpDir, '.gitmodules')
  writeFileSync(
    gitmodulesPath,
    '[submodule "a"]\n  path = upstream/a\n',
    'utf8',
  )

  withSpawnMock(t, async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  }))

  const { events } = captureLogger(t)
  withWriteStdoutMock(t, () => {
    throw new Error('stdout broken')
  })

  withArgv(t, [gitmodulesPath])
  await main()
  assert.equal(process.exitCode, 1)
  assert.equal(events.at(-1)?.level, 'fail')
  assert.equal(
    events.at(-1)?.message,
    'collect-submodule-consumers failed: stdout broken',
  )

  withWriteStdoutMock(t, () => {
    // eslint-disable-next-line no-throw-literal -- testing non-Error catch branch
    throw 'raw-string-error'
  })

  withArgv(t, [gitmodulesPath])
  await main()
  assert.equal(process.exitCode, 1)
  assert.equal(
    events.at(-1)?.message,
    'collect-submodule-consumers failed: raw-string-error',
  )
})

test('CLI entrypoint executes via isMainModule and supports --describe --json', t => {
  const describeRes = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  const meta = JSON.parse(describeRes.stdout) as {
    name: string
    description: string
  }
  assert.equal(meta.name, 'collect-submodule-consumers.mts')
  assert.match(meta.description, /outside-only consumer evidence/)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-csc-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const gitmodulesPath = path.join(dir, '.gitmodules')
  writeFileSync(
    gitmodulesPath,
    '[submodule "cli"]\n  path = upstream/cli\n  verify = none\n',
    'utf8',
  )

  const cpMockPath = path.join(dir, 'cp-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    cpMockPath,
    `export async function spawn(command) {
  if (command === 'rg') {
    return { code: 0, signal: null, stdout: 'upstream/cli/a.ts\\nscripts/build.sh\\n', stderr: '' }
  }
  return { code: 0, signal: null, stdout: '2.0M\\tupstream/cli\\n', stderr: '' }
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith(${JSON.stringify(TARGET_SUFFIX)}) &&
      specifier === '../process/child-process.mts'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(cpMockPath).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const cliRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, gitmodulesPath],
    { encoding: 'utf8' },
  )
  assert.equal(cliRes.status, 0, cliRes.stderr)
  const output = JSON.parse(cliRes.stdout) as {
    submodules: Array<{
      name: string
      internalHitCount: number
      treeSize: string
      outsideHits: { build: string[] }
    }>
  }
  assert.equal(output.submodules.length, 1)
  assert.equal(output.submodules[0]?.name, 'cli')
  assert.equal(output.submodules[0]?.internalHitCount, 1)
  assert.equal(output.submodules[0]?.treeSize, '2.0M')
  assert.deepEqual(output.submodules[0]?.outsideHits.build, [
    'scripts/build.sh',
  ])
})
