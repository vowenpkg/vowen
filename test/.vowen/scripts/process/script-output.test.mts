import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import {
  getScriptArgs,
  getScriptLogger,
  scriptStdio,
  writeScriptStderr,
  writeScriptStdout,
} from '../../../../.vowen/scripts/process/script-output.mts'

function withArgv<T>(args: readonly string[], fn: () => T): T {
  const original = process.argv
  process.argv = ['node', 'script.mts', ...args]
  try {
    return fn()
  } finally {
    process.argv = original
  }
}

test('getScriptArgs strips --json from explicit or process argv', () => {
  assert.deepEqual(getScriptArgs({ argv: ['--fix', '--json', '--dry-run'] }), [
    '--fix',
    '--dry-run',
  ])

  const fromProcess = withArgv(['--json', '--budget-ms', '1000'], () =>
    getScriptArgs(),
  )
  assert.deepEqual(fromProcess, ['--budget-ms', '1000'])
})

test('getScriptLogger routes info/log to stdout without --json and stderr with --json', t => {
  const stdoutWrites: string[] = []
  const stderrWrites: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    stdoutWrites.push(String(chunk))
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderrWrites.push(String(chunk))
    return true
  })

  const humanLogger = getScriptLogger({ argv: ['--fix'] })
  humanLogger.info('info-msg')
  humanLogger.log('log-msg')
  humanLogger.warn('warn-msg')
  humanLogger.error('error-msg')
  humanLogger.fail('fail-msg')

  assert.deepEqual(stdoutWrites, ['info-msg\n', 'log-msg\n'])
  assert.deepEqual(stderrWrites, ['warn-msg\n', 'error-msg\n', 'fail-msg\n'])

  stdoutWrites.length = 0
  stderrWrites.length = 0

  withArgv(['--json'], () => {
    const jsonLogger = getScriptLogger()
    jsonLogger.info('j-info')
    jsonLogger.log('j-log')
    jsonLogger.warn('j-warn')
    jsonLogger.error('j-error')
    jsonLogger.fail('j-fail')
  })

  assert.deepEqual(stdoutWrites, [])
  assert.deepEqual(stderrWrites, [
    'j-info\n',
    'j-log\n',
    'j-warn\n',
    'j-error\n',
    'j-fail\n',
  ])
})

test('getScriptLogger supports group, groupEnd, substep, step, debug, and write', t => {
  const stdoutWrites: string[] = []
  const stderrWrites: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    stdoutWrites.push(String(chunk))
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderrWrites.push(String(chunk))
    return true
  })

  const humanLogger = getScriptLogger({ argv: [] })
  humanLogger.group('section')
  humanLogger.warn('indented-warn')
  humanLogger.substep('sub-item')
  humanLogger.step('step-item')
  humanLogger.debug('debug-item')
  humanLogger.groupEnd()
  humanLogger.groupEnd()
  humanLogger.log('root-item')
  humanLogger.write('raw')

  assert.deepEqual(stdoutWrites, [
    'section\n',
    '    sub-item\n',
    '  step-item\n',
    'root-item\n',
    'raw',
  ])
  assert.deepEqual(stderrWrites, ['  indented-warn\n', '  debug-item\n'])

  stdoutWrites.length = 0
  stderrWrites.length = 0

  const jsonLogger = getScriptLogger({ argv: ['--json'] })
  jsonLogger.group()
  jsonLogger.log('in-group')
  jsonLogger.groupEnd()
  jsonLogger.write('raw-json')
  assert.deepEqual(stdoutWrites, [])
  assert.deepEqual(stderrWrites, ['  in-group\n', 'raw-json'])
})

test('scriptStdio redirects child stdout to stderr only when --json is active', () => {
  assert.equal(scriptStdio('inherit', { argv: [] }), 'inherit')
  assert.deepEqual(
    scriptStdio(['inherit', 'inherit', 'inherit'], { argv: [] }),
    ['inherit', 'inherit', 'inherit'],
  )

  assert.deepEqual(scriptStdio('inherit', { argv: ['--json'] }), [
    'inherit',
    2,
    'inherit',
  ])
  assert.deepEqual(
    scriptStdio(['ignore', 'inherit', 'pipe'], { argv: ['--json'] }),
    ['ignore', 2, 'pipe'],
  )
  assert.deepEqual(scriptStdio(['pipe', 1, 2], { argv: ['--json'] }), [
    'pipe',
    2,
    2,
  ])
  assert.deepEqual(
    scriptStdio(['pipe', process.stdout, 'inherit'], { argv: ['--json'] }),
    ['pipe', 2, 'inherit'],
  )

  const passthroughArray = ['pipe', 'pipe', 'inherit'] as const
  assert.equal(
    scriptStdio([...passthroughArray], { argv: ['--json'] })[1],
    'pipe',
  )
  assert.equal(scriptStdio('pipe', { argv: ['--json'] }), 'pipe')

  const fromProcess = withArgv(['--json'], () => scriptStdio('inherit'))
  assert.deepEqual(fromProcess, ['inherit', 2, 'inherit'])
})

test('writeScriptStdout and writeScriptStderr respect --json on process.argv', t => {
  const stdoutWrites: string[] = []
  const stderrWrites: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    stdoutWrites.push(String(chunk))
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderrWrites.push(String(chunk))
    return true
  })

  withArgv([], () => {
    assert.equal(writeScriptStdout('out-1'), true)
    assert.equal(writeScriptStderr('err-1'), true)
  })
  assert.deepEqual(stdoutWrites, ['out-1'])
  assert.deepEqual(stderrWrites, ['err-1'])

  stdoutWrites.length = 0
  stderrWrites.length = 0

  withArgv(['--json'], () => {
    assert.equal(writeScriptStdout('out-json'), true)
    assert.equal(writeScriptStderr('err-json'), true)
  })
  assert.deepEqual(stdoutWrites, [])
  assert.deepEqual(stderrWrites, ['out-json', 'err-json'])
})
