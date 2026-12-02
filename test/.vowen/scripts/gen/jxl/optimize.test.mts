import assert from 'node:assert/strict'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as OptimizeModule from '../../../../../.vowen/scripts/gen/jxl/optimize.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/gen/jxl/optimize.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const REAL_CHILD_PROCESS_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../.vowen/scripts/process/child-process.mts',
      import.meta.url,
    ),
  ),
).href

const harnessDir = realpathSync(
  mkdtempSync(path.join(os.tmpdir(), 'vowen-jxl-harness-')),
)
after(() => {
  rmSync(harnessDir, { recursive: true, force: true })
})

const childProcessMockPath = path.join(harnessDir, 'child-process-mock.mts')
writeFileSync(
  childProcessMockPath,
  `export * from ${JSON.stringify(REAL_CHILD_PROCESS_URL)}
let handler = undefined
export function __setSpawnSyncHandler(fn) {
  handler = fn
}
export function spawnSync(command, args, options) {
  if (handler) {
    return handler(command, args, options)
  }
  return { status: 0, stdout: 'cjxl v0.13.0', stderr: '' }
}
`,
)

registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL === SCRIPT_URL &&
      specifier === '../../process/child-process.mts'
    ) {
      return {
        shortCircuit: true,
        url: pathToFileURL(childProcessMockPath).href,
      }
    }
    return nextResolve(specifier, ctx)
  },
})

const childProcessMock = (await import(
  pathToFileURL(childProcessMockPath).href
)) as {
  __setSpawnSyncHandler: (
    fn:
      | ((
          command: string,
          args: readonly string[],
          options?: unknown,
        ) => {
          status: number | null
          stdout: string
          stderr: string
          error?: Error | undefined
        })
      | undefined,
  ) => void
}

const savedArgv = [...process.argv]
const savedExitCode = process.exitCode
let optimizeMod: typeof OptimizeModule
let entrypointStdout = ''
{
  const stdoutMock = mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      entrypointStdout += String(chunk)
      return true
    },
  )
  process.argv = [process.execPath, SCRIPT_PATH, '--check']
  try {
    optimizeMod = await import(SCRIPT_URL)
    await new Promise(resolve => setImmediate(resolve))
  } finally {
    process.argv = savedArgv
    process.exitCode = savedExitCode
    stdoutMock.mock.restore()
  }
}

const {
  checkCjxl,
  main,
  MINIMUM_CJXL_VERSION,
  optimizeJxlFile,
  parseCjxlVersion,
  supportsCjxlVersion,
} = optimizeMod

async function withTempDir(
  run: (directory: string) => void | Promise<void>,
): Promise<void> {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-jxl-test-'))
  try {
    await run(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

function fakeRunner(candidate: Buffer): (
  command: string,
  args: readonly string[],
) => {
  status: number
  stdout: string
  stderr: string
} {
  return (command, args) => {
    assert.equal(command, 'cjxl')
    if (args[0] === '--version') {
      return { status: 0, stdout: 'cjxl v0.13.0 libjxl 0.13.0', stderr: '' }
    }
    const output = args[1]
    assert.equal(args[2], '--distance')
    assert.equal(args[3], '0')
    assert.equal(args[4], '--effort')
    assert.equal(args[5], '9')
    assert.ok(output)
    writeFileSync(output, candidate)
    return { status: 0, stdout: '', stderr: '' }
  }
}

test('parseCjxlVersion reads the encoder version string', () => {
  assert.equal(parseCjxlVersion('cjxl v0.13.0 0.13.0 [_NEON_]'), '0.13.0')
  assert.equal(parseCjxlVersion('cjxl 1.2.3'), '1.2.3')
  assert.throws(() => parseCjxlVersion('not cjxl'), /version/u)
})

test('supportsCjxlVersion enforces the pinned minimum', () => {
  assert.equal(MINIMUM_CJXL_VERSION, '0.13.0')
  assert.equal(supportsCjxlVersion('0.13.0'), true)
  assert.equal(supportsCjxlVersion('0.14.1'), true)
  assert.equal(supportsCjxlVersion('0.12.99'), false)
  assert.equal(supportsCjxlVersion('v0.13.0'), false)
})

test('checkCjxl returns a supported version and rejects older versions', () => {
  assert.equal(
    checkCjxl(() => ({ status: 0, stdout: 'cjxl v0.13.0', stderr: '' })),
    '0.13.0',
  )
  assert.throws(
    () => checkCjxl(() => ({ status: 0, stdout: 'cjxl v0.12.0', stderr: '' })),
    /too old/u,
  )
  assert.throws(
    () =>
      checkCjxl(() => ({ status: 127, stdout: '', stderr: 'not installed' })),
    /Install JPEG XL tools/u,
  )
})

test('optimizeJxlFile compares appearance before replacing a JXL', async () => {
  await withTempDir(async directory => {
    const file = path.join(directory, 'image.jxl')
    const original = Buffer.alloc(100, 1)
    const compressed = Buffer.alloc(60, 2)
    writeFileSync(file, original)
    const result = await optimizeJxlFile(file, {
      run: fakeRunner(compressed),
      compare: async () => ({ rgb: 1, alpha: 1, pixelDiffs: 0 }),
    })
    assert.deepEqual(result, {
      status: 'optimized',
      beforeBytes: 100,
      afterBytes: 60,
    })
    assert.deepEqual(readFileSync(file), compressed)
    assert.equal(lstatSync(directory).isDirectory(), true)
  })
})

test('optimizeJxlFile reports a safe JXL candidate without writing in check mode', async () => {
  await withTempDir(async directory => {
    const file = path.join(directory, 'image.jxl')
    writeFileSync(file, Buffer.alloc(100, 1))
    const result = await optimizeJxlFile(file, {
      fix: false,
      run: fakeRunner(Buffer.alloc(60, 2)),
      compare: async () => ({ rgb: 1, alpha: 1, pixelDiffs: 0 }),
    })
    assert.deepEqual(result, {
      status: 'optimized',
      beforeBytes: 100,
      afterBytes: 60,
    })
    assert.equal(lstatSync(file).size, 100)
  })
})

test('optimizeJxlFile treats a degraded candidate as unavailable in check mode', async () => {
  await withTempDir(async directory => {
    const file = path.join(directory, 'image.jxl')
    writeFileSync(file, Buffer.alloc(100, 1))
    const result = await optimizeJxlFile(file, {
      fix: false,
      run: fakeRunner(Buffer.alloc(60, 2)),
      compare: async () => ({ rgb: 0.98, alpha: 1, pixelDiffs: 1 }),
    })
    assert.deepEqual(result, {
      status: 'unsafe',
      beforeBytes: 100,
      afterBytes: 60,
    })
    assert.equal(lstatSync(file).size, 100)
  })
})

test('optimizeJxlFile keeps the original when recompression is not smaller', async () => {
  await withTempDir(async directory => {
    const file = path.join(directory, 'image.jxl')
    const original = Buffer.alloc(60, 1)
    writeFileSync(file, original)
    const result = await optimizeJxlFile(file, {
      run: fakeRunner(Buffer.alloc(80, 2)),
    })
    assert.deepEqual(result, {
      status: 'unchanged',
      beforeBytes: 60,
      afterBytes: 80,
    })
    assert.deepEqual(readFileSync(file), original)
  })
})

test('optimizeJxlFile rejects wrong extensions and symlinks', async () => {
  await withTempDir(async directory => {
    const file = path.join(directory, 'image.png')
    writeFileSync(file, 'input')
    await assert.rejects(optimizeJxlFile(file), /Expected a \.jxl/u)

    const jxl = path.join(directory, 'image.jxl')
    symlinkSync(file, jxl)
    await assert.rejects(optimizeJxlFile(jxl), /regular JPEG XL/u)
  })
})

test('optimizeJxlFile preserves the source after an encoder error', async () => {
  await withTempDir(async directory => {
    const file = path.join(directory, 'image.jxl')
    const original = Buffer.from('original')
    writeFileSync(file, original)
    const run = (_command: string, args: readonly string[]) =>
      args[0] === '--version'
        ? { status: 0, stdout: 'cjxl v0.13.0', stderr: '' }
        : { status: 1, stdout: '', stderr: 'encode failed' }
    await assert.rejects(optimizeJxlFile(file, { run }), /encode failed/u)
    assert.deepEqual(readFileSync(file), original)
  })
})

test('optimizeJxlFile rejects visually changed output and preserves the source', async () => {
  await withTempDir(async directory => {
    const file = path.join(directory, 'image.jxl')
    const original = Buffer.alloc(100, 1)
    writeFileSync(file, original)
    await assert.rejects(
      optimizeJxlFile(file, {
        run: fakeRunner(Buffer.alloc(60, 2)),
        compare: async () => ({ rgb: 0.8, alpha: 1, pixelDiffs: 0 }),
      }),
      /changed appearance/u,
    )
    assert.deepEqual(readFileSync(file), original)
  })
})

test('main validates tool availability, usage, and per-file results', async () => {
  const output: string[] = []
  assert.equal(await main([], { log: message => output.push(message) }), 2)
  assert.match(output[0]!, /Usage:/u)

  output.length = 0
  assert.equal(
    await main(['--check'], {
      run: () => ({ status: 0, stdout: 'cjxl v0.13.0', stderr: '' }),
      log: message => output.push(message),
    }),
    0,
  )
  assert.match(output[0]!, /0\.13\.0 is available/u)

  output.length = 0
  assert.equal(
    await main(['image.jxl'], {
      optimize: async _file => ({
        status: 'optimized',
        beforeBytes: 100,
        afterBytes: 60,
      }),
      log: message => output.push(message),
    }),
    0,
  )
  assert.match(output[0]!, /100 → 60 bytes \(optimized\)/u)

  assert.equal(
    await main(['--dir', '/empty'], {
      listFiles: () => [],
      log: () => {},
    }),
    0,
  )
})

test('entrypoint runs main when loaded as main module and runCjxl delegates to spawnSync', t => {
  assert.match(entrypointStdout, /cjxl 0\.13\.0 is available/u)
  t.after(() => childProcessMock.__setSpawnSyncHandler(undefined))

  let seenCommand = ''
  let seenArgs: readonly string[] = []
  childProcessMock.__setSpawnSyncHandler((command, args) => {
    seenCommand = command
    seenArgs = args
    return { status: 0, stdout: 'cjxl v0.14.0', stderr: '' }
  })
  assert.equal(checkCjxl(), '0.14.0')
  assert.equal(seenCommand, 'cjxl')
  assert.deepEqual(seenArgs, ['--version'])
})

test('supportsCjxlVersion, checkCjxl, and optimizeJxlFile cover edge and error branches', async () => {
  assert.equal(supportsCjxlVersion('0.13.0', 'invalid'), false)
  assert.throws(
    () =>
      checkCjxl(() => ({
        status: 0,
        stdout: '',
        stderr: '',
        error: new Error('spawn failed'),
      })),
    /Install JPEG XL tools/u,
  )

  await withTempDir(async directory => {
    const dirJxl = path.join(directory, 'dir.jxl')
    mkdirSync(dirJxl)
    await assert.rejects(optimizeJxlFile(dirJxl), /regular JPEG XL/u)

    const file = path.join(directory, 'image.jxl')
    writeFileSync(file, Buffer.from('original'))
    await assert.rejects(
      optimizeJxlFile(file, {
        run: (_cmd, args) =>
          args[0] === '--version'
            ? { status: 0, stdout: 'cjxl v0.13.0', stderr: '' }
            : {
                status: 0,
                stdout: '',
                stderr: '',
                error: new Error('enoent'),
              },
      }),
      /enoent/u,
    )
    await assert.rejects(
      optimizeJxlFile(file, {
        run: (_cmd, args) =>
          args[0] === '--version'
            ? { status: 0, stdout: 'cjxl v0.13.0', stderr: '' }
            : { status: 1, stdout: '', stderr: '' },
      }),
      /cjxl failed to optimize/u,
    )
  })
})

test('main covers --check errors, --dir globbing, default optimize/log/args, and failure catching', async t => {
  const output: string[] = []
  assert.equal(
    await main(['--check'], {
      run: () => ({ status: 1, stdout: '', stderr: '' }),
      log: message => output.push(message),
    }),
    1,
  )
  assert.match(output[0]!, /Could not run cjxl/u)

  output.length = 0
  assert.equal(
    await main(['--check'], {
      run: () => {
        throw 'string error'
      },
      log: message => output.push(message),
    }),
    1,
  )
  assert.equal(output[0], 'string error')

  await withTempDir(async directory => {
    const subDir = path.join(directory, 'sub')
    mkdirSync(subDir)
    const jxlFile = path.join(subDir, 'sample.jxl')
    writeFileSync(jxlFile, Buffer.alloc(40, 1))

    output.length = 0
    assert.equal(
      await main(['--dir', directory], {
        run: fakeRunner(Buffer.alloc(60, 2)),
        log: message => output.push(message),
      }),
      0,
    )
    assert.match(output[0]!, /sample\.jxl: 40 → 60 bytes \(unchanged\)/u)

    output.length = 0
    assert.equal(
      await main([jxlFile], {
        run: fakeRunner(Buffer.alloc(60, 2)),
        log: message => output.push(message),
      }),
      0,
    )
    assert.match(output[0]!, /sample\.jxl: 40 → 60 bytes \(unchanged\)/u)
  })

  output.length = 0
  assert.equal(
    await main(['missing.jxl'], {
      optimize: async () => {
        throw new Error('optimize boom')
      },
      log: message => output.push(message),
    }),
    1,
  )
  assert.equal(output[0], 'optimize boom')

  output.length = 0
  assert.equal(
    await main(['missing.jxl'], {
      optimize: async () => {
        throw 'non-error failure'
      },
      log: message => output.push(message),
    }),
    1,
  )
  assert.equal(output[0], 'non-error failure')

  // Exercise default args and default console.log path.
  const origArgv = [...process.argv]
  const logs: string[] = []
  const logMock = mock.method(console, 'log', (msg: string) => {
    logs.push(msg)
  })
  t.after(() => {
    process.argv = origArgv
    logMock.mock.restore()
  })
  process.argv = [process.execPath, SCRIPT_PATH, '--bad-flag']
  assert.equal(await main(), 2)
  assert.match(logs[0]!, /Usage:/u)
})
