import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as checkOutput from '../../../../../../template/base/universal/.git-hooks/_shared/check-output.mts'

type CheckOutputModule = typeof checkOutput

const MODULE_PATH = fileURLToPath(
  new URL(
    '../../../../../../template/base/universal/.git-hooks/_shared/check-output.mts',
    import.meta.url,
  ),
)

let cachedMod: CheckOutputModule | undefined

async function getCheckOutput(): Promise<CheckOutputModule> {
  if (!cachedMod) {
    cachedMod = (await import(
      pathToFileURL(MODULE_PATH).href
    )) as CheckOutputModule
  }
  return cachedMod
}

function captureStderr(fn: () => void): string {
  const originalWrite = process.stderr.write.bind(process.stderr)
  let captured = ''
  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    captured +=
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    return true
  }) as typeof process.stderr.write
  try {
    fn()
  } finally {
    process.stderr.write = originalWrite
  }
  return captured
}

function captureConsoleError(fn: () => void): string[] {
  const originalError = console.error
  const messages: string[] = []
  console.error = (...args: unknown[]) => {
    messages.push(args.map(String).join(' '))
  }
  try {
    fn()
  } finally {
    console.error = originalError
  }
  return messages
}

function withDebugEnv(value: string | undefined, fn: () => void): void {
  const hadDebug = Object.hasOwn(process.env, 'DEBUG')
  const previous = process.env['DEBUG']
  if (value === undefined) {
    delete process.env['DEBUG']
  } else {
    process.env['DEBUG'] = value
  }
  try {
    fn()
  } finally {
    if (hadDebug) {
      process.env['DEBUG'] = previous
    } else {
      delete process.env['DEBUG']
    }
  }
}

test('check-output entrypoint executes when invoked as main module', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-check-output-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const outputFile = path.join(dir, 'output.txt')
  writeFileSync(outputFile, 'cli failure output\n', 'utf8')

  const originalArgv = process.argv
  const originalWrite = process.stderr.write.bind(process.stderr)
  let inProcessStderr = ''
  process.argv = [process.execPath, MODULE_PATH, '1', outputFile]
  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    inProcessStderr +=
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    return true
  }) as typeof process.stderr.write
  try {
    cachedMod = (await import(
      pathToFileURL(MODULE_PATH).href
    )) as CheckOutputModule
  } finally {
    process.argv = originalArgv
    process.stderr.write = originalWrite
  }
  assert.equal(inProcessStderr, 'cli failure output\n')

  const cliResult = spawnSync(
    process.execPath,
    [MODULE_PATH, '1', outputFile],
    { encoding: 'utf8' },
  )
  assert.equal(cliResult.status, 0)
  assert.equal(cliResult.stderr, 'cli failure output\n')
})

test('CHECK_DEBUG_NS is wildcard and debugCheck respects DEBUG env', async () => {
  const { CHECK_DEBUG_NS, debugCheck } = await getCheckOutput()
  assert.equal(CHECK_DEBUG_NS, '*')
  withDebugEnv(undefined, () => {
    const logs = captureConsoleError(() => debugCheck('ignored', 1))
    assert.deepEqual(logs, [])
  })
  withDebugEnv('*', () => {
    const logs = captureConsoleError(() => debugCheck('hello', 42))
    assert.deepEqual(logs, ['* hello 42'])
  })
})

test('showCheckOutput ignores empty output', async () => {
  const { showCheckOutput } = await getCheckOutput()
  withDebugEnv('*', () => {
    const stderr = captureStderr(() => {
      const logs = captureConsoleError(() => {
        showCheckOutput(1, '')
        showCheckOutput(0, '')
      })
      assert.deepEqual(logs, [])
    })
    assert.equal(stderr, '')
  })
})

test('showCheckOutput writes non-zero and null statuses to stderr', async () => {
  const { showCheckOutput } = await getCheckOutput()
  const stderr = captureStderr(() => {
    showCheckOutput(1, 'failed line\n')
    showCheckOutput(null, 'signaled line\n')
  })
  assert.equal(stderr, 'failed line\nsignaled line\n')
})

test('showCheckOutput writes warnings and incomplete gates on zero status', async () => {
  const { showCheckOutput } = await getCheckOutput()
  const samples = [
    'Warning: deprecated API\n',
    'NOT a pass: skipped\n',
    '2 warnings found\n',
    '\u001B[33mwarn\u001B[39m: check config\n',
  ]
  for (const sample of samples) {
    const stderr = captureStderr(() => showCheckOutput(0, sample))
    assert.equal(stderr, sample)
  }
})

test('showCheckOutput suppresses zero-warning success unless DEBUG is enabled', async () => {
  const { showCheckOutput } = await getCheckOutput()
  withDebugEnv(undefined, () => {
    const stderr = captureStderr(() => {
      const logs = captureConsoleError(() => {
        showCheckOutput(0, '0 warnings, 0 errors\n')
        showCheckOutput(0, 'all checks passed\n')
      })
      assert.deepEqual(logs, [])
    })
    assert.equal(stderr, '')
  })

  withDebugEnv('*', () => {
    let logs: string[] = []
    const stderr = captureStderr(() => {
      logs = captureConsoleError(() => {
        showCheckOutput(0, '0 warnings, 0 errors\n\n')
      })
    })
    assert.equal(stderr, '')
    assert.deepEqual(logs, ['* 0 warnings, 0 errors'])
  })
})

test('showCheckResult combines stdout and stderr including buffers and nulls', async () => {
  const { showCheckResult } = await getCheckOutput()
  const stderr = captureStderr(() => {
    showCheckResult({
      status: 2,
      stdout: 'out ',
      stderr: 'err\n',
    })
    showCheckResult({
      status: 1,
      stdout: Buffer.from('buf-out '),
      stderr: Buffer.from('buf-err\n'),
    })
    showCheckResult({
      status: 1,
      stdout: null,
      stderr: null,
    })
  })
  assert.equal(stderr, 'out err\nbuf-out buf-err\n')
})
