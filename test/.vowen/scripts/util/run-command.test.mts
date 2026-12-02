import assert from 'node:assert/strict'
import * as realChildProcess from 'node:child_process'
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

const CP_MOCK_KEY = Symbol.for('vowen.test.runCommand.cpMock')

interface ChildProcessDelegate {
  spawn: typeof realChildProcess.spawn
  spawnSync: typeof realChildProcess.spawnSync
}

const cpDelegate: ChildProcessDelegate = {
  spawn: realChildProcess.spawn,
  spawnSync: realChildProcess.spawnSync,
}

;(globalThis as Record<symbol, ChildProcessDelegate>)[CP_MOCK_KEY] = cpDelegate

registerHooks({
  load(url, context, next) {
    if (url === 'mock:vowen-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: [
          "const key = Symbol.for('vowen.test.runCommand.cpMock')",
          'export const spawn = (...args) => globalThis[key].spawn(...args)',
          'export const spawnSync = (...args) => globalThis[key].spawnSync(...args)',
        ].join('\n'),
      }
    }
    return next(url, context)
  },
  resolve(specifier, context, next) {
    if (
      specifier === 'node:child_process' &&
      context.parentURL?.endsWith('run-command.mts')
    ) {
      return { shortCircuit: true, url: 'mock:vowen-child-process' }
    }
    return next(specifier, context)
  },
})

const {
  logAndRun,
  runCommand,
  runCommandQuiet,
  runCommandQuietStrict,
  runCommandStrict,
  runCommandSync,
  runParallel,
  runPnpmScript,
  runSequence,
  waitForStdioFlush,
} = await import('../../../../.vowen/scripts/util/run-command.mts')

function suppressClearLine(t: test.TestContext): string[] {
  const writes: string[] = []
  const origWrite = process.stdout.write.bind(process.stdout)
  t.mock.method(
    process.stdout,
    'write',
    (
      chunk: string | Uint8Array,
      encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
      cb?: (err?: Error | null) => void,
    ): boolean => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString()
      if (text === '\r\x1b[2K') {
        writes.push(text)
        if (typeof encodingOrCb === 'function') {
          encodingOrCb(null)
        } else if (typeof cb === 'function') {
          cb(null)
        }
        return true
      }
      if (typeof encodingOrCb === 'function') {
        return origWrite(chunk, encodingOrCb)
      }
      return origWrite(chunk, encodingOrCb, cb)
    },
  )
  return writes
}

function withSpawnMock(
  t: test.TestContext,
  spawnImpl: typeof realChildProcess.spawn,
): void {
  cpDelegate.spawn = spawnImpl
  t.after(() => {
    cpDelegate.spawn = realChildProcess.spawn
  })
}

test('runCommand executes commands, captures piped buffers, and normalizes exit codes', async t => {
  const writes = suppressClearLine(t)

  const okCode = await runCommand(process.execPath, ['-e', 'process.exit(0)'], {
    stdio: 'ignore',
  })
  assert.equal(okCode, 0)
  assert.equal(writes[0], '\r\x1b[2K')

  const failCode = await runCommand(
    process.execPath,
    ['-e', 'process.exit(3)'],
    { stdio: 'ignore' },
  )
  assert.equal(failCode, 3)

  // Piping stdout/stderr without stdioString exercises the Buffer branch of appendOutput.
  const pipedCode = await runCommand(
    process.execPath,
    [
      '-e',
      "process.stdout.write('out1'); process.stdout.write('out2'); process.stderr.write('err1'); process.stderr.write('err2')",
    ],
    { stdio: 'pipe' },
  )
  assert.equal(pipedCode, 0)

  // Signal termination produces code = null, mapped to 1 via `result.code ?? 1`.
  const signalCode = await runCommand(
    process.execPath,
    ['-e', "process.kill(process.pid, 'SIGKILL')"],
    { stdio: 'ignore' },
  )
  assert.equal(signalCode, 1)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-run-cmd-missing-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const missingCode = await runCommand(path.join(dir, 'nonexistent-bin'), [])
  assert.equal(missingCode, 1)
})

test('runCommand returns numeric error.code and rethrows errors without code', async t => {
  suppressClearLine(t)

  withSpawnMock(t, (() => {
    const err = Object.assign(new Error('numeric failure'), { code: 42 })
    throw err
  }) as unknown as typeof realChildProcess.spawn)
  assert.equal(await runCommand('fake', []), 42)

  withSpawnMock(t, (() => {
    throw new Error('plain failure without code')
  }) as unknown as typeof realChildProcess.spawn)
  await assert.rejects(
    () => runCommand('fake', []),
    /plain failure without code/,
  )
})

test('runCommandSync handles zero, non-zero, signal, and missing binary results', t => {
  const writes = suppressClearLine(t)

  assert.equal(
    runCommandSync(process.execPath, {
      args: ['-e', 'process.exit(0)'],
      stdio: 'ignore',
    }),
    0,
  )
  assert.equal(writes[0], '\r\x1b[2K')

  assert.equal(
    runCommandSync(process.execPath, {
      args: ['-e', 'process.exit(5)'],
      stdio: 'ignore',
    }),
    5,
  )

  assert.equal(
    runCommandSync(process.execPath, {
      args: ['-e', "process.kill(process.pid, 'SIGTERM')"],
      stdio: 'ignore',
    }),
    1,
  )

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-run-sync-missing-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  assert.equal(
    runCommandSync(path.join(dir, 'nonexistent-bin'), { stdio: 'ignore' }),
    1,
  )
})

test('runPnpmScript delegates to pnpm with run <scriptName> and extraArgs', async t => {
  suppressClearLine(t)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-run-pnpm-stub-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const outFile = path.join(dir, 'argv.json')
  const stubPath = path.join(dir, 'pnpm')
  writeFileSync(
    stubPath,
    `#!${process.execPath}\nconst fs = require('node:fs');\nfs.writeFileSync(${JSON.stringify(outFile)}, JSON.stringify(process.argv.slice(2)));\n`,
    'utf8',
  )
  chmodSync(stubPath, 0o755)

  const code = await runPnpmScript('test:unit', ['--bail'], {
    env: {
      ...process.env,
      PATH: `${dir}${path.delimiter}${process.env.PATH ?? ''}`,
    },
    stdio: 'ignore',
  })
  assert.equal(code, 0)
  assert.deepEqual(JSON.parse(readFileSync(outFile, 'utf8')), [
    'run',
    'test:unit',
    '--bail',
  ])
})

test('runSequence runs commands until completion or first non-zero exit', async t => {
  suppressClearLine(t)

  const allOk = await runSequence([
    {
      args: ['-e', 'process.exit(0)'],
      command: process.execPath,
      options: { stdio: 'ignore' },
    },
    {
      args: ['-e', 'process.exit(0)'],
      command: process.execPath,
      options: { stdio: 'ignore' },
    },
  ])
  assert.equal(allOk, 0)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-run-seq-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const marker = path.join(dir, 'ran.txt')

  const stopped = await runSequence([
    {
      args: ['-e', 'process.exit(2)'],
      command: process.execPath,
      options: { stdio: 'ignore' },
    },
    {
      args: [
        '-e',
        `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`,
      ],
      command: process.execPath,
      options: { stdio: 'ignore' },
    },
  ])
  assert.equal(stopped, 2)
  assert.throws(() => rmSync(marker))
})

test('waitForStdioFlush polls until Vowen stdio handles drain or timeout expires', async t => {
  let calls = 0
  t.mock.method(
    process as unknown as { _getActiveHandles: () => unknown[] },
    '_getActiveHandles',
    () => {
      calls += 1
      if (calls === 1) {
        return [
          null,
          { constructor: { name: 'Timer' } },
          { _isStdio: false, constructor: { name: 'Vowen' } },
          {
            _isStdio: true,
            _writableState: { pendingcb: 0 },
            constructor: { name: 'Vowen' },
          },
          {
            _isStdio: true,
            _writableState: { pendingcb: 2 },
            constructor: { name: 'Vowen' },
          },
        ]
      }
      return []
    },
  )

  await waitForStdioFlush(500)
  assert.equal(calls, 2)

  // Always pending -> exits after timeoutMs.
  t.mock.method(
    process as unknown as { _getActiveHandles: () => unknown[] },
    '_getActiveHandles',
    () => [
      {
        _isStdio: true,
        _writableState: { pendingcb: 1 },
        constructor: { name: 'Vowen' },
      },
    ],
  )
  await waitForStdioFlush(15)
})

test('runParallel runs commands concurrently and maps fulfilled and rejected outcomes', async t => {
  suppressClearLine(t)

  const codes = await runParallel([
    {
      args: ['-e', 'process.exit(0)'],
      command: process.execPath,
      options: { stdio: 'ignore' },
    },
    {
      args: ['-e', 'process.exit(4)'],
      command: process.execPath,
      options: { stdio: 'ignore' },
    },
  ])
  assert.deepEqual(codes, [0, 4])

  // Exercise the Promise.allSettled rejected branch when runCommand throws.
  withSpawnMock(t, (() => {
    throw new Error('rejected without code')
  }) as unknown as typeof realChildProcess.spawn)
  const rejectedCodes = await runParallel([{ command: 'fake' }])
  assert.deepEqual(rejectedCodes, [1])
})

test('runCommandQuiet captures stdout/stderr, maps structured spawn errors, and rethrows others', async t => {
  const ok = await runCommandQuiet(process.execPath, {
    args: [
      '-e',
      "process.stdout.write('hello '); process.stdout.write('world'); process.stderr.write('warn')",
    ],
  })
  assert.deepEqual(ok, { exitCode: 0, stderr: 'warn', stdout: 'hello world' })

  const killed = await runCommandQuiet(process.execPath, {
    args: ['-e', "process.kill(process.pid, 'SIGKILL')"],
  })
  assert.equal(killed.exitCode, 1)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-run-quiet-missing-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  await assert.rejects(
    () => runCommandQuiet(path.join(dir, 'nonexistent-bin')),
    /ENOENT/,
  )

  withSpawnMock(t, (() => {
    throw Object.assign(new Error('structured spawn error'), {
      code: 12,
      stderr: 'err text',
      stdout: 'out text',
    })
  }) as unknown as typeof realChildProcess.spawn)
  assert.deepEqual(await runCommandQuiet('fake'), {
    exitCode: 12,
    stderr: 'err text',
    stdout: 'out text',
  })

  withSpawnMock(t, (() => {
    throw Object.assign(new Error('null code spawn error'), {
      code: null,
      stderr: 'err2',
      stdout: 'out2',
    })
  }) as unknown as typeof realChildProcess.spawn)
  assert.deepEqual(await runCommandQuiet('fake'), {
    exitCode: 1,
    stderr: 'err2',
    stdout: 'out2',
  })
})

test('runCommandStrict and runCommandQuietStrict succeed on 0 and throw enriched errors on failure', async t => {
  suppressClearLine(t)

  await runCommandStrict(process.execPath, {
    args: ['-e', 'process.exit(0)'],
    stdio: 'ignore',
  })

  await assert.rejects(
    () =>
      runCommandStrict(process.execPath, {
        args: ['-e', 'process.exit(7)'],
        stdio: 'ignore',
      }),
    err => {
      assert.ok(err instanceof Error)
      assert.equal((err as Error & { code?: number }).code, 7)
      assert.match(err.message, /Command failed:/)
      return true
    },
  )

  const quietOk = await runCommandQuietStrict(process.execPath, {
    args: ['-e', "process.stdout.write('ok'); process.stderr.write('')"],
  })
  assert.deepEqual(quietOk, { stderr: '', stdout: 'ok' })

  await assert.rejects(
    () =>
      runCommandQuietStrict(process.execPath, {
        args: [
          '-e',
          "process.stdout.write('out'); process.stderr.write('err'); process.exit(9)",
        ],
      }),
    err => {
      assert.ok(err instanceof Error)
      const typed = err as Error & {
        code?: number
        stderr?: string
        stdout?: string
      }
      assert.equal(typed.code, 9)
      assert.equal(typed.stdout, 'out')
      assert.equal(typed.stderr, 'err')
      return true
    },
  )
})

test('logAndRun logs description before running command', async t => {
  suppressClearLine(t)
  const logs: unknown[][] = []
  t.mock.method(console, 'log', (...args: unknown[]) => {
    logs.push(args)
  })

  const code = await logAndRun('Running test step', process.execPath, {
    args: ['-e', 'process.exit(0)'],
    stdio: 'ignore',
  })
  assert.equal(code, 0)
  assert.deepEqual(logs, [['Running test step']])
})
