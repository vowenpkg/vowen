import assert from 'node:assert/strict'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import test, { mock } from 'node:test'

import {
  LOG_SYMBOLS,
  Logger,
} from '../../../../.vowen/scripts/logger/logger.mts'

function createBufferStream() {
  const stream = new PassThrough()
  let output = ''
  stream.setEncoding('utf8')
  stream.on('data', (chunk: string) => {
    output += chunk
  })
  return {
    getOutput: () => output,
    stream,
  }
}

test('Logger defaults to process.stdout and process.stderr and exposes symbols', () => {
  const logger = new Logger()

  assert.equal(logger.stdout, process.stdout)
  assert.equal(logger.stderr, process.stderr)
  assert.equal(logger.logCallCount, 0)
  assert.equal(Logger.LOG_SYMBOLS, LOG_SYMBOLS)
  assert.deepEqual(LOG_SYMBOLS, {
    fail: '✖',
    info: 'ⓘ',
    progress: '∴',
    skip: '↻',
    step: '→',
    success: '✔',
    warn: '⚠',
  })
})

test('Logger formatted and raw output methods write to expected streams and count calls', () => {
  const out = createBufferStream()
  const err = createBufferStream()
  const logger = new Logger({
    colorMode: false,
    stderr: err.stream,
    stdout: out.stream,
  })

  assert.equal(logger.stdout, out.stream)
  assert.equal(logger.stderr, err.stream)

  assert.equal(logger.log('plain', 1), logger)
  assert.equal(logger.step('build', 'ok'), logger)
  assert.equal(logger.step(), logger)
  assert.equal(logger.substep('child', 2), logger)
  assert.equal(logger.write('raw-chunk'), logger)

  assert.equal(logger.error('err-msg'), logger)
  assert.equal(logger.warn('warn-msg', 'extra'), logger)
  assert.equal(logger.warn(), logger)
  assert.equal(logger.info('info-msg'), logger)
  assert.equal(logger.info(), logger)
  assert.equal(logger.success('ok-msg'), logger)
  assert.equal(logger.success(), logger)
  assert.equal(logger.done('done-msg'), logger)
  assert.equal(logger.fail('fail-msg'), logger)
  assert.equal(logger.fail(), logger)
  assert.equal(logger.skip('skip-msg'), logger)
  assert.equal(logger.skip(), logger)

  assert.equal(logger.logCallCount, 17)

  const stdoutText = out.getOutput()
  assert.match(stdoutText, /plain 1\n/)
  assert.match(stdoutText, /→ build ok\n/)
  assert.match(stdoutText, /→ \n/)
  assert.match(stdoutText, /  child 2\n/)
  assert.ok(stdoutText.includes('raw-chunk'))

  const stderrText = err.getOutput()
  assert.match(stderrText, /err-msg\n/)
  assert.match(stderrText, /⚠ warn-msg extra\n/)
  assert.match(stderrText, /⚠ \n/)
  assert.match(stderrText, /ⓘ info-msg\n/)
  assert.match(stderrText, /ⓘ \n/)
  assert.match(stderrText, /✔ ok-msg\n/)
  assert.match(stderrText, /✔ \n/)
  assert.match(stderrText, /✔ done-msg\n/)
  assert.match(stderrText, /✖ fail-msg\n/)
  assert.match(stderrText, /✖ \n/)
  assert.match(stderrText, /↻ skip-msg\n/)
  assert.match(stderrText, /↻ \n/)
})

test('Logger delegates console inspection, grouping, assertion, count, timing, and clear methods', () => {
  const out = createBufferStream()
  const err = createBufferStream()
  const logger = new Logger({
    colorMode: false,
    stderr: err.stream,
    stdout: out.stream,
  })

  assert.equal(logger.group('grp'), logger)
  assert.equal(logger.groupCollapsed('nested'), logger)
  assert.equal(logger.log('inside'), logger)
  assert.equal(logger.groupEnd(), logger)
  assert.equal(logger.groupEnd(), logger)

  assert.equal(logger.dir({ a: 1 }), logger)
  assert.equal(logger.dirxml({ b: 2 }), logger)
  assert.equal(logger.table([{ k: 'v' }]), logger)
  assert.equal(logger.trace('trace-label'), logger)
  assert.equal(logger.assert(true, 'should not log'), logger)
  assert.equal(logger.assert(false, 'failed assertion'), logger)

  assert.equal(logger.count('c'), logger)
  assert.equal(logger.countReset('c'), logger)

  assert.equal(logger.time('t'), logger)
  assert.equal(logger.timeLog('t', 'mid'), logger)
  assert.equal(logger.timeEnd('t'), logger)

  assert.equal(logger.clearVisible(), logger)
  assert.equal(logger.logCallCount, 1)

  const stdoutText = out.getOutput()
  const stderrText = err.getOutput()
  assert.match(stdoutText, /grp/)
  assert.match(stdoutText, /nested/)
  assert.match(stdoutText, /inside/)
  assert.match(stdoutText, /\{ a: 1 \}/)
  assert.match(stdoutText, /\{ b: 2 \}/)
  assert.match(stdoutText, /c: 1/)
  assert.match(stdoutText, /t: .* mid/)
  assert.match(stderrText, /Trace: trace-label/)
  assert.match(stderrText, /Assertion failed: failed assertion/)
})

test('Logger clearLine and progress handle non-TTY and TTY streams', () => {
  const out = createBufferStream()
  const err = createBufferStream()
  const custom = createBufferStream()
  const logger = new Logger({
    colorMode: false,
    stderr: err.stream,
    stdout: out.stream,
  })

  assert.equal(logger.clearLine(), logger)
  assert.equal(logger.clearLine('stdout'), logger)
  assert.equal(logger.clearLine(custom.stream), logger)

  assert.equal(err.getOutput(), '\r\x1b[K')
  assert.equal(out.getOutput(), '\r\x1b[K')
  assert.equal(custom.getOutput(), '\r\x1b[K')

  assert.equal(logger.progress('loading'), logger)
  assert.equal(logger.progress('done', 'stdout'), logger)

  assert.equal(err.getOutput(), '\r\x1b[K\r\x1b[K∴ loading')
  assert.equal(out.getOutput(), '\r\x1b[K\r\x1b[K∴ done')

  const cursorTo = mock.fn<(column: number) => void>()
  const clearLineFn = mock.fn<(direction: number) => void>()
  const ttyStream = Object.assign(new PassThrough(), {
    clearLine: clearLineFn,
    cursorTo,
    isTTY: true,
  })

  assert.equal(logger.clearLine(ttyStream), logger)
  assert.equal(cursorTo.mock.callCount(), 1)
  assert.deepEqual(cursorTo.mock.calls[0]?.arguments, [0])
  assert.equal(clearLineFn.mock.callCount(), 1)
  assert.deepEqual(clearLineFn.mock.calls[0]?.arguments, [0])

  const missingCursorTo = Object.assign(new PassThrough(), {
    clearLine: () => {},
    isTTY: true,
  })
  assert.throws(() => logger.clearLine(missingCursorTo), {
    message: 'TTY stream must support cursorTo() and clearLine()',
    name: 'TypeError',
  })

  const missingClearLine = Object.assign(new PassThrough(), {
    cursorTo: () => {},
    isTTY: true,
  })
  assert.throws(() => logger.clearLine(missingClearLine), {
    message: 'TTY stream must support cursorTo() and clearLine()',
    name: 'TypeError',
  })
})
